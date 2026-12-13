"""Daily OHLCV from the selected provider, cached per (provider, ticker, range)."""

from __future__ import annotations

import gzip
import json
import math
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

from .chart import CACHE_DIR

CACHE_DIR_OHLCV = CACHE_DIR / "ohlcv"
_CACHE_TTL = 900


def _http_json(url: str, timeout: int = 20, headers: dict | None = None) -> dict | None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", **(headers or {})})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
        return json.loads(raw)
    except Exception:  # noqa: BLE001 - caller records the failure
        return None


def _normalize(data: dict) -> dict | None:
    try:
        result = data["chart"]["result"][0]
        meta = result["meta"]
        ts = result["timestamp"]
        q = result["indicators"]["quote"][0]
    except (KeyError, TypeError, IndexError):
        return None
    opens = q.get("open") or []
    highs = q.get("high") or []
    lows = q.get("low") or []
    closes = q.get("close") or []
    vols = q.get("volume") or []
    rows = []
    for i, t in enumerate(ts):
        try:
            row = (float(opens[i]), float(highs[i]), float(lows[i]),
                   float(closes[i]))
            vol = float(vols[i] or 0)
        except (IndexError, TypeError, ValueError):
            continue
        if any(x != x for x in row):   # NaN
            continue
        rows.append({
            "time": time.strftime("%Y-%m-%d", time.gmtime(t)),
            "open": row[0], "high": row[1], "low": row[2], "close": row[3],
            "volume": vol,
        })
    if len(rows) < 2:
        return None
    return {
        "symbol": meta.get("symbol"),
        "exchange": meta.get("exchangeName"),
        "currency": meta.get("currency"),
        "candles": rows,
    }


def _rows_payload(ticker: str, rows: list[dict], source: str) -> dict | None:
    valid = {}
    for row in rows:
        try:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["time"]):
                continue
            prices = [float(row[key]) for key in ("open", "high", "low", "close")]
            volume = float(row.get("volume") or 0)
            if not all(math.isfinite(n) and n > 0 for n in prices) \
                    or not math.isfinite(volume) or volume < 0:
                continue
            valid[row["time"]] = {**row, **dict(zip(
                ("open", "high", "low", "close"), prices)), "volume": volume}
        except (KeyError, TypeError, ValueError):
            continue
    if len(valid) < 2:
        return None
    return {"symbol": ticker, "exchange": None, "currency": "USD",
            "source": source, "candles": [valid[day] for day in sorted(valid)]}


def _massive(ticker: str, span: str, http_json) -> dict | None:
    key = os.environ.get("MASSIVE_API_KEY", "").strip()
    if not key:
        return None
    end = date.today()
    start = (date(2003, 9, 10) if span == "max" else
             end - timedelta(days={"1y": 366, "2y": 732, "5y": 1830}[span]))
    url = (f"https://api.massive.com/v2/aggs/ticker/{urllib.parse.quote(ticker, safe='')}"
           f"/range/1/day/{start}/{end}?adjusted=true&sort=asc&limit=50000")
    rows = []
    seen = set()
    while url and url not in seen and len(seen) < 100:
        seen.add(url)
        data = http_json(url, headers={"Authorization": f"Bearer {key}"})
        if not data or data.get("status") in ("ERROR", "NOT_AUTHORIZED"):
            return None
        for row in data.get("results") or []:
            try:
                rows.append({"time": time.strftime("%Y-%m-%d", time.gmtime(float(row["t"]) / 1000)),
                             "open": row.get("o"), "high": row.get("h"),
                             "low": row.get("l"), "close": row.get("c"),
                             "volume": row.get("v")})
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                continue
        url = data.get("next_url")
        # Never forward the bearer credential to a provider-supplied other host.
        if url and (urllib.parse.urlsplit(url).scheme != "https"
                    or urllib.parse.urlsplit(url).netloc != "api.massive.com"):
            return None
    if url:
        return None  # incomplete/repeated pagination must not enter the cache
    return _rows_payload(ticker, rows, "massive")


