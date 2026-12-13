"""Viewer-facing wrapper around the replica news aggregator.

The aggregator in replica/news.py already provides cache-first per-source
headlines. This module validates viewer requests, fetches tickers concurrently,
resolves relative article URLs and annotates/dedupes articles for the UI.
"""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from replica import news as replica_news

from .jobs import TICKER_RE

SOURCES = ("yahoo", "finviz", "google", "massive")
MAX_TICKERS = 10
MAX_WORKERS = 4

SOURCE_LABELS = {"yahoo": "Yahoo", "finviz": "Finviz", "google": "Google",
                 "massive": "Massive"}
SOURCE_BASES = {
    "yahoo": "https://finance.yahoo.com",
    "finviz": "https://finviz.com",
    "google": "https://www.google.com",
    "massive": "https://massive.com",
}

_EARNINGS_CONTEXT = re.compile(
    r"\b(earnings?|eps|revenues?|quarter|quarterly|fiscal|profits?|guidance|"
    r"outlook|sales|margins?|results?)\b",
    re.I,
)
_EARNINGS_SIGNAL = re.compile(
    r"\b(beat|beats|topped?|tops|exceed(?:s|ed)?|miss(?:es|ed)?|shortfall|"
    r"falls? short|disappoint(?:s|ed|ing)?|surge[sd]?|soar(?:s|ed)?|"
    r"jump(?:s|ed)?|plunge[sd]?|tumble[sd]?|slump(?:s|ed)?|rise[s]?|"
    r"fall(?:s|ing)?|drop(?:s|ped)?|raise[sd]?|cut(?:s|ting)?|slash(?:es|ed)?|"
    r"warn(?:s|ed|ing)?|record|unexpected(?:ly)?|surprise[sd]?|"
    r"strong|weak|boost(?:s|ed)?|lower(?:s|ed)?)\b",
    re.I,
)
_BADGE_TERMS = {
    "Beat": re.compile(r"\b(beat|beats|topped?|tops|exceed(?:s|ed)?)\b", re.I),
    "Miss": re.compile(
        r"\b(miss(?:es|ed)?|shortfall|falls? short|disappoint(?:s|ed|ing)?)\b",
        re.I,
    ),
    "Guidance up": re.compile(r"\b(raise[sd]?|boost(?:s|ed)?|lift(?:s|ed)?)\b", re.I),
    "Guidance down": re.compile(r"\b(cut(?:s|ting)?|slash(?:es|ed)?|lower(?:s|ed)?|warn(?:s|ed|ing)?)\b", re.I),
    "Record": re.compile(r"\brecord\b", re.I),
    "Surprise": re.compile(r"\b(surprise[sd]?|unexpected(?:ly)?)\b", re.I),
    "Surge": re.compile(r"\b(surge[sd]?|soar(?:s|ed)?|jump(?:s|ed)?|rise[sd]?)\b", re.I),
    "Drop": re.compile(r"\b(plunge[sd]?|tumble[sd]?|slump(?:s|ed)?|drop(?:s|ped)?|fall(?:s|ing)?)\b", re.I),
    "Strong": re.compile(r"\b(strong|robust|solid)\b", re.I),
    "Weak": re.compile(r"\b(weak|soft|sluggish)\b", re.I),
}


_NEGATIVE_BADGES = {"Miss", "Guidance down", "Drop", "Weak"}
_NOTE_BY_BADGE = {
    "Beat": "Beat earnings",
    "Guidance up": "Raised guidance",
    "Record": "Record results",
}


def earnings_badges(title: str) -> list[str]:
    """Return earnings highlight/surprise badges, or [] if not high-signal."""
    if not _EARNINGS_CONTEXT.search(title) or not _EARNINGS_SIGNAL.search(title):
        return []
    return [label for label, pattern in _BADGE_TERMS.items() if pattern.search(title)]


