"""Industry dashboard integration: snapshot API + single-flight refresh.

The dashboard itself is vendored from ../industries (React/TS, built into dist/).
The viewer serves its static build, reads data/index.json for the index API, and
reads the shared raw-bars cache for per-symbol hover charts, so browsing works
without Node. Refreshing runs the copied TS pipeline
(`npm run refresh`) as a subprocess; that is admin-only and needs node_modules.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, time as dt_time, timedelta, timezone
from pathlib import Path

SIGNAL_STATE_VERSION = 13
TTM_STATE_VERSION = 3
CAM_STATE_VERSION = 6

# Sticky sections are scoped to the current bar's trading-session age. The
# bars themselves are the fixed Cammo tab intervals, never the daily screen.
CAM_LOOKBACK_SESSIONS = {"1h": 5, "30m": 3, "15m": 1}
CAM_INTERVAL_MINUTES = {"5m": 5, "15m": 15, "30m": 30, "1h": 60}
# Score components are always read below the Cammo tab's own timeframe.
CAM_SCORE_INTERVALS = {"1h": "15m", "30m": "5m", "15m": "5m"}
CAM_SCORE_LOWER = {"1h": "5m", "30m": None, "15m": None}
# The feed can publish a bar a little after its close; do not demand it early.
CAM_BAR_SETTLE = timedelta(minutes=2)


def _previous_weekday(day):
    day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


def cam_expected_bar(interval: str, now: datetime | None = None) -> str | None:
    """Latest completed Cammo bar for an interval, as a UTC ISO timestamp.

    Session-aligned bars start at 09:30 ET and end at 16:00 ET. The final bar
    can be shorter than the interval. A two-minute settlement delay avoids
    rebuilding against a bar the delayed feed has not published yet.
    """
    from zoneinfo import ZoneInfo

    step = CAM_INTERVAL_MINUTES.get(str(interval or "").strip().lower())
    if step is None:
        return None
    eastern = ZoneInfo("America/New_York")
    moment = (now or datetime.now(timezone.utc)).astimezone(eastern)
    day = moment.date()
    open_dt = datetime.combine(day, dt_time(9, 30), tzinfo=eastern)
    close_dt = datetime.combine(day, dt_time(16, 0), tzinfo=eastern)

    def last_label(target_day):
        session_open = datetime.combine(target_day, dt_time(9, 30),
                                        tzinfo=eastern)
        session_close = datetime.combine(target_day, dt_time(16, 0),
                                         tzinfo=eastern)
        label = session_open
        while label + timedelta(minutes=step) < session_close:
            label += timedelta(minutes=step)
        return label

    if day.weekday() >= 5 or moment < open_dt:
        label = last_label(_previous_weekday(day))
    elif moment >= close_dt + CAM_BAR_SETTLE:
        label = last_label(day)
    else:
        label = None
        candidate = open_dt
        while candidate < close_dt:
            end = min(candidate + timedelta(minutes=step), close_dt)
            if end + CAM_BAR_SETTLE <= moment:
                label = candidate
            else:
                break
            candidate += timedelta(minutes=step)
        if label is None:
            label = last_label(_previous_weekday(day))
    return label.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def _cam_window_end(interval: str, now: datetime | None = None) -> float | None:
    """UTC timestamp when the current Cammo bar closes."""
    from zoneinfo import ZoneInfo

    bar = cam_expected_bar(interval, now)
    step = CAM_INTERVAL_MINUTES.get(interval)
    if not bar or not step:
        return None
    eastern = ZoneInfo("America/New_York")
    start = datetime.strptime(bar, "%Y-%m-%dT%H:%MZ").replace(
        tzinfo=timezone.utc)
    local = start.astimezone(eastern)
    close = datetime.combine(local.date(), dt_time(16, 0), tzinfo=eastern)
    return min(start.timestamp() + step * 60, close.timestamp())


def _cam_score_bar(interval: str, score_interval: str | None,
                   now: datetime | None = None) -> str | None:
    """Last score-timeframe bar fully inside the current Cammo bar."""
    step = CAM_INTERVAL_MINUTES.get(str(score_interval or ""))
    end = _cam_window_end(interval, now)
    if not step or end is None:
        return None
    return datetime.fromtimestamp(
        end - step * 60, tz=timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def cam_score_target(interval: str, now: datetime | None = None) -> str | None:
    return _cam_score_bar(interval, CAM_SCORE_INTERVALS.get(interval), now)


def cam_score_lower_target(interval: str,
                           now: datetime | None = None) -> str | None:
    return _cam_score_bar(interval, CAM_SCORE_LOWER.get(interval), now)


class IndustriesError(RuntimeError):
    """Snapshot missing/unreadable or refresh cannot start."""


# Same shape the watchlist parser accepts. Keep it strict: the value is used
# in a filesystem path below.
_SYMBOL_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
_BARS_CACHE_MAX = 128
# Universe-wide screening only needs the latest bars. Keeping a compact tail
# for every symbol avoids reparsing ~2.7k full cache files on each scan.
_RECENT_BARS = 64
_RECENT_CACHE_MAX = 4096


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _refresh_command(npm: str, force: bool) -> list[str]:
    """Build the refresh subprocess argv.

    The dashboard's Refresh button is a full refresh: it passes ``--force`` so
    ``fetchPrices`` does not reuse a same-UTC-day cache entry.
    """
    return [npm, "run", "refresh"] + (["--", "--force"] if force else [])


class IndustriesService:
    def __init__(self, root: Path, market_data=None, *, robo_path: Path | None = None):
        self.root = Path(root)
        self.market_data = market_data
        from .robotrader import RoboJournal
        self.robo_journal = RoboJournal(
            robo_path or self.root / "data" / "robotrader.sqlite3",
            cost_bps=float(os.environ.get("ROBOTRADER_COST_BPS", "5")))
        self._robo_lock = threading.Lock()
        self._lock = threading.RLock()
        self._snapshot: dict | None = None
        self._snapshot_mtime: tuple[str, float] | None = None
        self._bars: OrderedDict[str, tuple[float, list, list]] = OrderedDict()
        self._recent: OrderedDict[str, tuple[float, list]] = OrderedDict()
        self._signals: dict | None = None
        self._signals_mtime: tuple[str, float] | None = None
        self._intraday: OrderedDict[str, tuple[float, dict]] = OrderedDict()
        self._intraday_signals: dict | None = None
        self._intraday_signals_mtime: tuple[str, float] | None = None
        self._ttm_sqz_cache: dict[str, tuple[tuple[str, float], dict]] = {}
        self._ttm_sqz_lock = threading.Lock()
        self._ttm_sqz_build: dict = {
            "running": False,
            "interval": None,
            "startedAt": None,
            "finishedAt": None,
            "error": None,
        }
        self._cam_cache: dict[str, tuple[tuple[str, float], dict]] = {}
        self._cam_lock = threading.Lock()
        self._cam_build: dict = {
            "running": False,
            "interval": None,
            "startedAt": None,
            "finishedAt": None,
            "error": None,
        }
        self._index_tickers_mtime: tuple[str, float] | None = None
        self._index_tickers: set[str] = set()
        self._warm_lock = threading.Lock()
        self._warm_cancel = threading.Event()
        # Per-interval record of a completed warm: {sessions, at, bars, failed}.
        self._warm_coverage: dict[str, dict] = {}
        self._warm_state: dict = {
            "running": False,
            "interval": None,
            "sessions": None,
            "phase": None,
            "startedAt": None,
            "finishedAt": None,
            "done": 0,
            "total": 0,
            "error": None,
            "ready": False,
            "failed": [],
            "withBars": 0,
        }
        self._refresh_state: dict = {
            "running": False,
            "startedAt": None,
            "finishedAt": None,
            "done": 0,
            "total": 0,
            "error": None,
            "result": None,
        }
        self._log_tail: list[str] = []

    # ------------------------------------------------------------ snapshot

    @property
    def provider_root(self) -> Path | None:
        if self.market_data is None or self.market_data.source == "stockanalysis":
            return None  # keep the existing StockAnalysis/Nasdaq cache intact
        base = os.environ.get("INDUSTRIES_CACHE_DIR")
        root = Path(base).expanduser() if base else Path.home() / ".cache" / "industries-dashboard"
        return root / "providers" / self.market_data.source

    @property
    def snapshot_dir(self) -> Path:
        root = self.provider_root
        return root / "snapshots" if root else self.root / "data"

    @property
    def index_path(self) -> Path:
        return self.snapshot_dir / "index.json"

    @property
    def meta_path(self) -> Path:
        return self.snapshot_dir / "meta.json"

    def _load(self) -> dict:
        path = self.index_path
        if not path.exists():
            source = self.market_data.source if self.market_data else "stockanalysis"
            raise IndustriesError(f"No industry data for {source} yet. Run Refresh to build it.")
        try:
            mtime = (str(path), path.stat().st_mtime)
            with self._lock:
                if self._snapshot is None or self._snapshot_mtime != mtime:
                    self._snapshot = json.loads(path.read_text(encoding="utf-8"))
                    self._snapshot_mtime = mtime
                return self._snapshot
        except (OSError, json.JSONDecodeError) as exc:
            raise IndustriesError(f"Industry snapshot unreadable: {exc}") from exc

    def invalidate(self) -> None:
        """Drop every cached artifact after a successful refresh."""
        with self._lock:
            self._snapshot = None
            self._snapshot_mtime = None
            self._signals = None
            self._signals_mtime = None
            self._bars.clear()
            self._recent.clear()
            self._intraday.clear()
            self._intraday_signals = None
            self._intraday_signals_mtime = None
            self._index_tickers_mtime = None
        with self._warm_lock:
            self._warm_coverage.clear()

    def meta(self) -> dict:
        raw = self._load()
        return raw.get("meta") or {}

    def indexes(self, dataset: str | None = None) -> dict:
        raw = self._load()
        details = raw.get("details") or []
        if dataset in ("industries", "themes"):
            details = [d for d in details
                       if (d.get("dataset") or "industries") == dataset]
        symbols = {
            c.get("symbol")
            for d in details
            for c in (d.get("constituents") or [])
        }
        return {
            "meta": raw.get("meta") or {},
            # Reference API hides constituents from the tile payload.
            "indexes": [{k: v for k, v in d.items() if k != "constituents"}
                        for d in details],
            "stockSignals": [
                s for s in raw.get("stockSignals") or []
                if s.get("symbol") in symbols
            ],
        }

    def snapshot(self) -> dict:
        """Raw snapshot, including per-index constituents (screener)."""
        return self._load()

    @property
    def signals_path(self) -> Path:
        return self.snapshot_dir / "constituent-signals.json"

    def signals(self) -> dict:
        """Per-symbol indicator alert states (optional build artifact)."""
        path = self.signals_path
        try:
            mtime = (str(path), path.stat().st_mtime)
            with self._lock:
                if self._signals is None or self._signals_mtime != mtime:
                    self._signals = json.loads(path.read_text(encoding="utf-8"))
                    self._signals_mtime = mtime
                return self._signals
        except (OSError, json.JSONDecodeError):
            return {}

    def stock_universe(self, extra_symbols=None,
                       timeframe: str = "daily") -> list[dict]:
        """Flat constituent list with precomputed per-stock signals.

        ``timeframe`` selects the stored signal state that feeds the alert and
        signal tabs: ``"daily"`` or ``"weekly"``. Liquidity, session counts
        (pocket pivots) and the cross-sectional RS rating always
        stay daily because they are not computed on weekly bars.
        """
        from . import screener as screener_mod
        timeframe = ("weekly" if str(timeframe).strip().lower() == "weekly"
                     else "daily")
        raw = self.snapshot()
        signals = self.signals()
        rows, _ = screener_mod.build_universe(
            raw, signals, lookback=1, timeframe=timeframe,
            extra_symbols=extra_symbols)
        signal_map = (signals or {}).get("signals") or {}
        for row in rows:
            state = signal_map.get(row["symbol"]) or {}
            if timeframe == "weekly":
                weekly = state.get("weekly")
                active = weekly if isinstance(weekly, dict) else {}
            else:
                active = state
            row["signals"] = {
                key: active.get(key)
                for key in ("rt", "macd", "dss", "cmf", "efvr", "avwap",
                            "squeeze", "ttm", "weis", "ravi", "lmacd", "cam")
            }
            # EP9 stays daily even when the signal tabs use weekly bars.
            row["ep9"] = state.get("ep9")
            ravi = active.get("ravi") or {}
            row["ravi"] = ravi.get("value")
            row["raviDelta5"] = ravi.get("delta5")
            if timeframe == "weekly":
                row["rsiRoc"] = active.get("rsiRoc")
                row["obvSpikeRsi"] = active.get("obvSpikeRsi")
            peak = active.get("rsiRoc5Max")
            row["rsiRoc5Max"] = (
                float(peak) if isinstance(peak, (int, float))
                and math.isfinite(peak) else None)
            counts = state.get("pocketCounts") or {}
            pocket: dict[str, int] = {}
            for key in ("d10", "d25", "d65", "d100", "d200"):
                try:
                    pocket[key] = int(counts.get(key) or 0)
                except (TypeError, ValueError):
                    pocket[key] = 0
            row["pocketCounts"] = pocket
            adr = state.get("adr")
            row["adr"] = (float(adr) if isinstance(adr, (int, float))
                          and math.isfinite(adr) else None)
            dollar_volume = state.get("dollarVolume")
            row["dollarVolume"] = (
                float(dollar_volume)
                if isinstance(dollar_volume, (int, float))
                and math.isfinite(dollar_volume) else None)
        return rows

    def stock_memberships(self, symbol: str) -> dict:
        """Industry and theme index memberships for one ticker.

        The snapshot stores sector/section on each index and the tickers in
        its constituent list, so scanning details is enough to describe the
        stock without building the full universe.
        """
        target = str(symbol or "").strip().upper()
        sectors: list[str] = []
        sections: list[str] = []
        themes: list[str] = []
        theme_sections: list[str] = []
        raw = self.snapshot()
        for detail in raw.get("details") or []:
            members = detail.get("constituents") or []
            if not any(
                    str(item.get("symbol") or "").strip().upper() == target
                    for item in members):
                continue
            dataset = detail.get("dataset") or "industries"
            sector = str(detail.get("sector") or "").strip()
            section = str(detail.get("section") or "").strip()
            if dataset == "themes":
                if sector and sector not in themes:
                    themes.append(sector)
                if section and section not in theme_sections:
                    theme_sections.append(section)
            else:
                if sector and sector not in sectors:
                    sectors.append(sector)
                if section and section not in sections:
                    sections.append(section)
        return {
            "symbol": target,
            "sectors": sectors,
            "sections": sections,
            "themes": themes,
            "themeSections": theme_sections,
        }

    def stock_universe_meta(self) -> dict:
        """Freshness metadata for the stock universe endpoint."""
        meta = self.meta()
        signals = self.signals() or {}
        return {
            "asOf": signals.get("asOf") or meta.get("lastDate"),
            "generatedAt": signals.get("generatedAt") or meta.get("generatedAt"),
        }

    def freshness(self) -> dict:
        """Newest fetched/generated data available to every viewer tab."""
        try:
            meta = self.meta()
        except (IndustriesError, OSError, ValueError):
            meta = {}
        try:
            signals = self.signals() or {}
        except (OSError, ValueError):
            signals = {}
        try:
            spy = self.symbol_bars("SPY", limit=2, cached_only=True) or {}
            benchmark_date = spy.get("lastDate")
        except (ValueError, IndustriesError, OSError):
            benchmark_date = None
        sessions = [
            value for value in (
                meta.get("lastDate"),
                signals.get("asOf"),
                benchmark_date,
            ) if isinstance(value, str) and value
        ]
        generated = [
            value for value in (
                meta.get("generatedAt"),
                signals.get("generatedAt"),
            ) if isinstance(value, str) and value
        ]
        latest_generated = max(generated) if generated else None
        latest_fetched = meta.get("lastFetchAt") or latest_generated
        def count(value) -> int | None:
            return len(value) if isinstance(value, (list, tuple, set, dict)) else None

        return {
            "latestSession": max(sessions) if sessions else None,
            "latestFetchedAt": latest_fetched,
            "latestGeneratedAt": latest_generated,
            "expectedSession": meta.get("expectedDate"),
            "marketData": {
                "source": (self.market_data.source
                           if self.market_data else "massive"),
                "intraday": ((self.market_data.source
                              if self.market_data else "massive") == "massive"),
            },
            "coverage": {
                "requested": meta.get("symbolsRequested"),
                "withData": meta.get("symbolsWithData"),
                "failed": count(meta.get("fetchFailures")),
                "stale": count(meta.get("fetchStale")),
            },
            "sources": {
                "indexes": {
                    "asOf": meta.get("lastDate"),
                    "generatedAt": meta.get("generatedAt"),
                    "fetchedAt": meta.get("lastFetchAt"),
                },
                "signals": {
                    "asOf": signals.get("asOf"),
                    "generatedAt": signals.get("generatedAt"),
                },
                "benchmark": {"asOf": benchmark_date},
            },
        }

    def detail(self, key: str) -> dict | None:
        raw = self._load()
        needle = str(key or "").strip().lower()
        for item in raw.get("details") or []:
            if str(item.get("id", "")).lower() == needle \
                    or str(item.get("ticker", "")).lower() == needle:
                return item
        return None

    # --------------------------------------------------------- symbol bars

    @property
    def bars_dir(self) -> Path:
        """Raw daily bars, shared with the TS pipeline via its cache dir."""
        if self.provider_root:
            return self.provider_root / "bars"
        base = os.environ.get("INDUSTRIES_CACHE_DIR")
        root = Path(base).expanduser() if base \
            else Path.home() / ".cache" / "industries-dashboard"
        return root / "bars"

    def symbol_bars(self, symbol: str, limit: int = 260, *,
                    cached_only: bool = False, interval: str = "daily",
                    sessions: int = 6, max_age: float = 60) -> dict | None:
        """Daily OHLCV for one stock ticker, newest `limit` bars.

        Raises ValueError for malformed symbols (mapped to 400) and returns
        None when the symbol has no cached bars (mapped to 404).
        cached_only disables on-demand fetching for universe-wide screening.
        `interval` selects an intraday series (5m/15m/30m/1h/2h/195m); daily and its
        derived weekly series are the default.
        """
        sym = str(symbol or "").strip().upper()
        if not _SYMBOL_RE.fullmatch(sym):
            raise ValueError(f"invalid symbol: {symbol!r}")
        if interval and interval != "daily":
            return self._intraday_bars(sym, interval, limit, sessions,
                                       cached_only=cached_only, max_age=max_age)
        path = self.bars_dir / f"{sym}.json"
        cache_key = str(path) if self.market_data else sym
        try:
            mtime = path.stat().st_mtime
        except FileNotFoundError:
            if cached_only:
                return None
            # ETFs/ADRs and analyzed names outside the industry universe:
            # serve the same daily shape from the selected provider so watchlist
            # charts still work for tracked tickers.
            try:
                from .market import daily_ohlcv
                fetch = self.market_data.daily_ohlcv if self.market_data else daily_ohlcv
                payload = fetch(sym, range_="5y")
            except Exception:  # noqa: BLE001 - chart simply reports no data
                payload = None
            candles = (payload or {}).get("candles") or []
            bars = [
                [candle["time"], candle["open"], candle["high"],
                 candle["low"], candle["close"], candle["close"],
                 candle.get("volume") or 0]
                for candle in candles
                if isinstance(candle, dict) and candle.get("time")
            ]
            trimmed = bars[-max(1, int(limit)):]
            return {
                "symbol": (payload or {}).get("symbol") or sym,
                "lastDate": trimmed[-1][0] if trimmed else None,
                "bars": trimmed,
                "weekly": [],
                "source": (payload or {}).get("source"),
            } if trimmed else None
        except OSError as exc:
            raise IndustriesError(f"symbol bars unreadable: {exc}") from exc

        if cached_only and limit <= _RECENT_BARS:
            wanted = max(1, int(limit))
            with self._lock:
                full = self._bars.get(cache_key)
                if full is not None and full[0] == mtime:
                    bars = full[1][-wanted:]
                else:
                    cached = self._recent.get(cache_key)
                    if cached is not None and cached[0] == mtime:
                        self._recent.move_to_end(cache_key)
                        bars = cached[1][-wanted:]
                    else:
                        try:
                            raw = json.loads(path.read_text(encoding="utf-8"))
                            loaded = raw.get("bars") or []
                        except (OSError, json.JSONDecodeError) as exc:
                            raise IndustriesError(
                                f"symbol bars unreadable: {exc}") from exc
                        if not isinstance(loaded, list):
                            loaded = []
                        recent = loaded[-_RECENT_BARS:]
                        self._recent[cache_key] = (mtime, recent)
                        self._recent.move_to_end(cache_key)
                        while len(self._recent) > _RECENT_CACHE_MAX:
                            self._recent.popitem(last=False)
                        bars = recent[-wanted:]
            return {
                "symbol": sym,
                "lastDate": bars[-1][0] if bars else None,
                "bars": bars,
                "weekly": [],
            }

        with self._lock:
            cached = self._bars.get(cache_key)
            if cached is not None and cached[0] == mtime:
                self._bars.move_to_end(cache_key)
                bars, weekly = cached[1], cached[2]
            else:
                try:
                    raw = json.loads(path.read_text(encoding="utf-8"))
                    bars = raw.get("bars") or []
                    weekly = raw.get("weekly") or []
                except (OSError, json.JSONDecodeError) as exc:
                    raise IndustriesError(
                        f"symbol bars unreadable: {exc}") from exc
                if not isinstance(bars, list):
                    bars = []
                if not isinstance(weekly, list):
                    weekly = []
                self._bars[cache_key] = (mtime, bars, weekly)
                self._bars.move_to_end(cache_key)
                while len(self._bars) > _BARS_CACHE_MAX:
                    self._bars.popitem(last=False)

        trimmed = bars[-max(1, int(limit)):]
        return {
            "symbol": sym,
            "lastDate": trimmed[-1][0] if trimmed else None,
            "bars": trimmed,
            "weekly": weekly[-max(1, int(limit)):],
        }

    # ------------------------------------------------------------ intraday

    def _snapshot_index_tickers(self) -> set[str]:
        """Synthetic index/theme tickers never resolve to intraday bars."""
        raw = self._load()
        try:
            mtime = (str(self.index_path), self.index_path.stat().st_mtime)
        except OSError:
            mtime = None
        with self._lock:
            if mtime is not None and self._index_tickers_mtime == mtime:
                return self._index_tickers
        tickers: set[str] = set()
        for item in raw.get("details") or []:
            ticker = str(item.get("ticker") or "").strip().upper()
            if ticker:
                tickers.add(ticker)
        for item in (raw.get("meta") or {}).get("indexes") or []:
            ticker = str(item.get("ticker") or "").strip().upper()
            if ticker:
                tickers.add(ticker)
        with self._lock:
            self._index_tickers = tickers
            self._index_tickers_mtime = mtime
        return tickers

    def intraday_source(self) -> str:
        return self.market_data.source if self.market_data else "massive"

    def _intraday_bars(self, sym: str, interval: str, limit: int,
                       sessions: int, *, cached_only: bool = False,
                       force: bool = False,
                       max_age: float = 60) -> dict | None:
        from .market import (INTRADAY_INTERVALS, intraday_cache_path,
                             intraday_ohlcv)

        interval = str(interval or "").strip().lower()
        if interval not in INTRADAY_INTERVALS:
            raise ValueError(f"unknown intraday interval: {interval!r}")
        if sym in self._snapshot_index_tickers():
            return None
        source = self.intraday_source()
        if source != "massive":
            raise IndustriesError(
                "Intraday timeframes require the Massive market-data source "
                f"(current: {source}).")
        sessions = max(1, int(sessions or 1))
        # Screens reuse a warm cache for ~15 minutes; charts stay close to the
        # delayed feed. Never fetch while screening (cached_only).
        if cached_only:
            max_age = max(max_age, 900)
        key = f"{source}:{sym}:{interval}:{sessions}"
        path = intraday_cache_path(source, sym, interval)
        try:
            mtime = path.stat().st_mtime
        except OSError:
            mtime = None
        payload = None
        if not force and mtime is not None \
                and (time.time() - mtime) < max_age:
            with self._lock:
                hit = self._intraday.get(key)
                if hit is not None and hit[0] == mtime:
                    self._intraday.move_to_end(key)
                    payload = hit[1]
        if payload is None:
            payload = intraday_ohlcv(
                sym, interval, sessions, source=source, use_cache=True,
                force=force, allow_fetch=not cached_only, max_age=max_age)
            if payload is not None and payload.get("candles"):
                with self._lock:
                    self._intraday[key] = (mtime or 0.0, payload)
                    self._intraday.move_to_end(key)
                    while len(self._intraday) > 256:
                        self._intraday.popitem(last=False)
        if not payload:
            return None
        candles = payload.get("candles") or []
        if not candles:
            return None
        bars = [[c["time"], c["open"], c["high"], c["low"], c["close"],
                 c["close"], c.get("volume") or 0] for c in candles]
        trimmed = bars[-max(1, int(limit)):]
        return {
            "symbol": sym,
            "interval": interval,
            "lastDate": trimmed[-1][0] if trimmed else None,
            "bars": trimmed,
            "weekly": [],
            "delayed": True,
            "source": source,
            "fetchedAt": payload.get("fetchedAt"),
        }

    def warm_status(self) -> dict:
        with self._warm_lock:
            state = dict(self._warm_state)
            state["failed"] = list(self._warm_state.get("failed") or [])[-20:]
            return state

    def warm_intraday(self, interval: str, symbols, sessions: int = 6, *,
                      force: bool = False, build_signals: bool = False) -> dict:
        interval = str(interval or "").strip().lower()
        if interval not in ("5m", "15m", "30m", "1h", "2h", "195m"):
            raise ValueError(f"unknown intraday interval: {interval!r}")
        source = self.intraday_source()
        if source != "massive":
            raise IndustriesError(
                "Intraday timeframes require the Massive market-data source "
                f"(current: {source}).")
        wanted: list[str] = []
        seen: set[str] = set()
        for raw in symbols or []:
            sym = str(raw or "").strip().upper()
            if sym and sym not in seen and _SYMBOL_RE.fullmatch(sym):
                seen.add(sym)
                wanted.append(sym)
        with self._warm_lock:
            if self._warm_state.get("running"):
                running = self._warm_state.get("interval")
                if running and running != interval:
                    raise IndustriesError(
                        f"an intraday data load for {running} is already running")
                state = dict(self._warm_state)
                state["failed"] = list(state.get("failed") or [])[-20:]
                return state
            now = time.time()
            coverage = self._warm_coverage.get(interval)
            covered_bars: set[str] = set()
            covered: set[str] = set()
            if coverage and not force \
                    and now - float(coverage.get("at") or 0) < 900 \
                    and int(sessions) <= int(coverage.get("sessions") or 0):
                covered_bars = set(coverage.get("bars") or ())
                covered = covered_bars | set(coverage.get("failed") or ())
            wanted_set = set(wanted)
            reusable = wanted_set <= covered
            if reusable and build_signals \
                    and not self._intraday_signals_current(interval, wanted):
                reusable = False
            if reusable:
                with_bars = len(wanted_set & covered_bars)
                failures = sorted(wanted_set & (covered - covered_bars))[:20]
                self._warm_state.update({
                    "running": False,
                    "interval": interval,
                    "sessions": sessions,
                    "phase": "ready",
                    "startedAt": None,
                    "finishedAt": _now_iso(),
                    "done": len(wanted),
                    "total": len(wanted),
                    "error": None,
                    "ready": True,
                    "failed": failures,
                    "withBars": with_bars,
                    "reused": True,
                })
                state = dict(self._warm_state)
                state["failed"] = list(failures)
                return state
            pending = [sym for sym in wanted if sym not in covered]
            already_bars = len(wanted_set & covered_bars)
            already_covered = len(wanted) - len(pending)
            self._warm_state.update({
                "running": True,
                "interval": interval,
                "sessions": sessions,
                "phase": "fetching",
                "startedAt": _now_iso(),
                "finishedAt": None,
                "done": already_covered,
                "total": len(wanted),
                "error": None,
                "ready": False,
                "failed": [],
                "withBars": already_bars,
                "reused": False,
            })
        self._warm_cancel.clear()
        threading.Thread(target=self._run_warm,
                         args=(interval, pending, sessions, force, build_signals,
                               wanted, already_bars, already_covered),
                         daemon=True).start()
        return self.warm_status()

    def cancel_warm(self) -> dict:
        """Ask a running intraday load to stop; workers finish their request."""
        self._warm_cancel.set()
        return self.warm_status()

    def _run_warm(self, interval: str, symbols: list[str], sessions: int,
                  force: bool, build_signals: bool = False,
                  wanted_signals: list[str] | None = None,
                  already_bars: int = 0, already_covered: int = 0) -> None:
        failed: list[str] = []
        succeeded: set[str] = set()
        failed_set: set[str] = set()
        with_bars = already_bars
        processed = 0
        cancelled = False

        def one(sym: str) -> tuple[str, bool]:
            for attempt in range(2):
                try:
                    # Screens reuse bars for the documented 15-minute window;
                    # ↻ (force) still refreshes the interval on demand.
                    payload = self._intraday_bars(
                        sym, interval, 10_000, sessions, cached_only=False,
                        force=force, max_age=900)
                    if payload and payload.get("bars"):
                        return sym, True
                except Exception:  # noqa: BLE001 - one symbol never fails the warm
                    pass
                if attempt == 0:
                    time.sleep(1.0 + (0.5 * (len(failed) % 4)))
            return sym, False

        pool = ThreadPoolExecutor(max_workers=32)
        try:
            futures = {pool.submit(one, sym): sym for sym in symbols}
            for future in as_completed(futures):
                sym, ok = future.result()
                processed += 1
                if ok:
                    succeeded.add(sym)
                    with_bars += 1
                else:
                    failed_set.add(sym)
                    if len(failed) < 500:
                        failed.append(sym)
                with self._warm_lock:
                    self._warm_state["done"] = already_covered + processed
                if self._warm_cancel.is_set():
                    cancelled = True
                    for pending in futures:
                        pending.cancel()
                    break
            signals_wanted = list(wanted_signals or symbols)
            if not cancelled and build_signals \
                    and not self._intraday_signals_current(
                        interval, signals_wanted):
                with self._warm_lock:
                    self._warm_state["phase"] = "signals"
                self._build_intraday_signals(interval, signals_wanted)
            self._record_warm(interval, sessions, succeeded, failed_set, force)
            with self._warm_lock:
                self._warm_state.update({
                    "running": False,
                    "finishedAt": _now_iso(),
                    "ready": not cancelled,
                    "cancelled": cancelled,
                    "error": None if not cancelled else "cancelled",
                    "withBars": with_bars,
                    "failed": failed,
                })
        except Exception as exc:  # noqa: BLE001 - surface to status
            with self._warm_lock:
                self._warm_state.update({
                    "running": False,
                    "finishedAt": _now_iso(),
                    "ready": False,
                    "error": str(exc),
                    "failed": failed,
                })
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    def _record_warm(self, interval: str, sessions: int, bars: set[str],
                     failed: set[str], force: bool) -> None:
        """Remember which symbols a completed warm covered for this interval."""
        now = time.time()
        with self._warm_lock:
            previous = self._warm_coverage.get(interval)
            reuse_previous = bool(previous) and not force \
                and int(sessions) <= int(previous.get("sessions") or 0)
            merged_bars = set(previous.get("bars") or ()) if reuse_previous else set()
            merged_failed = set(previous.get("failed") or ()) if reuse_previous else set()
            merged_bars |= bars
            merged_failed = (merged_failed | failed) - merged_bars
            self._warm_coverage[interval] = {
                "sessions": (max(int(sessions), int(previous.get("sessions") or 0))
                             if reuse_previous else int(sessions)),
                "at": now,
                "bars": merged_bars,
                "failed": merged_failed,
            }

    def _intraday_signals_current(self, interval: str,
                                  symbols: list[str]) -> bool:
        """True when the cached alert states already cover these bars."""
        from .market import intraday_cache_path, intraday_signals_path

        path = intraday_signals_path(interval)
        try:
            signals_mtime = path.stat().st_mtime
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return False
        if raw.get("version") != SIGNAL_STATE_VERSION:
            return False
        covered = set((raw.get("signals") or {}).keys()) \
            | set(raw.get("skipped") or [])
        source = self.intraday_source()
        for sym in symbols:
            if sym not in covered:
                return False
            try:
                bars_mtime = intraday_cache_path(source, sym, interval) \
                    .stat().st_mtime
            except OSError:
                continue
            if bars_mtime > signals_mtime:
                return False
        return True

    def _build_intraday_signals(self, interval: str,
                                symbols: list[str]) -> None:
        """Compute alert states from the warmed intraday bars (Node engine)."""
        tsx = self.root / "node_modules" / ".bin" / "tsx"
        script = self.root / "scripts" / "build-intraday-signals.ts"
        if not tsx.exists():
            raise IndustriesError(
                "intraday alert builder is missing; run: cd industries && npm install")
        if not script.exists():
            raise IndustriesError("intraday alert builder script is missing")
        env = dict(os.environ)
        npm = self._npm()
        if npm:
            env["PATH"] = f"{Path(npm).parent}:{env.get('PATH', '')}"
        with tempfile.TemporaryDirectory() as tmp:
            symbols_file = Path(tmp) / "symbols.json"
            symbols_file.write_text(json.dumps(sorted(set(symbols))))
            try:
                proc = subprocess.run(
                    [str(tsx), str(script), "--interval", interval,
                     "--symbols-file", str(symbols_file)],
                    cwd=str(self.root), env=env, capture_output=True,
                    text=True, timeout=900)
            except (OSError, subprocess.SubprocessError) as exc:
                raise IndustriesError(
                    f"intraday alert build failed: {exc}") from exc
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise IndustriesError(
                "intraday alert build failed: "
                + (" | ".join(tail) or f"exit {proc.returncode}"))

    def intraday_signals(self, interval: str) -> dict | None:
        """Alert states computed from the cached intraday bars, or None."""
        from .market import intraday_signals_path

        path = intraday_signals_path(interval)
        try:
            mtime = (str(path), path.stat().st_mtime)
        except OSError:
            return None
        with self._lock:
            if self._intraday_signals_mtime == mtime:
                return self._intraday_signals
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(raw, dict):
            return None
        with self._lock:
            self._intraday_signals = raw
            self._intraday_signals_mtime = mtime
        return raw

    def ttm_sqz_states(self, interval: str) -> dict | None:
        """Latest TTM squeeze state per symbol for one intraday interval."""
        from .market import intraday_ttm_path

        path = intraday_ttm_path(interval)
        try:
            mtime = (str(path), path.stat().st_mtime)
        except OSError:
            return None
        with self._lock:
            cached = self._ttm_sqz_cache.get(interval)
            if cached and cached[0] == mtime:
                return cached[1]
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(raw, dict):
            return None
        with self._lock:
            self._ttm_sqz_cache[interval] = (mtime, raw)
        return raw

    def ttm_sqz_current(self, interval: str) -> bool:
        """True when the TTM artifact is newer than every cached bar file."""
        from .market import intraday_cache_path, intraday_ttm_path

        path = intraday_ttm_path(interval)
        try:
            built_at = path.stat().st_mtime
        except OSError:
            return False
        raw = self.ttm_sqz_states(interval)
        if not raw or raw.get("version") != TTM_STATE_VERSION:
            return False
        sample = intraday_cache_path(self.intraday_source(), "*", interval)
        try:
            for file in sample.parent.glob(sample.name):
                if file.stat().st_mtime > built_at:
                    return False
        except OSError:
            return False
        return True

    def ttm_sqz_build_status(self) -> dict:
        """Current background TTM-state build state."""
        with self._ttm_sqz_lock:
            return dict(self._ttm_sqz_build)

    def start_ttm_sqz_build(self, interval: str) -> dict:
        """Start a background TTM-state build unless one is already running."""
        with self._ttm_sqz_lock:
            if self._ttm_sqz_build.get("running"):
                return dict(self._ttm_sqz_build)
            self._ttm_sqz_build = {
                "running": True,
                "interval": interval,
                "startedAt": _now_iso(),
                "finishedAt": None,
                "error": None,
            }
        threading.Thread(target=self._run_ttm_sqz_build,
                         args=(interval,), daemon=True).start()
        return self.ttm_sqz_build_status()

    def _run_ttm_sqz_build(self, interval: str) -> None:
        error = None
        try:
            self._build_ttm_signals(interval)
        except Exception as exc:  # noqa: BLE001 - surface to status
            error = str(exc)
        with self._ttm_sqz_lock:
            self._ttm_sqz_build.update({
                "running": False,
                "finishedAt": _now_iso(),
                "error": error,
            })
        with self._lock:
            self._ttm_sqz_cache.pop(interval, None)

    def _build_ttm_signals(self, interval: str) -> None:
        """Compute latest TTM states from the cached intraday bars."""
        tsx = self.root / "node_modules" / ".bin" / "tsx"
        script = self.root / "scripts" / "build-ttm-signals.ts"
        if not tsx.exists():
            raise IndustriesError(
                "TTM builder is missing; run: cd industries && npm install")
        if not script.exists():
            raise IndustriesError("TTM builder script is missing")
        env = dict(os.environ)
        npm = self._npm()
        if npm:
            env["PATH"] = f"{Path(npm).parent}:{env.get('PATH', '')}"
        try:
            proc = subprocess.run(
                [str(tsx), str(script), "--interval", interval],
                cwd=str(self.root), env=env, capture_output=True,
                text=True, timeout=900)
        except (OSError, subprocess.SubprocessError) as exc:
            raise IndustriesError(f"TTM state build failed: {exc}") from exc
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise IndustriesError(
                "TTM state build failed: "
                + (" | ".join(tail) or f"exit {proc.returncode}"))

    # ---------------------------------------------------------- cammo states

    CAM_FIELDS = ("buy", "sell", "stickyBuy", "stickySell",
                  "stickyBuyBarsAgo", "stickySellBarsAgo",
                  "stickyBuySessionsAgo", "stickySellSessionsAgo",
                  "lastBuySessionsAgo", "lastSellSessionsAgo",
                  "buyBarsAgo", "sellBarsAgo", "lastBar", "lastSession",
                  "score", "scoreWhales", "scoreLargeDots", "scoreObvSpikes",
                  "scoreSmallDots", "scoreStartBar", "scoreLastBar",
                  "scoreLowerLastBar", "scoreBars")

    def _cam_artifact(self, interval: str) -> dict | None:
        from .market import intraday_cam_path

        path = intraday_cam_path(interval)
        try:
            mtime = (str(path), path.stat().st_mtime)
        except OSError:
            return None
        with self._lock:
            cached = self._cam_cache.get(interval)
            if cached and cached[0] == mtime:
                return cached[1]
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(raw, dict):
            return None
        with self._lock:
            self._cam_cache[interval] = (mtime, raw)
        return raw

    @staticmethod
    def _cam_fields(cam: dict) -> dict:
        return {field: cam.get(field) for field in IndustriesService.CAM_FIELDS}

    def cam_states(self, timeframe: str) -> dict:
        """Minimal Cammo state per symbol for daily, weekly or an intraday TF."""
        timeframe = str(timeframe or "daily").strip().lower()
        if timeframe in ("daily", "weekly"):
            raw = self.signals() or {}
            signal_map = raw.get("signals") or {}
            signals: dict[str, dict] = {}
            for symbol, state in signal_map.items():
                if not isinstance(state, dict):
                    continue
                if timeframe == "weekly":
                    weekly = state.get("weekly")
                    cam = weekly.get("cam") if isinstance(weekly, dict) else None
                else:
                    cam = state.get("cam")
                if isinstance(cam, dict):
                    signals[symbol] = self._cam_fields(cam)
            return {
                "timeframe": timeframe,
                "ready": bool(signals),
                "stale": False,
                "asOf": raw.get("asOf"),
                "generatedAt": raw.get("generatedAt"),
                "signals": signals,
                "coverage": len(signals),
                "version": None,
            }
        raw = self._cam_artifact(timeframe) or {}
        signals = raw.get("signals") or {}
        filtered = {
            symbol: self._cam_fields(cam)
            for symbol, cam in signals.items()
            if isinstance(cam, dict)
        }
        return {
            "timeframe": timeframe,
            "ready": bool(filtered),
            "stale": not self.cam_states_current(timeframe),
            "asOf": raw.get("asOf"),
            "scoreAsOf": raw.get("scoreAsOf"),
            "scoreLowerAsOf": raw.get("scoreLowerAsOf"),
            "generatedAt": raw.get("generatedAt"),
            "signals": filtered,
            "coverage": len(filtered),
            "version": raw.get("version"),
            "build": self.cam_build_status(),
        }

    def cam_ltf_states(self, interval: str) -> dict:
        """Cammo state plus current TTM SQZ state for one Cammo LTF tab.

        Sticky eligibility is evaluated on the tab's own intraday bars:
        a sticky BUY/SELL that is still current, its event session age is
        inside the tab lookback, no opposite event happened afterwards, SQZ is
        active on the same bar, and that bar is the latest completed bar.
        """
        interval = str(interval or "1h").strip().lower()
        lookback = CAM_LOOKBACK_SESSIONS.get(interval, 1)
        cam = self.cam_states(interval)
        ttm = self.ttm_sqz_states(interval) or {}
        cam_signals = cam.get("signals") or {}
        ttm_signals = ttm.get("signals") or {}
        cam_as_of = cam.get("asOf")
        ttm_as_of = ttm.get("asOf")
        latest_bar = max(
            [value for value in (cam_as_of, ttm_as_of) if value],
            default=None,
        )
        expected_bar = cam_expected_bar(interval)
        # Never trust a later artifact timestamp than the current completed
        # bar, but keep a sane fallback if the market clock is unavailable.
        current_bar = max(
            [value for value in (expected_bar, latest_bar) if value],
            default=None,
        )
        score_target = cam_score_target(interval)
        score_lower_target = cam_score_lower_target(interval)
        cam_stale = bool(cam.get("stale"))
        sqz_stale = not self.ttm_sqz_current(interval)
        # The two artifacts can finish a build on different bars. Rebuild the
        # older side instead of mixing an old Cammo state with a new SQZ state.
        if cam_as_of and ttm_as_of and cam_as_of != ttm_as_of:
            if str(cam_as_of) < str(ttm_as_of):
                cam_stale = True
            else:
                sqz_stale = True
        signals: dict[str, dict] = {}
        current_count = 0
        score_current = 0
        score_lower_current = 0
        for symbol, state in cam_signals.items():
            if not isinstance(state, dict):
                continue
            ttm_state = ttm_signals.get(symbol)
            if not isinstance(ttm_state, dict):
                continue
            cam_last_bar = state.get("lastBar")
            ttm_last_bar = ttm_state.get("lastBar")
            if not cam_last_bar or not ttm_last_bar \
                    or cam_last_bar != ttm_last_bar:
                continue
            bar_current = bool(current_bar and cam_last_bar == current_bar)
            if bar_current:
                current_count += 1
            if score_target and state.get("scoreLastBar") == score_target:
                score_current += 1
            if score_lower_target \
                    and state.get("scoreLowerLastBar") == score_lower_target:
                score_lower_current += 1
            sqz_active = ttm_state.get("active") is True

            def qualified(side):
                opposite = "sell" if side == "buy" else "buy"
                if not bar_current or not sqz_active:
                    return False
                if state.get(f"sticky{side.capitalize()}") is not True:
                    return False
                if state.get(f"sticky{opposite.capitalize()}") is True:
                    return False
                sticky_age = state.get(f"sticky{side.capitalize()}SessionsAgo")
                event_age = state.get(f"last{side.capitalize()}SessionsAgo")
                for age in (sticky_age, event_age):
                    if not isinstance(age, int) or age < 0 or age > lookback - 1:
                        return False
                event_bar = state.get(f"{side}BarsAgo")
                opposite_bar = state.get(f"{opposite}BarsAgo")
                if not isinstance(event_bar, int) or event_bar < 0:
                    return False
                # Bars-ago ordering catches a SELL later in the same session.
                if isinstance(opposite_bar, int) and event_bar >= opposite_bar:
                    return False
                return True

            signals[symbol] = {
                "buy": bool(state.get("buy")),
                "sell": bool(state.get("sell")),
                "stickyBuy": bool(state.get("stickyBuy")),
                "stickySell": bool(state.get("stickySell")),
                "stickyBuySessionsAgo": state.get("stickyBuySessionsAgo"),
                "stickySellSessionsAgo": state.get("stickySellSessionsAgo"),
                "lastBuySessionsAgo": state.get("lastBuySessionsAgo"),
                "lastSellSessionsAgo": state.get("lastSellSessionsAgo"),
                "buyBarsAgo": state.get("buyBarsAgo"),
                "sellBarsAgo": state.get("sellBarsAgo"),
                "lastBar": state.get("lastBar"),
                "lastSession": state.get("lastSession"),
                "barCurrent": bar_current,
                "sqzActive": sqz_active,
                "stickyBuyQualified": qualified("buy"),
                "stickySellQualified": qualified("sell"),
                "score": state.get("score"),
                "scoreWhales": state.get("scoreWhales"),
                "scoreLargeDots": state.get("scoreLargeDots"),
                "scoreObvSpikes": state.get("scoreObvSpikes"),
                "scoreSmallDots": state.get("scoreSmallDots"),
                "scoreStartBar": state.get("scoreStartBar"),
                "scoreLastBar": state.get("scoreLastBar"),
                "scoreLowerLastBar": state.get("scoreLowerLastBar"),
                "scoreBars": state.get("scoreBars") or {},
            }
        total = len(signals)
        fresh_coverage = (current_count / total) if total else 0.0
        score_coverage = (score_current / total) if total else 0.0
        if not score_lower_target:
            lower_coverage = 1.0
        elif total:
            lower_coverage = score_lower_current / total
        else:
            lower_coverage = 0.0
        score_stale = bool(
            total and (
                (score_target and score_coverage < 0.95)
                or (score_lower_target and lower_coverage < 0.95)
            )
        )
        needs_warm = bool(
            total and current_bar
            and (str(current_bar) > str(latest_bar or "")
                 or fresh_coverage < 0.95)
        )
        return {
            "interval": interval,
            "lookbackSessions": lookback,
            "ready": total > 0,
            "stale": cam_stale or sqz_stale,
            "camStale": cam_stale,
            "sqzStale": sqz_stale,
            "asOf": latest_bar,
            "expectedAsOf": expected_bar,
            "currentAsOf": current_bar,
            "currentCoverage": current_count,
            "freshCoverage": round(fresh_coverage, 4),
            "scoreTarget": score_target,
            "scoreLowerTarget": score_lower_target,
            "scoreCoverage": score_current,
            "scoreLowerCoverage": score_lower_current,
            "scoreStale": score_stale,
            "needsWarm": needs_warm,
            "generatedAt": cam.get("generatedAt"),
            "signals": signals,
            "coverage": total,
            "build": {
                "cam": self.cam_build_status(),
                "sqz": self.ttm_sqz_build_status(),
            },
        }

    @staticmethod
    def _bar_epoch(value) -> float | None:
        text = str(value or "").strip()
        if text.endswith("Z"):
            text = f"{text[:-1]}+00:00"
        try:
            return datetime.fromisoformat(text).timestamp()
        except ValueError:
            return None

    @staticmethod
    def _robo_line(bars, buy_index, squeeze_start, end_index,
                   display_index, times, highs):
        """Resistance ray from the pre-squeeze Sticky BUY high to the
        highest high made by the squeeze bars."""
        def highest(start, stop):
            best = -math.inf
            found = None
            for index in range(start, stop + 1):
                high = highs[index]
                if high is None:
                    continue
                if high > best:
                    best = high
                    found = index
            return found

        # The first anchor is the Sticky BUY resistance before SQZ starts.
        base_end = max(buy_index, squeeze_start - 1)
        first_anchor = highest(buy_index, base_end)
        second_anchor = highest(squeeze_start, end_index)
        if first_anchor is None or second_anchor is None \
                or first_anchor == second_anchor:
            return None
        if times[first_anchor] is None or times[second_anchor] is None \
                or times[display_index] is None:
            return None
        first = first_anchor \
            if times[first_anchor] <= times[second_anchor] else second_anchor
        last = second_anchor if first == first_anchor else first_anchor
        span = times[last] - times[first]
        if span == 0 or highs[first] is None or highs[last] is None:
            return None
        slope = (highs[last] - highs[first]) / span
        end_price = highs[first] + slope * (
            times[display_index] - times[first])
        return {
            "start": {"time": times[first], "price": highs[first]},
            "end": {"time": times[display_index], "price": end_price},
            "anchors": [
                {"time": times[first], "price": highs[first]},
                {"time": times[last], "price": highs[last]},
            ],
            "slope": slope,
        }

    @staticmethod
    def _line_value(line: dict, moment: float) -> float | None:
        start = line.get("start") or {}
        end = line.get("end") or {}
        start_time = start.get("time")
        start_price = start.get("price")
        end_time = end.get("time")
        end_price = end.get("price")
        if not all(isinstance(value, (int, float)) for value in (
                start_time, start_price, end_time, end_price)):
            return None
        if end_time == start_time:
            return start_price
        slope = (end_price - start_price) / (end_time - start_time)
        return start_price + slope * (moment - start_time)

    def robotrader_setups(self, interval: str) -> dict:
        with self._robo_lock:
            return self._robotrader_observe(interval)

    def _robotrader_observe(self, interval: str) -> dict:
        """Observe top-three setups forward; manage armed/open names off-rank too.

        Reads completed cached bars only. Historical bars initialize indicators
        and phase lows, never retroactive entries or training examples.
        """
        from . import formula as formula_mod

        interval = str(interval or "1h").strip().lower()
        if interval not in ("1h", "30m"):
            raise ValueError("RoboTrader interval must be 1h or 30m")
        if self.intraday_source() != "massive":
            raise IndustriesError("RoboTrader requires the Massive intraday feed")
        now = datetime.now(timezone.utc)
        expected = cam_expected_bar(interval, now)
        expected_epoch = self._bar_epoch(expected)
        lookback = CAM_LOOKBACK_SESSIONS.get(interval, 1)
        states = self.cam_ltf_states(interval)
        signals = states.get("signals") or {}
        candidates = []
        for symbol, state in signals.items():
            if not isinstance(state, dict):
                continue
            if state.get("barCurrent") is not True \
                    or state.get("stickyBuy") is not True \
                    or state.get("stickySell") is True:
                continue
            age = state.get("lastBuySessionsAgo")
            if not isinstance(age, int) or age < 0 or age > lookback - 1:
                continue
            candidates.append((symbol, state))
        candidates.sort(key=lambda item: (
            -(item[1].get("score") or 0),
            -(item[1].get("scoreWhales") or 0),
            -(item[1].get("scoreLargeDots") or 0),
            -(item[1].get("scoreObvSpikes") or 0),
            item[0],
        ))
        selected = dict(candidates[:3])
        for symbol in self.robo_journal.tracked_symbols(interval):
            selected.setdefault(symbol, signals.get(symbol) or {})
        setups = []
        bars_by_symbol = {}
        for symbol, state in selected.items():
            payload = self.symbol_bars(
                symbol, limit=10_000, cached_only=True,
                interval=interval, sessions=60,
                max_age=365 * 24 * 3600) or {}
            bars = [bar for bar in payload.get("bars") or []
                    if len(bar) >= 1 and self._bar_epoch(bar[0]) is not None
                    and expected_epoch is not None
                    and self._bar_epoch(bar[0]) <= expected_epoch]
            bars_by_symbol[symbol] = bars
            if len(bars) < 5 or any(len(bar) < 5 for bar in bars):
                continue
            series = formula_mod._cammotrader_series(bars)
            levels = formula_mod.ttm_squeeze_levels(bars)
            closes = formula_mod._bar_column(bars, "c", 4)
            highs = formula_mod._bar_column(bars, "h", 2)
            lows = formula_mod._bar_column(bars, "l", 3)
            times = [self._bar_epoch(bar[0]) for bar in bars]
            last = len(bars) - 1
            if not series.get("stickyBuy") or not series["stickyBuy"][last]:
                continue
            buy = series.get("buy") or []
            buy_index = last
            while buy_index > 0 and series["stickyBuy"][buy_index - 1]:
                buy_index -= 1
            # A truncated phase cannot supply the actual lowest phase low.
            if not buy[buy_index]:
                continue
            squeeze_start = None
            if levels and levels[buy_index] and levels[buy_index] > 0:
                squeeze_start = buy_index
            else:
                for index in range(buy_index + 1, last + 1):
                    if levels[index] and (levels[index - 1] or 0) <= 0:
                        squeeze_start = index
                        break
            line = None
            entry = None
            entry_index = None
            used_line = None
            if squeeze_start is not None:
                for index in range(squeeze_start, last + 1):
                    if line is not None:
                        value = self._line_value(line, times[index])
                        if value is not None and closes[index] is not None \
                                and closes[index] > value + 1e-9:
                            entry = {
                                "time": times[index],
                                "price": closes[index],
                                "bar": bars[index][0],
                            }
                            entry_index = index
                            used_line = line
                            break
                    if levels[index] and levels[index] > 0:
                        line = self._robo_line(
                            bars, buy_index, squeeze_start, index,
                            last, times, highs)
            status = "entered" if entry else (
                "pending" if squeeze_start is not None else "waiting_sqz")
            feature_end = entry_index if entry_index is not None else last
            phase_lows = lows[buy_index:feature_end + 1]
            phase_low = min(phase_lows) if phase_lows \
                and all(value is not None and math.isfinite(value)
                        for value in phase_lows) else None
            risk = closes[feature_end] - phase_low \
                if phase_low is not None and closes[feature_end] is not None else None
            chosen_line = used_line if entry else line
            features = {
                "stickyBuyBars": feature_end - buy_index + 1,
                "squeezeBars": sum(bool(level and level > 0) for level in
                                   levels[squeeze_start:feature_end + 1])
                if squeeze_start is not None else 0,
                "squeezeIntensity": max(
                    (level or 0 for level in levels[buy_index:feature_end + 1]),
                    default=0),
                **{key: state.get(key) for key in (
                    "score", "scoreWhales", "scoreLargeDots", "scoreObvSpikes")},
            }
            if chosen_line and risk is not None and risk > 0:
                features["slopeRPerBar"] = chosen_line["slope"] \
                    * CAM_INTERVAL_MINUTES[interval] * 60 / risk
                anchors = chosen_line["anchors"]
                features["anchorSpacingBars"] = sum(
                    anchors[0]["time"] < moment <= anchors[1]["time"]
                    for moment in times)
                line_price = self._line_value(chosen_line, times[feature_end])
                features["breakoutClearanceR"] = (
                    closes[feature_end] - line_price) / risk
            volumes = [bar[6] for bar in bars[max(0, feature_end - 20):feature_end]
                       if len(bar) > 6 and isinstance(bar[6], (int, float))]
            if len(volumes) == 20 and sum(volumes) > 0 \
                    and len(bars[feature_end]) > 6:
                features["volumeRatio20"] = bars[feature_end][6] / (sum(volumes) / 20)
            setups.append({
                "symbol": symbol,
                "timeframe": interval,
                "status": status,
                "score": state.get("score"),
                "scoreWhales": state.get("scoreWhales"),
                "scoreLargeDots": state.get("scoreLargeDots"),
                "scoreObvSpikes": state.get("scoreObvSpikes"),
                "scoreSmallDots": state.get("scoreSmallDots"),
                "lastBar": state.get("lastBar"),
                "buyBar": series.get("buy") and bars[buy_index][0],
                "squeezeStart": (
                    bars[squeeze_start][0]
                    if squeeze_start is not None else None),
                "line": chosen_line,
                "entry": entry,
                "phaseLow": phase_low,
                "features": features,
                "current": bool(state.get("barCurrent")
                                and self._bar_epoch(state.get("lastBar")) == times[last]
                                and times[last] == expected_epoch),
                "barClosedAt": _cam_window_end(interval, now),
            })
        fresh = bool(states.get("ready") and not any(states.get(key) for key in (
            "stale", "camStale", "sqzStale", "scoreStale", "needsWarm")))
        journal = self.robo_journal.observe(
            interval, setups, bars_by_symbol, fresh=fresh, now=now.isoformat())
        return {
            **journal,
            "interval": interval,
            "ready": bool(states.get("ready")),
            "asOf": states.get("asOf"),
            "scoreStale": states.get("scoreStale"),
            "needsWarm": states.get("needsWarm"),
            "coverage": states.get("coverage"),
            "fresh": fresh,
            "collectionMode": "Cached feed; keep Cammo bars/states current. "
            "Stale data cannot open trades. Existing paper exits remain monitored.",
        }

    def cam_states_current(self, interval: str) -> bool:
        """True when the Cammo artifact is newer than every cached bar file."""
        from .market import intraday_cache_path, intraday_cam_path

        path = intraday_cam_path(interval)
        try:
            built_at = path.stat().st_mtime
        except OSError:
            return False
        raw = self._cam_artifact(interval)
        if not raw or raw.get("version") != CAM_STATE_VERSION:
            return False
        sample = intraday_cache_path(self.intraday_source(), "*", interval)
        try:
            for file in sample.parent.glob(sample.name):
                if file.stat().st_mtime > built_at:
                    return False
        except OSError:
            return False
        return True

    def cam_build_status(self) -> dict:
        with self._cam_lock:
            return dict(self._cam_build)

    def start_cam_build(self, interval: str) -> dict:
        with self._cam_lock:
            if self._cam_build.get("running"):
                return dict(self._cam_build)
            self._cam_build = {
                "running": True,
                "interval": interval,
                "startedAt": _now_iso(),
                "finishedAt": None,
                "error": None,
            }
        threading.Thread(target=self._run_cam_build,
                         args=(interval,), daemon=True).start()
        return self.cam_build_status()

    def _run_cam_build(self, interval: str) -> None:
        error = None
        try:
            self._build_cam_signals(interval)
        except Exception as exc:  # noqa: BLE001 - surface to status
            error = str(exc)
        with self._cam_lock:
            self._cam_build.update({
                "running": False,
                "finishedAt": _now_iso(),
                "error": error,
            })
        with self._lock:
            self._cam_cache.pop(interval, None)

    def _build_cam_signals(self, interval: str) -> None:
        """Compute latest Cammo states from the cached intraday bars."""
        tsx = self.root / "node_modules" / ".bin" / "tsx"
        script = self.root / "scripts" / "build-cam-signals.ts"
        if not tsx.exists():
            raise IndustriesError(
                "Cammo builder is missing; run: cd industries && npm install")
        if not script.exists():
            raise IndustriesError("Cammo builder script is missing")
        env = dict(os.environ)
        npm = self._npm()
        if npm:
            env["PATH"] = f"{Path(npm).parent}:{env.get('PATH', '')}"
        try:
            proc = subprocess.run(
                [str(tsx), str(script), "--interval", interval],
                cwd=str(self.root), env=env, capture_output=True,
                text=True, timeout=900)
        except (OSError, subprocess.SubprocessError) as exc:
            raise IndustriesError(f"Cammo state build failed: {exc}") from exc
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise IndustriesError(
                "Cammo state build failed: "
                + (" | ".join(tail) or f"exit {proc.returncode}"))

    # ------------------------------------------------------------- refresh

    def _fetch_report(self) -> dict | None:
        try:
            raw = json.loads(
                (self.snapshot_dir / "fetch-report.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(raw, dict):
            return None
        keys = ("fetchedAt", "requested", "succeeded", "skipped",
                "failed", "expectedDate", "stale", "inactive", "lastDate",
                "durationMs")
        return {key: raw.get(key) for key in keys if key in raw}

    def status(self) -> dict:
        with self._lock:
            state = dict(self._refresh_state)
            state["log_tail"] = list(self._log_tail[-20:])
            report = self._fetch_report()
            if report is not None:
                state["fetch"] = report
            return state

    def _npm(self) -> str | None:
        npm = shutil.which("npm")
        if npm:
            return npm
        # nvm installs are not always on PATH for background processes
        for cand in sorted((Path.home() / ".nvm" / "versions" / "node").glob(
                "*/bin/npm"), reverse=True):
            if cand.exists():
                return str(cand)
        return None

    def start_refresh(self, force: bool = True) -> dict:
        with self._lock:
            if self._refresh_state["running"]:
                return self.status()
            if self.market_data and self.market_data.error():
                raise IndustriesError(self.market_data.error())
            npm = self._npm()
            if not npm:
                raise IndustriesError("npm not found; install Node.js to refresh industry data")
            if not (self.root / "package.json").exists():
                raise IndustriesError(f"Industry project not found at {self.root}")
            if not (self.root / "node_modules").exists():
                raise IndustriesError("Industry dependencies missing; run: cd industries && npm install")
            self._refresh_state.update({
                "running": True,
                "startedAt": _now_iso(),
                "finishedAt": None,
                "done": 0,
                "total": 0,
                "error": None,
                "result": None,
            })
            self._log_tail = []
        threading.Thread(target=self._run_refresh, args=(npm, force), daemon=True).start()
        return self.status()

    def _run_refresh(self, npm: str, force: bool = True) -> None:
        env = dict(os.environ)
        if self.market_data:
            env["MARKET_DATA_SOURCE"] = self.market_data.source
            env["MARKET_DATA_CONFIG"] = str(self.market_data.path)
        env["PATH"] = f"{Path(npm).parent}:{env.get('PATH', '')}"
        proc: subprocess.Popen | None = None
        try:
            proc = subprocess.Popen(
                _refresh_command(npm, force),
                cwd=str(self.root), env=env, text=True,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                bufsize=1,
            )
            for raw in proc.stdout or []:
                for piece in raw.replace("\r", "\n").splitlines():
                    text = piece.strip()
                    if not text:
                        continue
                    with self._lock:
                        self._log_tail.append(text)
                        self._log_tail = self._log_tail[-40:]
                        marker = "fetching "
                        if marker in text:
                            tail = text.split(marker, 1)[1]
                            done, _, total = tail.partition("/")
                            try:
                                self._refresh_state["done"] = int(done)
                                self._refresh_state["total"] = int(total)
                            except ValueError:
                                pass
            code = proc.wait()
            with self._lock:
                failed = code != 0
                # Clear every cached artifact before exposing running=false so
                # a client that reacts to the completed status cannot read a
                # pre-refresh snapshot or bar cache.
                if not failed:
                    self.invalidate()
                self._refresh_state.update({
                    "running": False,
                    "finishedAt": _now_iso(),
                    "error": (self._log_tail[-1] if failed and self._log_tail
                              else None),
                    "result": None if failed else "refresh complete",
                })
        except Exception as exc:  # noqa: BLE001 - surface to status
            with self._lock:
                self._refresh_state.update({
                    "running": False,
                    "finishedAt": _now_iso(),
                    "error": f"refresh failed: {exc}",
                })
            if proc is not None and proc.poll() is None:
                proc.kill()
