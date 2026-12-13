"""Market-wide earnings headlines for the viewer's Earnings tab.

Unlike the per-ticker aggregator in :mod:`viewer.news` / :mod:`replica.news`,
this feed needs no watchlist or ticker input:

* ``google_news``   — Google News RSS, an earnings-only query over the last day
* ``yahoo_earnings`` — Yahoo Finance's earnings topic page

Both are cached for 20 minutes under ``.caches/news`` (shared by every user)
and report a per-source ledger, so a layout change in one source never blanks
the other.  Tickers are extracted conservatively (exchange-qualified or
parenthetical symbols validated against the local industry universe) and are
only used for badges and the opt-in auto-add to the Earnings watchlist.
"""

from __future__ import annotations

import html as html_mod
import json
import re
import sys
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

from replica.news import (
    _fetch,
    _is_real_headline,
    _parse_headlines,
)

from .news import earnings_badges, earnings_verdict

CACHE_DIR = Path(".caches/news")
CACHE_TTL_SECONDS = 1200
MAX_ARTICLES = 60
UNIVERSE_PATH = (Path(__file__).resolve().parent.parent
                 / "industries" / "data" / "index.json")

GOOGLE_NEWS_URL = (
    "https://news.google.com/rss/search?"
    "q=intitle:(earnings%20OR%20EPS%20OR%20guidance%20OR%20%22quarterly%20results%22"
    "%20OR%20%22beats%20estimates%22%20OR%20%22misses%20estimates%22)%20when:1d"
    "&hl=en-US&gl=US&ceid=US:en"
)
YAHOO_EARNINGS_URL = "https://finance.yahoo.com/topic/earnings/"

_EXCHANGE_TICKER = re.compile(
    r"(?:NASDAQ|NYSE(?:\s*American)?|AMEX|OTC(?:QB|QX)?)\s*:\s*"
    r"([A-Z]{1,6}(?:[.\-][A-Z]{1,3})?)",
    re.I,
)
_PAREN_TICKER = re.compile(r"\(([A-Z]{2,6}(?:[.\-][A-Z]{1,3})?)\)")
_MARKET_CONTEXT = re.compile(
    r"\b(earnings?|eps|quarter(?:ly)?|q[1-4]\b|revenues?|results?|fiscal)\b",
    re.I,
)

_UNIVERSE: tuple[float, set[str]] = (0.0, set())


def _log(message: str) -> None:
    print(f"[viewer/earnings] {message}", file=sys.stderr)


def article_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", title.lower())[:96]


def _iso_published(value: str) -> str:
    text = (value or "").strip()
    if not text:
        return ""
    try:
        return parsedate_to_datetime(text).astimezone(
            timezone.utc).isoformat(timespec="seconds")
    except (TypeError, ValueError, IndexError):
        return text


def symbol_universe() -> set[str]:
    """Ticker set from the local industry index, cached by file mtime."""
    global _UNIVERSE
    try:
        mtime = UNIVERSE_PATH.stat().st_mtime
    except OSError:
        return set()
    if _UNIVERSE[0] == mtime and _UNIVERSE[1]:
        return _UNIVERSE[1]
    symbols: set[str] = set()
    try:
        raw = json.loads(UNIVERSE_PATH.read_text(encoding="utf-8"))
        for detail in raw.get("details") or []:
            for item in detail.get("constituents") or []:
                symbol = str(item.get("symbol") or "").strip().upper()
                if symbol:
                    symbols.add(symbol)
    except (OSError, ValueError) as exc:
        _log(f"symbol universe unavailable: {exc}")
        return set()
    _UNIVERSE = (mtime, symbols)
    return symbols


def extract_tickers(title: str, universe: set[str] | None = None) -> list[str]:
    """Confident tickers only: exchange-qualified, or a known parenthetical."""
    known = universe if universe is not None else symbol_universe()
    found: list[str] = []
    for match in _EXCHANGE_TICKER.finditer(title or ""):
        symbol = match.group(1).upper()
        if not known or symbol in known:
            if symbol not in found:
                found.append(symbol)
    if known:
        for match in _PAREN_TICKER.finditer(title or ""):
            symbol = match.group(1).upper()
            if symbol in known and symbol not in found:
                found.append(symbol)
    return found