def _public_prices(ticker: str, span: str, source: str, http_json) -> dict | None:
    symbol = urllib.parse.quote(ticker, safe="")
    if source == "yahoo":
        data = http_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
                         f"?range={span}&interval=1d")
        result = _normalize(data) if data else None
        if result:
            result["source"] = source
        return result
    if source == "stockanalysis":
        data = http_json(f"https://stockanalysis.com/api/symbol/s/{symbol}/history?range=5Y&period=Daily")
        rows = [{"time": row.get("t"), "open": row.get("o"), "high": row.get("h"),
                 "low": row.get("l"), "close": row.get("c"), "volume": row.get("v")}
                for row in (data or {}).get("data") or []]
        result = _rows_payload(ticker, rows, source)
        if result:
            return result
        return _public_prices(ticker, span, "nasdaq", http_json)
    start = date.today() - timedelta(days={"1y": 366, "2y": 732, "5y": 1830, "max": 8500}[span])
    data = http_json(f"https://api.nasdaq.com/api/quote/{symbol}/historical"
                     f"?assetclass=stocks&fromdate={start}&limit=9999")
    rows = []
    for row in (((data or {}).get("data") or {}).get("tradesTable") or {}).get("rows") or []:
        try:
            month, day, year = row["date"].split("/")
            money = lambda key: float(str(row[key]).replace("$", "").replace(",", ""))
            rows.append({"time": f"{year}-{month}-{day}", "open": money("open"),
                         "high": money("high"), "low": money("low"),
                         "close": money("close"), "volume": money("volume")})
        except (KeyError, TypeError, ValueError):
            continue
    return _rows_payload(ticker, rows, "nasdaq")


def daily_ohlcv(ticker: str, http_json=_http_json, use_cache: bool = True,
                range_: str = "1y", *, source: str = "massive") -> dict | None:
    """{symbol, exchange, currency, candles:[{time,open,high,low,close,volume}]} | None."""
    span = range_ if re.fullmatch(r"(?:1y|2y|5y|max)", str(range_)) else "1y"
    if source not in ("massive", "stockanalysis", "nasdaq", "yahoo") \
            or not re.fullmatch(r"[A-Za-z0-9.^=\-]{1,32}", ticker):
        return None
    if source == "massive" and not os.environ.get("MASSIVE_API_KEY", "").strip():
        return None
    cache_path = CACHE_DIR_OHLCV / source / f"{ticker}-{span}.json"
    if use_cache and cache_path.exists() \
            and time.time() - cache_path.stat().st_mtime < _CACHE_TTL:
        try:
            return json.loads(cache_path.read_text())
        except (json.JSONDecodeError, OSError):
            pass
    normalized = (_massive(ticker, span, http_json) if source == "massive"
                  else _public_prices(ticker, span, source, http_json))
    if normalized and use_cache:
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(normalized))
        except OSError:
            pass
    return normalized


# --------------------------------------------------------------- intraday
#
# Intraday aggregates come from Massive only. Other providers keep the daily
# path above; callers must surface that instead of silently degrading.

INTRADAY_INTERVALS = {"5m": 5, "15m": 15, "30m": 30, "1h": 60,
                      "2h": 120, "195m": 195}

# Regular-session bars per session: 6.5 hours. A session-aligned 1h series has
# seven bars because the final bucket is 30 minutes long.
INTRADAY_BARS_PER_SESSION = {"5m": 78, "15m": 26, "30m": 13, "1h": 7,
                             "2h": 4, "195m": 2}
# Massive's native aggregates are aligned to the requested range start. The
# native 60m grid therefore starts at 10:00 ET and misses the opening half hour,
# while 2h and 195m grids drift (195m by 75 minutes a day). Build them from the
# stable 30m/15m regular-hours series instead, bucketed from the 09:30 ET open.
INTRADAY_AGGREGATES = {"1h": ("30m", 60), "2h": ("30m", 120),
                       "195m": ("15m", 195)}
