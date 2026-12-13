"""TradingView chart integration for the viewer.

- detects the indicators a decision actually mentions (exact periods kept as
  text labels; TradingView supports neither URL nor widget inputs for periods)
- maps a Yahoo ticker to a TradingView exchange-prefixed symbol
- builds the chart deep-link and the Advanced-Chart widget study list

No third-party dependency server-side; tv.js is loaded in the browser only.
"""

from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

CACHE_DIR = Path(__file__).resolve().parent / "cache"
_EXCHANGE_CACHE = CACHE_DIR / "exchanges.json"
_CACHE_TTL = 86400

# ---------------------------------------------------------------- indicators

INDICATOR_RULES = [
    ("EMA", re.compile(r"\bEMA\b", re.I), "MAExp@tv-basicstudies"),
    ("SMA", re.compile(r"\b(?:SMA|simple\s+moving\s+average)\b", re.I),
     "MASimple@tv-basicstudies"),
    ("RSI", re.compile(r"\bRSI(?:\s*\((\d+)\))?", re.I), "RSI@tv-basicstudies"),
    ("MACD", re.compile(r"\bMACD\b", re.I), "MACD@tv-basicstudies"),
    ("ATR", re.compile(r"\bATR\b", re.I), "ATR@tv-basicstudies"),
    ("VWAP", re.compile(r"\bVWAP\b", re.I), "VWAP@tv-basicstudies"),
    ("BOLL", re.compile(r"\bBollinger\s*(?:Bands?)?\b|\bBB\b", re.I),
     "BB@tv-basicstudies"),
    ("ADX", re.compile(r"\bADX\b", re.I), "ADX@tv-basicstudies"),
    ("STOCH", re.compile(r"\b(?:Stoch(?:astic)?|KDJ)\b", re.I),
     "Stochastic@tv-basicstudies"),
]

_PERIOD_BEFORE = re.compile(r"\b(\d{1,4})[\s-]*day\b", re.I)
_PERIOD_PAREN = re.compile(r"\((\d{1,4})\)")


def _period_for(text: str, match: re.Match) -> int | None:
    """A stated period: inside the match ('RSI(14)'), '10-day EMA', 'EMA 10'."""
    if match.re.groups and match.group(1):
        return int(match.group(1))
    m2 = _PERIOD_BEFORE.search(text, max(0, match.start() - 14), match.end() + 6)
    if m2:
        return int(m2.group(1))
    tail = text[match.end():match.end() + 10]
    m3 = _PERIOD_PAREN.match(tail.strip())
    if m3:
        return int(m3.group(1))
    return None


def detect_indicators(text: str | None, cap: int = 6) -> list[dict]:
    """[{kind, period?, label, study}] deduped, capped, order of appearance."""
    found: list[dict] = []
    seen: set[tuple] = set()
    if not text:
        return found
    for kind, rx, study in INDICATOR_RULES:
        for match in rx.finditer(text):
            period = _period_for(text, match) if kind in ("EMA", "SMA", "RSI") else None
            key = (kind, period)
            if key in seen:
                break
            seen.add(key)
            label = f"{kind} {period}" if period else kind
            found.append({"kind": kind, "period": period, "label": label,
                          "study": study})
            break
        if len(found) >= cap:
            break
    return found


def indicators_label(indicators: list[dict]) -> str:
    return " · ".join(i["label"] for i in indicators) or "no specific indicators"


# ---------------------------------------------------------------- symbol

_SUFFIX_MAP = [
    (".HK", "HKEX"), (".T", "TSE"), (".L", "LSE"), (".SS", "SSE"), (".SZ", "SZSE"),
    (".TO", "TSX"), (".AX", "ASX"), (".NS", "NSE"), (".BO", "BSE"),
    (".MI", "MIL"), (".DE", "XETR"), (".PA", "EURONEXTPARIS"), (".SW", "SIX"),
]
_CRYPTO = {"BTC-USD": ("BINANCE", "BTCUSDT"), "ETH-USD": ("BINANCE", "ETHUSDT")}
_EXNAME_MAP = {"NASDAQ": "NASDAQ", "NYQ": "NYSE", "NMS": "NASDAQ", "NGM": "NASDAQ",
               "NCM": "NASDAQ", "PCX": "NYSEARCA", "ASE": "AMEX", "NGS": "NASDAQ"}


def _strip_suffix(ticker: str) -> str:
    for suf, _ in _SUFFIX_MAP:
        if ticker.upper().endswith(suf):
            return ticker[: -len(suf)]   # keep exchange-native padding (HKEX:0700)
    return ticker


def _fallback_symbol(ticker: str) -> str:
    up = ticker.upper()
    if up in _CRYPTO:
        ex, sym = _CRYPTO[up]
        return f"{ex}:{sym}"
    for suf, ex in _SUFFIX_MAP:
        if up.endswith(suf):
            return f"{ex}:{_strip_suffix(up)}"
    return up


def _http_json(url: str, timeout: int = 6) -> dict | None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            import gzip
            raw = gzip.decompress(raw)
        return json.loads(raw)
    except Exception:  # noqa: BLE001 - caller falls back to suffix mapping
        return None


def _yahoo_exchange(ticker: str, http_json=_http_json) -> str | None:
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
           f"?range=1d&interval=1d")
    data = http_json(url)
    try:
        ex = data["chart"]["result"][0]["meta"]["exchangeName"]
    except (TypeError, KeyError, IndexError):
        return None
    return (ex or "").upper() or None


def _cached_exchange(ticker: str, http_json=_http_json) -> str | None:
    """Cached Yahoo exchangeName -> TradingView exchange; None if unknown."""
    up = ticker.upper()
    cache: dict = {}
    try:
        cache = json.loads(_EXCHANGE_CACHE.read_text())
    except (OSError, json.JSONDecodeError):
        pass
    entry = cache.get(up)
    if entry and time.time() - entry.get("at", 0) < _CACHE_TTL:
        return entry.get("tv_exchange")

    yex = _yahoo_exchange(ticker, http_json)
    tv = _EXNAME_MAP.get(yex or "", None)
    if tv is None and yex:
        tv = yex.replace("GS", "").replace("EXCHANGE", "").strip() or None
    try:
        cache[up] = {"tv_exchange": tv, "yahoo": yex, "at": time.time()}
        _EXCHANGE_CACHE.parent.mkdir(parents=True, exist_ok=True)
        _EXCHANGE_CACHE.write_text(json.dumps(cache, indent=2))
    except OSError:
        pass
    return tv


def tradingview_symbol(ticker: str, http_json=_http_json) -> str:
    up = ticker.upper()
    if up in _CRYPTO:
        return f"{_CRYPTO[up][0]}:{_CRYPTO[up][1]}"
    tv = _cached_exchange(up, http_json)
    if tv:
        return f"{tv}:{up}"
    return _fallback_symbol(up)


# ---------------------------------------------------------------- payload

def chart_payload(ticker: str, decision_text: str | None,
                  http_json=_http_json) -> dict:
    indicators = detect_indicators(decision_text)
    symbol = tradingview_symbol(ticker, http_json)
    return {
        "symbol": symbol,
        "url": f"https://www.tradingview.com/chart/?symbol="
               f"{urllib.parse.quote(symbol)}&interval=1D",
        "indicators": indicators,
        "label": indicators_label(indicators),
        "studies": [i["study"] for i in indicators],
    }