def _cache_path(source: str) -> Path:
    return CACHE_DIR / f"market-{source}.json"


def _fetch_cached(source: str, fetcher, refresh: bool) -> tuple[list[dict], str]:
    path = _cache_path(source)
    if not refresh and path.exists() \
            and time.time() - path.stat().st_mtime < CACHE_TTL_SECONDS:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            return payload.get("articles") or [], payload.get("status") or "empty"
        except (OSError, ValueError):
            pass
    try:
        articles = fetcher()
        status = "ok" if articles else "empty"
    except Exception as exc:  # noqa: BLE001 - ledger records source failures
        _log(f"{source}: {type(exc).__name__}: {exc}")
        return [], "error"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(
            {"fetched_at": time.time(), "status": status,
             "articles": articles},
            ensure_ascii=False), encoding="utf-8")
    except OSError as exc:  # pragma: no cover - cache is best effort
        _log(f"cache write failed: {exc}")
    return articles, status


def fetch_google_news(limit: int = 120) -> list[dict]:
    raw = _fetch(GOOGLE_NEWS_URL, timeout=25)
    root = ET.fromstring(raw)
    articles: list[dict] = []
    for item in root.iter("item"):
        title = html_mod.unescape((item.findtext("title") or "").strip())
        link = (item.findtext("link") or "").strip()
        if not title or not link:
            continue
        publisher = (item.findtext("source") or "").strip()
        publisher = html_mod.unescape(publisher)
        suffix = f" - {publisher}"
        if publisher and title.endswith(suffix):
            title = title[:-len(suffix)].rstrip()
        articles.append({
            "source": "google_news",
            "title": title,
            "url": link,
            "published": _iso_published(item.findtext("pubDate") or ""),
            "publisher": publisher,
        })
        if len(articles) >= limit:
            break
    return articles


def fetch_yahoo_earnings(limit: int = 120) -> list[dict]:
    html = _fetch(YAHOO_EARNINGS_URL, timeout=25)
    articles: list[dict] = []
    for title, link in _parse_headlines(html):
        clean = html_mod.unescape(str(title or "")).strip()
        if not _is_real_headline(clean):
            continue
        url = str(link or "").strip()
        if url.startswith("//"):
            url = f"https:{url}"
        elif url.startswith("/"):
            url = f"https://finance.yahoo.com{url}"
        if not url.startswith("http"):
            continue
        articles.append({
            "source": "yahoo_earnings",
            "title": clean,
            "url": url,
            "published": "",
        })
        if len(articles) >= limit:
            break
    return articles


MARKET_FETCHERS = {
    "google_news": fetch_google_news,
    "yahoo_earnings": fetch_yahoo_earnings,
}

SOURCE_LABELS = {
    "google_news": "Google News",
    "yahoo_earnings": "Yahoo Finance",
}