# Bump an interval's cache key when its bar construction changes so a cached
# payload built with the old boundaries can never be reused.
_INTRADAY_CACHE_VERSION = {"1h": "session1"}

_INTRADAY_TTL = 60
# Intraday charts need enough 1h history to cover multi-year daily/weekly bars;
# intraday clients still request smaller windows unless they opt into it.
INTRADAY_MAX_SESSIONS = 1300
_INTRADAY_LOCK = threading.Lock()
_INTRADAY_INFLIGHT: dict[str, threading.Lock] = {}

_US_EASTERN = timezone(timedelta(hours=-5))  # overwritten by zoneinfo below
try:  # pragma: no cover - exercised on every runtime that has tzdata
    from zoneinfo import ZoneInfo

    _US_EASTERN = ZoneInfo("America/New_York")
except Exception:  # noqa: BLE001 - fall back to a fixed offset
    pass

_RTH_START = 9 * 60 + 30
_RTH_END = 16 * 60


def _inflight_lock(key: str) -> threading.Lock:
    with _INTRADAY_LOCK:
        lock = _INTRADAY_INFLIGHT.get(key)
        if lock is None:
            lock = threading.Lock()
            _INTRADAY_INFLIGHT[key] = lock
        return lock


def intraday_cache_path(source: str, ticker: str, interval: str):
    key = str(interval or "").strip().lower()
    version = _INTRADAY_CACHE_VERSION.get(key)
    suffix = f"-{version}" if version else ""
    return CACHE_DIR_OHLCV / source / f"{ticker}-{key}{suffix}.json"


def intraday_signals_path(interval: str):
    """Alert states computed from the cached intraday bars (Node builder)."""
    return CACHE_DIR_OHLCV.parent / "intraday-signals" / f"{interval}.json"


def intraday_ttm_path(interval: str):
    """Latest TTM squeeze state per symbol for one intraday interval."""
    return CACHE_DIR_OHLCV.parent / "intraday-ttm" / f"{interval}.json"


def intraday_cam_path(interval: str):
    """Latest Cammo buy/sell/sticky state per symbol for one interval."""
    return CACHE_DIR_OHLCV.parent / "intraday-cam" / f"{interval}.json"


_ET_OFFSETS: dict[str, int] = {}


