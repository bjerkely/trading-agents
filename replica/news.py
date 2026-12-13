"""News aggregator for the replica's news analyst.

Sources (per target brief): Yahoo Finance, Finviz, Google Finance. The viewer
also opts into Massive's REST news endpoint when MASSIVE_API_KEY is set.
Zacks and Seeking Alpha are explicitly out of scope (blocked / premium).

Design rules (docs/rea-framework.md conventions):
    - cache-first: every fetch is cached under .caches/news/ keyed by
      (source, ticker); network only on miss. Tests/CI run offline.
    - status ledger: per-source ok / empty / error - a break is recorded,
      never silent.
    - best-effort parsers over rendered HTML (no APIs exist for these; keep
      the adapters tolerant of layout drift).

This is a documented replica extension: upstream TradingAgents has no such
vendors (see notes/drift.md, D3). Not used by the structural fidelity diff.
"""

from __future__ import annotations

import html as html_mod
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path


def _log(msg: str) -> None:
    print(f"[replica/news] {msg}", file=sys.stderr)

CACHE_DIR = Path(".caches/news")
USER_AGENT = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
              "Chrome/124.0 Safari/537.36")
PER_SOURCE_CAP = 8
CACHE_TTL_SECONDS = 3600


class Article:
    __slots__ = ("source", "title", "url", "published")

    def __init__(self, source: str, title: str, url: str, published: str = ""):
        self.source, self.title, self.url, self.published = source, title, url, published

    def to_json(self) -> dict:
        return {"source": self.source, "title": self.title,
                "url": self.url, "published": self.published}


class _HeadlineParser(HTMLParser):
    """Collects anchors inside containers whose class hints at news."""

    NEWS_CLASS_HINT = re.compile(r"news|headline|related", re.I)

    def __init__(self) -> None:
        super().__init__()
        self.depth = 0
        self.in_news = False
        self.anchor_depth = 0
        self.current_href = None
        self.buf: list[str] = []
        self.items: list[tuple[str, str]] = []

    def handle_starttag(self, tag, attrs):
        classes = dict(attrs).get("class", "") or ""
        if re.search(self.NEWS_CLASS_HINT, classes):
            self.in_news = True
        if tag == "a":
            self.anchor_depth += 1
            self.current_href = dict(attrs).get("href")
            self.buf = []

    def handle_endtag(self, tag):
        if tag == "a" and self.anchor_depth:
            self.anchor_depth -= 1
            text = " ".join("".join(self.buf).split())
            if self.in_news and text and self.current_href:
                self.items.append((text, self.current_href))
            self.current_href = None
            self.buf = []
        elif self.anchor_depth == 0 and tag not in ("br", "img"):
            if re.search(self.NEWS_CLASS_HINT, tag):
                self.in_news = False

    def handle_data(self, data):
        if self.anchor_depth:
            self.buf.append(data)


def _parse_headlines(raw_html: str) -> list[tuple[str, str]]:
    parser = _HeadlineParser()
    parser.feed(raw_html)
    return parser.items


# ------------------------------------------------------------------ adapters