def aggregate_market_earnings(refresh: bool = False,
                              use_cache: bool = True) -> dict:
    """Return the market-wide, high-signal earnings feed."""
    chosen = list(MARKET_FETCHERS)
    source_status = {source: {"ok": 0, "empty": 0, "error": 0}
                     for source in chosen}
    raw_by_source: dict[str, list[dict]] = {}
    with ThreadPoolExecutor(max_workers=len(chosen)) as pool:
        futures = {
            source: pool.submit(
                _fetch_cached, source, MARKET_FETCHERS[source],
                refresh or not use_cache)
            for source in chosen
        }
        for source, future in futures.items():
            articles, status = future.result()
            raw_by_source[source] = articles
            if status not in source_status[source]:
                status = "error"
            source_status[source][status] += 1

    universe = symbol_universe()
    merged: dict[str, dict] = {}
    for source in chosen:
        for article in raw_by_source.get(source) or []:
            title = str(article.get("title") or "").strip()
            url = str(article.get("url") or "").strip()
            if not title or not url.startswith("http"):
                continue
            key = article_key(title)
            if not key or key in merged:
                continue
            badges = earnings_badges(title)
            if not badges or not _MARKET_CONTEXT.search(title):
                continue
            positive, note = earnings_verdict(badges)
            merged[key] = {
                "source": source,
                "title": title,
                "url": url,
                "published": article.get("published") or "",
                "publisher": article.get("publisher") or SOURCE_LABELS[source],
                "tickers": extract_tickers(title, universe),
                "badges": badges,
                "positive": positive,
                **({"note": note} if note else {}),
            }

    articles = sorted(
        merged.values(),
        key=lambda item: (bool(item.get("published")), item.get("published") or ""),
        reverse=True,
    )[:MAX_ARTICLES]

    notes_by_ticker: dict[str, str] = {}
    priority = {"Beat earnings": 3, "Raised guidance": 2, "Record results": 1}
    for article in articles:
        if not article.get("positive") or not article.get("note"):
            continue
        for ticker in article.get("tickers") or []:
            existing = notes_by_ticker.get(ticker, "")
            if priority.get(article["note"], 0) > priority.get(existing, 0):
                notes_by_ticker[ticker] = article["note"]
    positive_tickers = [
        {"symbol": symbol, "note": note}
        for symbol, note in sorted(notes_by_ticker.items())[:20]
    ]

    return {
        "articles": articles,
        "positiveTickers": positive_tickers,
        "ledgers": {},
        "sourceStatus": source_status,
        "sources": chosen,
        "tickers": [],
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "refresh": bool(refresh),
        "filter": "earnings",
        "marketWide": True,
        "sourceLabels": SOURCE_LABELS,
    }


def auto_add_positive(store, owner: str, feed: dict | None = None,
                      cap: int = 5) -> dict:
    """Add newly seen positive tickers to the Earnings list and archive the
    article that triggered each add.

    Only articles that contribute at least one *new* ticker are archived, and
    at most ``cap`` tickers are added per call. Idempotent: calling again with
    the same feed adds/archives nothing.
    """
    payload = feed or aggregate_market_earnings()
    watchlists = store.watchlists(owner)
    slot = 6
    existing: set[str] = set()
    for item in watchlists:
        if int(item.get("slot") or 0) == slot:
            existing = {str(sym).upper() for sym in item.get("symbols") or []}
            break

    added: list[dict] = []
    archived: list[dict] = []
    saved_keys: list[str] = []
    saved_urls: list[str] = []
    for article in payload.get("articles") or []:
        if not article.get("positive") or not article.get("note"):
            continue
        tickers = [str(sym).upper() for sym in article.get("tickers") or []
                   if sym and str(sym).upper() not in existing]
        room = max(0, int(cap) - len(added))
        if not tickers or room <= 0:
            continue
        for symbol in tickers[:room]:
            store.add_watchlist_symbol(owner, symbol, slot, article["note"])
            existing.add(symbol)
            added.append({"symbol": symbol, "note": article["note"],
                          "url": article.get("url") or ""})
        key = article_key(str(article.get("title") or ""))
        news_id = store.archive_earnings_news(
            owner, key, article, article.get("tickers") or tickers,
            str(article.get("note") or ""))
        archived.append({
            "id": news_id,
            "key": key,
            "title": article.get("title") or "",
            "url": article.get("url") or "",
            "tickers": article.get("tickers") or tickers,
            "note": article.get("note") or "",
        })
        saved_keys.append(key)
        if article.get("url"):
            saved_urls.append(article["url"])
        if len(added) >= int(cap):
            break

    return {
        "added": added,
        "archived": archived,
        "savedKeys": saved_keys,
        "savedUrls": saved_urls,
        "watchlists": store.watchlists(owner),
    }