def _et_offset_minutes(day: str) -> int:
    """Eastern offset (minutes, negative) for a UTC date; DST-safe for RTH."""
    cached = _ET_OFFSETS.get(day)
    if cached is not None:
        return cached
    try:
        noon = datetime.strptime(f"{day}T12:00:00", "%Y-%m-%dT%H:%M:%S").replace(
            tzinfo=timezone.utc)
        offset = int(noon.astimezone(_US_EASTERN).utcoffset().total_seconds()
                     // 60)
    except (TypeError, ValueError, OSError, OverflowError):
        offset = -300
    _ET_OFFSETS[day] = offset
    return offset


def _rth_timestamp(ms: float) -> str | None:
    """Regular-hours bar label in UTC ISO form, or None outside 09:30-16:00 ET."""
    try:
        moment = datetime.fromtimestamp(float(ms) / 1000, tz=timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return None
    minutes = moment.hour * 60 + moment.minute \
        + _et_offset_minutes(moment.strftime("%Y-%m-%d"))
    if not _RTH_START <= minutes < _RTH_END:
        return None
    return moment.strftime("%Y-%m-%dT%H:%MZ")


def _massive_intraday(ticker: str, interval: str, sessions: int,
                      http_json, key: str, *,
                      include_forming: bool = False,
                      lookback_days: int | None = None) -> list[dict] | None:
    step = INTRADAY_INTERVALS[interval]
    end = date.today()
    start = end - timedelta(days=(
        max(1, int(lookback_days)) if lookback_days is not None
        else max(10, int(sessions * 1.8) + 5)))
    url = (f"https://api.massive.com/v2/aggs/ticker/"
           f"{urllib.parse.quote(ticker, safe='')}/range/{step}/minute/"
           f"{start}/{end}?adjusted=true&sort=asc&limit=50000")
    rows: dict[str, dict] = {}
    seen: set[str] = set()
    while url and url not in seen and len(seen) < 100:
        seen.add(url)
        data = None
        for attempt in range(3):
            data = http_json(url, headers={"Authorization": f"Bearer {key}"})
            if data is not None:
                break
            # A transient network/429 failure should not drop the symbol (and
            # with it a slice of the screener universe) on the first try.
            if attempt < 2:
                time.sleep(1.0 + attempt * 1.5)
        if not data or data.get("status") in ("ERROR", "NOT_AUTHORIZED"):
            return None
        for raw in data.get("results") or []:
            try:
                stamp = _rth_timestamp(raw["t"])
                if not stamp:
                    continue
                prices = [float(raw[k]) for k in ("o", "h", "l", "c")]
                volume = float(raw.get("v") or 0)
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                continue
            if not all(math.isfinite(n) and n > 0 for n in prices) \
                    or not math.isfinite(volume) or volume < 0:
                continue
            rows[stamp] = {"time": stamp, "open": prices[0], "high": prices[1],
                           "low": prices[2], "close": prices[3],
                           "volume": volume}
        url = data.get("next_url")
        if url and (urllib.parse.urlsplit(url).scheme != "https"
                    or urllib.parse.urlsplit(url).netloc != "api.massive.com"):
            return None
    if url:
        return None
    bars = [rows[key_] for key_ in sorted(rows)]
    if not bars:
        return []
    # Drop the trailing, still-forming bar so repeated refreshes do not flicker.
    now = time.time()
    last = bars[-1]
    try:
        last_ms = datetime.strptime(last["time"], "%Y-%m-%dT%H:%MZ").replace(
            tzinfo=timezone.utc).timestamp()
    except ValueError:
        return bars
    if not include_forming and last_ms + step * 60 > now:
        bars = bars[:-1]
    # Keep the newest `sessions` trading dates.
    dates: list[str] = []
    for bar in bars:
        day = bar["time"][:10]
        if not dates or dates[-1] != day:
            dates.append(day)
    keep = set(dates[-max(1, min(INTRADAY_MAX_SESSIONS, int(sessions))):])
    return [bar for bar in bars if bar["time"][:10] in keep]


def _aggregate_intraday(rows: list[dict], span: int, *,
                        include_forming: bool = False) -> list[dict]:
    """Combine RTH bars into session-aligned buckets starting at 09:30 ET."""
    buckets: dict[str, dict] = {}
    for bar in rows:
        try:
            day = bar["time"][:10]
            utc_minutes = int(bar["time"][11:13]) * 60 + int(bar["time"][14:16])
        except (KeyError, TypeError, ValueError):
            continue
        minutes = utc_minutes + _et_offset_minutes(day)
        index = (minutes - _RTH_START) // span
        start = _RTH_START + index * span
        if index < 0 or start >= _RTH_END:
            continue
        label_minutes = start - _et_offset_minutes(day)
        label = (f"{day}T{label_minutes // 60:02d}:{label_minutes % 60:02d}Z")
        current = buckets.get(label)
        if current is None:
            buckets[label] = {
                "time": label, "open": bar["open"], "high": bar["high"],
                "low": bar["low"], "close": bar["close"],
                "volume": bar["volume"],
            }
        else:
            current["high"] = max(current["high"], bar["high"])
            current["low"] = min(current["low"], bar["low"])
            current["close"] = bar["close"]
            current["volume"] += bar["volume"]
    bars = [buckets[key] for key in sorted(buckets)]
    if not bars:
        return bars
    # Drop the bucket that is still forming. The closing bucket is shortened
    # to 16:00 ET, so use its real end rather than start + full span; otherwise
    # the 15:30 1h bucket is withheld for an extra half hour.
    last = bars[-1]
    try:
        day = last["time"][:10]
        offset = _et_offset_minutes(day)
        start_minutes = (
            int(last["time"][11:13]) * 60 + int(last["time"][14:16])
            - offset)
        end_minutes = min(start_minutes + span, _RTH_END) + offset
        midnight = datetime.strptime(day, "%Y-%m-%d").replace(
            tzinfo=timezone.utc)
        end_ms = (midnight + timedelta(minutes=end_minutes)).timestamp()
    except (KeyError, TypeError, ValueError):
        return bars
    if not include_forming and end_ms > time.time():
        bars = bars[:-1]
    return bars


def _intraday_dates(candles: list[dict]) -> list[str]:
    """Ordered trading dates represented by intraday candles."""
    dates: list[str] = []
    for candle in candles or []:
        if not isinstance(candle, dict):
            continue
        day = str(candle.get("time") or "")[:10]
        if day and (not dates or dates[-1] != day):
            dates.append(day)
    return dates


def intraday_ohlcv(ticker: str, interval: str = "5m", sessions: int = 6, *,
                   source: str = "massive", http_json=_http_json,
                   use_cache: bool = True, force: bool = False,
                   allow_fetch: bool = True,
                   max_age: float = _INTRADAY_TTL) -> dict | None:
    """Regular-hours intraday candles for one symbol, newest `sessions` dates.

    Massive-only by design: returns None for every other source. The cache is
    short-lived (60 s) so charts stay close to the delayed feed without
    hammering the provider.
    """
    if source != "massive":
        return None
    interval = str(interval or "5m").strip().lower()
    if interval not in INTRADAY_INTERVALS:
        raise ValueError(f"unknown intraday interval: {interval!r}")
    if not re.fullmatch(r"[A-Za-z0-9.^=\-]{1,32}", ticker or ""):
        return None
    sessions = max(1, min(INTRADAY_MAX_SESSIONS, int(sessions or 1)))
    key = os.environ.get("MASSIVE_API_KEY", "").strip()

    path = intraday_cache_path(source, ticker, interval)
    cached = None
    if use_cache and not force and path.exists() \
            and time.time() - path.stat().st_mtime < max_age:
        try:
            cached = json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            cached = None
        if not isinstance(cached, dict):
            cached = None
        elif int(cached.get("sessions") or 0) < sessions:
            cached = None

    if cached is None:
        if not allow_fetch or not key:
            return None
        with _inflight_lock(str(path)):
            # Another request may have refreshed the file while we waited.
            if use_cache and not force and path.exists() \
                    and time.time() - path.stat().st_mtime < max_age:
                try:
                    fresh = json.loads(path.read_text())
                except (json.JSONDecodeError, OSError):
                    fresh = None
                if isinstance(fresh, dict) \
                        and int(fresh.get("sessions") or 0) >= sessions:
                    cached = fresh
            if cached is None:
                aggregate = INTRADAY_AGGREGATES.get(interval)
                source_interval = aggregate[0] if aggregate else interval
                rows = _massive_intraday(ticker, source_interval, sessions,
                                         http_json, key)
                if rows is None:
                    return None
                if aggregate:
                    rows = _aggregate_intraday(rows, aggregate[1])
                actual_sessions = len(_intraday_dates(rows))
                payload = {"symbol": ticker, "interval": interval,
                           "sessions": actual_sessions, "source": source,
                           "fetchedAt": time.time(),
                           "candles": rows}
                result = {**payload, "sessions": sessions}
                if use_cache:
                    try:
                        # A small chart/warm request must not erase a wider
                        # window (multi-year 1h history).
                        cached_payload = payload
                        previous = None
                        previous_sessions = 0
                        if path.exists():
                            try:
                                previous = json.loads(path.read_text())
                            except (json.JSONDecodeError, OSError):
                                previous = None
                            previous_sessions = (
                                int(previous.get("sessions") or 0)
                                if isinstance(previous, dict) else 0)
                            if previous_sessions > actual_sessions:
                                by_time = {
                                    str(c.get("time")): c
                                    for c in previous.get("candles") or []
                                    if isinstance(c, dict)
                                }
                                for candle in rows:
                                    by_time[str(candle.get("time"))] = candle
                                merged = [
                                    by_time[key] for key in sorted(by_time)
                                ]
                                cached_payload = {
                                    **payload,
                                    "sessions": max(
                                        previous_sessions, actual_sessions),
                                    "candles": merged,
                                }
                                dates = _intraday_dates(merged)
                                keep = set(dates[-sessions:])
                                result = {
                                    **cached_payload,
                                    "sessions": sessions,
                                    "candles": [
                                        candle for candle in merged
                                        if str(candle.get("time") or "")[:10]
                                        in keep
                                    ],
                                }
                        # Keep the file's mtime when the candles did not
                        # change. The Cammo/TTM freshness checks use mtimes, and
                        # chart fetches must not make unchanged artifacts look
                        # stale.
                        unchanged = (
                            isinstance(previous, dict)
                            and previous.get("interval") == interval
                            and previous.get("source") == source
                            and int(previous.get("sessions") or 0)
                            == int(cached_payload.get("sessions") or 0)
                            and previous.get("candles")
                            == cached_payload.get("candles")
                        )
                        if not unchanged:
                            path.parent.mkdir(parents=True, exist_ok=True)
                            temp = path.with_suffix(".tmp")
                            temp.write_text(json.dumps(cached_payload))
                            os.replace(temp, path)
                    except OSError:
                        pass
                return result

    candles = cached.get("candles") or []
    dates: list[str] = []
    for candle in candles:
        day = str(candle.get("time") or "")[:10]
        if day and (not dates or dates[-1] != day):
            dates.append(day)
    keep = set(dates[-sessions:])
    return {
        "symbol": cached.get("symbol") or ticker,
        "interval": interval,
        "sessions": sessions,
        "source": source,
        "fetchedAt": cached.get("fetchedAt"),
        "candles": [c for c in candles if str(c.get("time") or "")[:10] in keep],
    }


def market_open(now: datetime | None = None, *, grace_minutes: int = 30) -> bool:
    """Whether the US regular session (plus a short close grace) is open."""
    moment = (datetime.now(tz=timezone.utc) if now is None
              else now.astimezone(timezone.utc))
    try:
        eastern = moment.astimezone(_US_EASTERN)
    except (ValueError, OSError, OverflowError):
        eastern = moment
    if eastern.weekday() >= 5:
        return False
    minutes = eastern.hour * 60 + eastern.minute
    return _RTH_START <= minutes < _RTH_END + max(0, int(grace_minutes))


def intraday_forming(ticker: str, interval: str = "5m", *,
                     source: str = "massive",
                     http_json=_http_json) -> dict | None:
    """Newest regular-hours bar, including the still-forming bucket.

    The live stream uses this to push the rightmost candle. It deliberately
    bypasses every cache: the completed-bar cache and the signal/TTM/Cammo
    artifacts must never see a partially formed bar.
    """
    if source != "massive":
        return None
    interval = str(interval or "5m").strip().lower()
    if interval not in INTRADAY_INTERVALS:
        raise ValueError(f"unknown intraday interval: {interval!r}")
    if not re.fullmatch(r"[A-Za-z0-9.^=\-]{1,32}", ticker or ""):
        return None
    key = os.environ.get("MASSIVE_API_KEY", "").strip()
    if not key:
        return None
    aggregate = INTRADAY_AGGREGATES.get(interval)
    source_interval = aggregate[0] if aggregate else interval
    rows = _massive_intraday(ticker, source_interval, 2, http_json, key,
                             include_forming=True, lookback_days=4)
    if rows is None:
        return None
    if aggregate:
        rows = _aggregate_intraday(rows, aggregate[1], include_forming=True)
    if not rows:
        return None
    bar = rows[-1]
    try:
        epoch = datetime.strptime(
            bar["time"], "%Y-%m-%dT%H:%MZ").replace(
                tzinfo=timezone.utc).timestamp()
    except (KeyError, TypeError, ValueError):
        epoch = None
    return {
        "symbol": ticker,
        "interval": interval,
        "source": source,
        "asOf": time.time(),
        "barTime": epoch,
        "bar": bar,
        "forming": True,
    }