def _fetch(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
    if resp.headers.get("Content-Encoding") == "gzip":
        import gzip
        raw = gzip.decompress(raw)
    return raw.decode("utf-8", errors="replace")


def _fetch_json(url: str, headers: dict | None = None,
                timeout: int = 20) -> dict | None:
    req = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            import gzip
            raw = gzip.decompress(raw)
    return json.loads(raw.decode("utf-8", errors="replace"))


def yahoo(ticker: str) -> list[tuple[str, str]]:
    html = _fetch(f"https://finance.yahoo.com/quote/{ticker}/news")
    return _parse_headlines(html)[:PER_SOURCE_CAP]


def finviz(ticker: str) -> list[tuple[str, str]]:
    html = _fetch(f"https://finviz.com/quote.ashx?t={ticker}")
    items = _parse_headlines(html)
    # resolve finviz relative links
    return [(t, u if u.startswith("http") else f"https://finviz.com{u}")
            for t, u in items][:PER_SOURCE_CAP]


def google_finance(ticker: str) -> list[tuple[str, str]]:
    html = _fetch(f"https://www.google.com/finance/quote/{ticker}")
    return _parse_headlines(html)[:PER_SOURCE_CAP]


SOURCES = {"yahoo": yahoo, "finviz": finviz, "google": google_finance}

MASSIVE_NEWS_URL = "https://api.massive.com/v2/reference/news"


def massive(ticker: str) -> list[tuple[str, str, str]]:
    """Recent Massive news for one ticker: (title, url, published_utc)."""
    key = os.environ.get("MASSIVE_API_KEY", "").strip()
    if not key:
        raise RuntimeError("MASSIVE_API_KEY is not configured")
    query = urllib.parse.urlencode({
        "ticker": ticker,
        "order": "desc",
        "sort": "published_utc",
        "limit": PER_SOURCE_CAP,
    })
    data = _fetch_json(
        f"{MASSIVE_NEWS_URL}?{query}",
        headers={"Authorization": f"Bearer {key}"},
    )
    if not isinstance(data, dict) or data.get("status") not in (None, "OK"):
        raise RuntimeError("Massive news request failed")
    out: list[tuple[str, str, str]] = []
    for item in data.get("results") or []:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        url = str(item.get("article_url") or "").strip()
        published = str(item.get("published_utc") or "").strip()
        if title and url:
            out.append((title, url, published))
    return out[:PER_SOURCE_CAP]


# API-backed sources are opt-in so the offline replica keeps its scraper
# defaults; the viewer explicitly selects Massive when building its source list.
OPTIONAL_SOURCES = {"massive": massive}


def _source_fn(source: str):
    return SOURCES.get(source) or OPTIONAL_SOURCES[source]


# ------------------------------------------------------------------ aggregator

def _norm_title(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", t.lower())[:64]


def _cache_path(source: str, ticker: str) -> Path:
    return CACHE_DIR / f"{source}-{ticker}.json"


def _is_real_headline(title: str) -> bool:
    """Reject ticker tiles / quote chaff scraped inside news containers.

    'MSFT', 'NVDA -0.80%', 'META' -> False; real sentences -> True.
    """
    tokens = title.split()
    if len(tokens) < 4 or len(title) < 20:
        return False
    wordy = [t for t in tokens if any(c.isalpha() for c in t)]
    return len(wordy) >= 4


def _fetch_cached(source: str, ticker: str, use_cache: bool = True):
    """Returns (articles, status). Cache-first; TTL 1h."""
    path = _cache_path(source, ticker)
    if use_cache and path.exists() and time.time() - path.stat().st_mtime < CACHE_TTL_SECONDS:
        data = json.loads(path.read_text())
        return data["articles"], data["status"]
    try:
        items = _source_fn(source)(ticker)
        articles = []
        for item in items:
            if not item or len(item) < 2:
                continue
            title, url = item[0], item[1]
            published = item[2] if len(item) > 2 else ""
            if not _is_real_headline(title):
                continue
            articles.append(Article(
                source, html_mod.unescape(title), url, published).to_json())
        status = "ok" if articles else "empty"
        payload = {"fetched_at": time.time(), "status": status, "articles": articles}
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, ensure_ascii=False))
        return articles, status
    except Exception as exc:  # noqa: BLE001 - ledger records failures per source
        _log(f"news source {source}: {type(exc).__name__}: {exc}")
        return [], "error"


def aggregate(ticker: str, sources: list[str] | None = None,
              use_cache: bool = True) -> dict:
    """Returns {'articles': [...], 'ledger': {source: status}, 'text': str}."""
    available = {**SOURCES, **OPTIONAL_SOURCES}
    chosen = [s for s in (sources or SOURCES) if s in available]
    articles: list[dict] = []
    ledger: dict[str, str] = {}
    for source in chosen:
        arts, status = _fetch_cached(source, ticker, use_cache)
        ledger[source] = status
        articles.extend(arts)

    # dedupe by normalized title (first source wins), newest-ish first is unknown
    seen, deduped = set(), []
    for a in articles:
        key = _norm_title(a["title"])
        if key and key not in seen:
            seen.add(key)
            deduped.append(a)

    lines = [f"[{a['source']}] {a['title']} ({a['url']})" for a in deduped]
    return {"articles": deduped, "ledger": ledger,
            "text": "\n".join(lines) or "(no headlines available)"}