def earnings_verdict(badges: list[str]) -> tuple[bool, str]:
    """Return (auto-add-eligible, short note) for an earnings article."""
    if any(badge in _NEGATIVE_BADGES for badge in badges):
        return False, ""
    for badge in ("Beat", "Guidance up", "Record"):
        if badge in badges:
            return True, _NOTE_BY_BADGE[badge]
    return False, ""


def _article_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", title.lower())[:96]


def _resolve_url(source: str, url: str) -> str | None:
    raw = (url or "").strip()
    if not raw:
        return None
    if raw.startswith("//"):
        return f"https:{raw}"
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    if raw.startswith("/"):
        return f"{SOURCE_BASES.get(source, '')}{raw}"
    return None


def aggregate_news(
    tickers: list[str],
    sources: list[str] | None = None,
    refresh: bool = False,
    filter_mode: str = "headlines",
) -> dict:
    if filter_mode not in ("headlines", "earnings"):
        raise ValueError("invalid news filter")
    clean: list[str] = []
    for raw in tickers:
        ticker = str(raw or "").strip().upper()
        if not ticker:
            continue
        if not TICKER_RE.match(ticker):
            raise ValueError(f"invalid ticker: {ticker}")
        if ticker not in clean:
            clean.append(ticker)
    if len(clean) > MAX_TICKERS:
        raise ValueError(f"too many tickers (max {MAX_TICKERS})")

    chosen = [s for s in (sources or list(SOURCES)) if s in SOURCES]
    if not chosen:
        chosen = list(SOURCES)

    source_status = {
        source: {"ok": 0, "empty": 0, "error": 0}
        for source in chosen
    }
    ledgers: dict[str, dict[str, str]] = {}
    merged: dict[str, dict] = {}

    if clean:
        with ThreadPoolExecutor(max_workers=min(MAX_WORKERS, len(clean))) as pool:
            futures = {
                ticker: pool.submit(
                    replica_news.aggregate,
                    ticker,
                    chosen,
                    not refresh,
                )
                for ticker in clean
            }
            results = {ticker: future.result() for ticker, future in futures.items()}
    else:
        results = {}

    for ticker in clean:
        result = results.get(ticker, {"articles": [], "ledger": {}})
        ledger = result.get("ledger") or {}
        ledgers[ticker] = {
            source: ledger.get(source, "empty") for source in chosen
        }
        for source, status in ledgers[ticker].items():
            if status not in source_status[source]:
                status = "error"
            source_status[source][status] += 1

        for article in result.get("articles") or []:
            title = str(article.get("title") or "").strip()
            url = _resolve_url(str(article.get("source") or ""), str(article.get("url") or ""))
            if not title or not url:
                continue
            key = _article_key(title)
            if not key:
                continue
            existing = merged.get(key)
            if existing is not None:
                if ticker not in existing["tickers"]:
                    existing["tickers"].append(ticker)
                continue
            merged[key] = {
                "source": article.get("source", ""),
                "title": title,
                "url": url,
                "published": article.get("published", ""),
                "tickers": [ticker],
            }

    articles: list[dict] = []
    for article in merged.values():
        tickers_for_article = article.get("tickers") or []
        if not tickers_for_article:
            continue
        if filter_mode == "earnings":
            badges = earnings_badges(article["title"])
            if not badges:
                continue
            article["badges"] = badges
            positive, note = earnings_verdict(badges)
            article["positive"] = positive
            if note:
                article["note"] = note
        articles.append(article)

    positive_tickers: list[dict] = []
    if filter_mode == "earnings":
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
            {"symbol": ticker, "note": notes_by_ticker[ticker]}
            for ticker in clean if ticker in notes_by_ticker
        ]

    return {
        "articles": articles,
        "positiveTickers": positive_tickers,
        "ledgers": ledgers,
        "sourceStatus": source_status,
        "sources": chosen,
        "tickers": clean,
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "refresh": bool(refresh),
        "filter": filter_mode,
    }
