"""Stock screener over the cached industry snapshot.

The industry pipeline publishes every constituent (price, market cap, RS,
RSI_ROC), active Weis-wave signals, and per-symbol MACD/DSS/RT/ZVR alert
states. A formula condition can additionally be evaluated against each
symbol's daily bars. This module flattens those constituents into one universe,
applies the saved filter object and returns the rows. Data is cached on disk by
the refresh pipeline; the snapshot date is reported so the UI can show how
fresh it is.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from datetime import datetime

from . import formula as formula_mod

# Intraday screening: Massive-only, regular US hours. The multipliers mirror
# viewer/market.py; the per-session counts size the warm window.
INTRADAY_INTERVALS = ("5m", "15m", "30m", "1h", "2h", "195m")
INTRADAY_BARS_PER_SESSION = {"5m": 78, "15m": 26, "30m": 13, "1h": 7,
                             "2h": 4, "195m": 2}
INTRADAY_DEFAULT_BARS = 250
# Long bars need more sessions to cover the same 250-bar budget.
INTRADAY_MAX_SESSIONS = 60
INTRADAY_MAX_SESSIONS_BY_INTERVAL = {
    "5m": 60, "15m": 60, "30m": 60, "1h": 60, "2h": 85, "195m": 130,
}
INTRADAY_COVERAGE_MIN = 0.95

NUMERIC_KEYS = (
    "minPrice", "maxPrice",
    "minMarketCap", "maxMarketCap",
    "minChg1d", "maxChg1d",
    "minChg1w", "maxChg1w",
    "minChg1m", "maxChg1m",
    "minChg3m", "maxChg3m",
    "minChg6m", "maxChg6m",
    "minChg1y", "maxChg1y",
    "minRsRating", "maxRsRating",
    "minRsiRoc", "maxRsiRoc",
)
ALERT_PATHS = {
    "macd.bull": ("macd", "bull"),
    "macd.bear": ("macd", "bear"),
    "macd.accel": ("macd", "accelerating"),
    "macd.decel": ("macd", "decelerating"),
    "macd.bullDiv": ("macd", "bullDiv"),
    "macd.bearDiv": ("macd", "bearDiv"),
    "dss.bull": ("dss", "bull"),
    "dss.bear": ("dss", "bear"),
    "dss.overbought": ("dss", "overbought"),
    "dss.oversold": ("dss", "oversold"),
    "rt.buy": ("rt", "buy"),
    "rt.sell": ("rt", "sell"),
    "rt.pullback": ("rt", "pullback"),
    "rt.extreme": ("rt", "extreme"),
    "zvr.dryOut": ("zvr", "dryOut"),
    "zvr.light": ("zvr", "light"),
    "zvr.high": ("zvr", "high"),
    "zvr.extreme": ("zvr", "extreme"),
    "zvr.highDry": ("zvr", "highDry"),
    "zvr.highLight": ("zvr", "highLight"),
    "zvr.highVolumeWindow": ("zvr", "highVolumeWindow"),
    "zvr.dryOutInARow": ("zvr", "dryOutInARow"),
    "guppy2.vcpUp": ("guppy2", "vcpUp"),
    "guppy2.vcpDown": ("guppy2", "vcpDown"),
    "guppy2.consolidation": ("guppy2", "consolidation"),
    "guppy2.flag": ("guppy2", "flag"),
    "guppy2.bullMomentum": ("guppy2", "bullMomentum"),
    "guppy2.pullback": ("guppy2", "pullback"),
    "guppy2.allUp": ("guppy2", "allUp"),
    "guppy.uptrend": ("guppy", "uptrend"),
    "efvr.priceRange": ("efvr", "priceRange"),
    "efvr.narrowRange": ("efvr", "narrowRange"),
    "efvr.scoreCross": ("efvr", "scoreCross"),
    "efvr.hold": ("efvr", "hold"),
    "efvr.accumulation": ("efvr", "accumulation"),
    "efvr.greatest": ("efvr", "greatest"),
    "efvr.greenDot": ("efvr", "greenDot"),
    "efvr.redDot": ("efvr", "redDot"),
    "efvr.pocketPivot": ("efvr", "pocketPivot"),
    "efvr.cvLow": ("efvr", "cvLow"),
    "efvr.scoreSma": ("efvr", "scoreSma"),
    "avwap.inside": ("avwap", "insideBand"),
    "avwap.above": ("avwap", "aboveBand"),
    "avwap.below": ("avwap", "belowBand"),
    "avwap.gapAtr2": ("avwap", "gapAtrAlert"),
    "atr.crawl": ("atr", "crawl"),
    "atr.almostCrawl": ("atr", "almostCrawl"),
    "atr.pullback": ("atr", "pullback"),
    "atr.any": ("atr", "any"),
    "kst.crossAboveSignal": ("kst", "crossAboveSignal"),
    "kst.crossBelowSignal": ("kst", "crossBelowSignal"),
    "kst.crossAboveZero": ("kst", "crossAboveZero"),
    "kst.crossBelowZero": ("kst", "crossBelowZero"),
    "kst.histPosAccelerating": ("kst", "positiveAccelerating"),
    "kst.histPosDecelerating": ("kst", "positiveDecelerating"),
    "kst.histNegAccelerating": ("kst", "negativeAccelerating"),
    "kst.histNegDecelerating": ("kst", "negativeDecelerating"),
    "kst.pivotHigh": ("kst", "pivotHigh"),
    "kst.pivotLow": ("kst", "pivotLow"),
    "kst.any": ("kst", "any"),
    "lmacd.histogramFlippedBullish": ("lmacd", "histogramFlippedBullish"),
    "lmacd.histogramFlippedBearish": ("lmacd", "histogramFlippedBearish"),
    "lmacd.signalHighPivot": ("lmacd", "signalHighPivot"),
    "lmacd.signalLowPivot": ("lmacd", "signalLowPivot"),
    "lmacd.macdHighPivot": ("lmacd", "macdHighPivot"),
    "lmacd.macdLowPivot": ("lmacd", "macdLowPivot"),
    "lmacd.seqHigherLows": ("lmacd", "seqHigherLows"),
    "lmacd.bearDivergence": ("lmacd", "bearDivergence"),
    "lmacd.bullDivergence": ("lmacd", "bullDivergence"),
    "lmacd.antiActive": ("lmacd", "antiActive"),
    "lmacd.firstCrossRecent": ("lmacd", "firstCrossRecent"),
    "lmacd.any": ("lmacd", "any"),
    "cam.buy": ("cam", "buy"),
    "cam.sell": ("cam", "sell"),
    "cam.stickyBuy": ("cam", "stickyBuy"),
    "cam.stickySell": ("cam", "stickySell"),
    "ravi.hmaLowHigh": ("raviAlert", "active"),
    "ttm.high": ("ttm", "high"),
    "ttm.mid": ("ttm", "mid"),
    "ttm.low": ("ttm", "low"),
    "ttm.started": ("ttm", "started"),
    "ttm.fired": ("ttm", "fired"),
    "ttm.active": ("ttm", "active"),
    "ttm.sqzActive": ("ttm", "sqzActive"),
    "ttm.aClass": ("ttm", "aClass"),
    "ttm.bullishMomentumThenSqueeze": ("ttm", "bullishMomentumThenSqueeze"),
    "ttm.bearishMomentumThenSqueeze": ("ttm", "bearishMomentumThenSqueeze"),
    "ttm.bullishMomentumSqueezeFired": ("ttm", "bullishMomentumSqueezeFired"),
    "ttm.bearishMomentumSqueezeFired": ("ttm", "bearishMomentumSqueezeFired"),
    "ttm.bullishDivergence": ("ttm", "bullishDivergence"),
    "ttm.bearishDivergence": ("ttm", "bearishDivergence"),
}
# Linda MACD states surfaced as alerts. `setupActive` is computed and stored
# but deliberately hidden, so it must not contribute to `lmacd.any`.
LMACD_ALERT_FIELDS = (
    "histogramFlippedBullish", "histogramFlippedBearish",
    "signalHighPivot", "signalLowPivot", "macdHighPivot", "macdLowPivot",
    "seqHigherLows", "bearDivergence", "bullDivergence", "antiActive",
    "firstCrossRecent",
)
CROSS_ALERT_FIELDS = {    "macd.bull": ("macd", "bullBarsAgo"),
    "macd.bear": ("macd", "bearBarsAgo"),
    "macd.bullDiv": ("macd", "bullDivBarsAgo"),
    "macd.bearDiv": ("macd", "bearDivBarsAgo"),
    "dss.bull": ("dss", "bullBarsAgo"),
    "dss.bear": ("dss", "bearBarsAgo"),
    "rt.buy": ("rt", "buyBarsAgo"),
    "rt.sell": ("rt", "sellBarsAgo"),
    "guppy2.vcpUp": ("guppy2", "vcpUpBarsAgo"),
    "guppy2.vcpDown": ("guppy2", "vcpDownBarsAgo"),
    "guppy2.flag": ("guppy2", "flagBarsAgo"),
    "guppy2.bullMomentum": ("guppy2", "bullMomentumBarsAgo"),
    "guppy2.pullback": ("guppy2", "pullbackBarsAgo"),
    "ttm.started": ("ttm", "startedBarsAgo"),
    "ttm.fired": ("ttm", "firedBarsAgo"),
    "cam.buy": ("cam", "buyBarsAgo"),
    "cam.sell": ("cam", "sellBarsAgo"),
}
# Divergence alerts stay active one bar past the confirmation bar.
ALERT_HOLD_BARS = {
    "macd.bullDiv": 1,
    "macd.bearDiv": 1,
}
DEFAULT_LIMIT = 500
MAX_LIMIT = 5000
DEFAULT_LOOKBACK = 1
MAX_ALERT_LOOKBACK = 60
ADR_PERIOD = 20
EP9_WINDOWS = {"1M": 21, "3M": 63, "6M": 126, "1Y": 252}
EP9_DEFAULTS = {
    "ep9Volume": 9_000_000, "ep9Move": 4.0, "ep9MinPrice": 3.0,
    "ep9Window": "", "ep9Mode": "all", "ep9MinCount": None,
    "ep9Partial": False,
}


def _bar_column(bars: list, key: str, index: int) -> list:
    out = []
    for bar in bars:
        value = bar.get(key) if isinstance(bar, dict) else (
            bar[index] if isinstance(bar, (list, tuple)) and len(bar) > index else None)
        out.append(float(value) if isinstance(value, (int, float)) else None)
    return out


def ep9_metrics(bars: list, volume: float = 9_000_000,
                move: float = 4.0, min_price: float = 3.0) -> dict:
    closes = _bar_column(bars, "c", 4)
    volumes = _bar_column(bars, "v", 6)
    out = {"bull1M": 0, "bear1M": 0, "bull3M": 0, "bear3M": 0,
           "bull6M": 0, "bear6M": 0, "bull1Y": 0, "bear1Y": 0}
    for window, length in EP9_WINDOWS.items():
        start = max(1, len(bars) - length)
        bull = bear = 0
        for i in range(start, len(bars)):
            close, previous = closes[i], closes[i - 1]
            vol = volumes[i]
            if None in (close, previous, vol) or previous <= 0 or close < min_price:
                continue
            if vol < volume:
                continue
            change = (close / previous - 1) * 100
            if change >= move:
                bull += 1
            elif change <= -move:
                bear += 1
        out[f"bull{window}"] = bull
        out[f"bear{window}"] = bear
    for window in EP9_WINDOWS:
        out[f"total{window}"] = out[f"bull{window}"] + out[f"bear{window}"]
    out["score"] = sum(out[f"total{window}"] for window in EP9_WINDOWS)
    return out


def sugar_baby_ranking(metrics: dict, rows: list[dict],
                       limit: int = 300) -> list[str]:
    """Top Sugar Baby tickers by score, 1M count, RS rating, then symbol."""
    rs: dict[str, float] = {}
    for row in rows or []:
        symbol = str(row.get("symbol") or "").strip().upper()
        if not symbol:
            continue
        value = row.get("rsRating")
        rs[symbol] = value if isinstance(value, (int, float)) else -1
    ranked = sorted(
        metrics.items(),
        key=lambda item: (
            -(item[1].get("score") or 0),
            -(item[1].get("total1M") or 0),
            -(rs.get(item[0], -1)),
            item[0],
        ),
    )
    return [symbol for symbol, _ in ranked[:limit]]


DEFAULT_GLOBAL_FORMULA = "C >= 1.0 AND MINV3.1 >= 100000 AND ADR(20) >= 3.0"


def normalize_global_formula(value) -> str:
    if not isinstance(value, str):
        raise ValueError("global formula must be a string")
    text = value.strip()
    if text:
        try:
            kind = formula_mod.validate(text)
        except formula_mod.FormulaError as exc:
            raise ValueError(
                f"global formula: {exc.message} (character {exc.position + 1})") from None
        if kind != "bool":
            raise ValueError("global formula must be a true/false condition, not a score")
    return text


def _clean_list(value, allowed: set[str] | None = None) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("expected a list")
    out: list[str] = []
    for raw in value:
        item = str(raw or "").strip()
        if not item:
            continue
        if allowed is not None and item not in allowed:
            raise ValueError(f"unknown value: {item}")
        if item not in out:
            out.append(item)
    return out


def _number(filters: dict, key: str) -> float | None:
    value = filters.get(key)
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{key} must be a number") from None


def normalize_filters(payload, allowed_alerts: set[str] | None = None,
                      *, intraday_available: bool = False) -> dict:
    filters = payload.get("filters") if isinstance(payload, dict) and "filters" in payload else payload
    if filters is None:
        filters = {}
    if not isinstance(filters, dict):
        raise ValueError("filters must be an object")
    out: dict = {key: _number(filters, key) for key in NUMERIC_KEYS}
    for low, high, label in (
        ("minPrice", "maxPrice", "price"),
        ("minMarketCap", "maxMarketCap", "market cap"),
        ("minChg1d", "maxChg1d", "1D change"),
        ("minChg1w", "maxChg1w", "1W change"),
        ("minChg1m", "maxChg1m", "1M change"),
        ("minChg3m", "maxChg3m", "3M change"),
        ("minChg6m", "maxChg6m", "6M change"),
        ("minChg1y", "maxChg1y", "1Y change"),
        ("minRsRating", "maxRsRating", "RS rating"),
        ("minRsiRoc", "maxRsiRoc", "RSI_ROC"),
    ):
        lo, hi = out[low], out[high]
        if lo is not None and hi is not None and lo > hi:
            raise ValueError(
                f"minimum {label} ({lo:g}) cannot exceed the maximum ({hi:g})")
    out["sectors"] = _clean_list(filters.get("sectors"))
    out["sections"] = _clean_list(filters.get("sections"))
    out["themes"] = _clean_list(filters.get("themes"))
    out["watchlists"] = _clean_list(filters.get("watchlists"))[:20]
    out["alerts"] = _clean_list(filters.get("alerts"), set(ALERT_PATHS))
    if allowed_alerts is not None:
        blocked = [key for key in out["alerts"] if key not in allowed_alerts]
        if blocked:
            raise ValueError(
                f"indicator alert not available to this account: {blocked[0]}")
    formula_text = filters.get("formula")
    if formula_text is None:
        formula_text = ""
    if not isinstance(formula_text, str):
        raise ValueError("formula must be a string")
    formula_text = formula_text.strip()
    formula_kind = "bool"
    if formula_text:
        try:
            formula_kind = formula_mod.validate(formula_text)
        except formula_mod.FormulaError as exc:
            raise ValueError(
                f"formula: {exc.message} (character {exc.position + 1})") from None
    out["formula"] = formula_text
    out["formula_kind"] = formula_kind
    formula_min = filters.get("formulaMin")
    if formula_min in (None, ""):
        formula_min = 0.5 if formula_kind == "number" else 0.0
    try:
        formula_min = float(formula_min)
    except (TypeError, ValueError):
        raise ValueError("formulaMin must be a number") from None
    if formula_min < 0:
        raise ValueError("formulaMin must be >= 0")
    out["formulaMin"] = formula_min
    mode = str(filters.get("alertMode") or "all").strip().lower()
    if mode not in ("all", "any"):
        raise ValueError("alertMode must be all or any")
    out["alertMode"] = mode
    timeframe = str(filters.get("timeframe") or "daily").strip().lower()
    if timeframe in INTRADAY_INTERVALS:
        if not intraday_available:
            raise ValueError(
                "intraday timeframes require the Massive market-data source")
        if formula_text and formula_mod.requires_weekly(
                formula_mod.compile_formula(formula_text)):
            raise ValueError(
                "intraday runs cannot use weekly (W...) formula variables")
    elif timeframe not in ("daily", "weekly"):
        raise ValueError(
            "timeframe must be daily, weekly, 5m, 15m, 30m, 1h, 2h or 195m")
    out["timeframe"] = timeframe
    lookback = filters.get("lookback")
    if lookback in (None, ""):
        lookback = DEFAULT_LOOKBACK
    try:
        lookback = int(lookback)
    except (TypeError, ValueError):
        raise ValueError("lookback must be an integer") from None
    if not 1 <= lookback <= MAX_ALERT_LOOKBACK:
        raise ValueError(
            f"lookback must be between 1 and {MAX_ALERT_LOOKBACK}")
    out["lookback"] = lookback
    window = str(filters.get("ep9Window") or "").strip().upper()
    if window not in ("", *EP9_WINDOWS):
        raise ValueError("ep9Window must be 1M, 3M, 6M, 1Y or empty")
    out["ep9Window"] = window
    mode = str(filters.get("ep9Mode") or "all").strip().lower()
    if mode not in ("all", "bull", "bear"):
        raise ValueError("ep9Mode must be all, bull or bear")
    out["ep9Mode"] = mode
    for key, default in (("ep9Volume", EP9_DEFAULTS["ep9Volume"]),
                         ("ep9Move", EP9_DEFAULTS["ep9Move"]),
                         ("ep9MinPrice", EP9_DEFAULTS["ep9MinPrice"])):
        value = _number(filters, key)
        if value is None:
            value = default
        if value < 0:
            raise ValueError(f"{key} must be >= 0")
        out[key] = value
    min_count = _number(filters, "ep9MinCount")
    if min_count is not None and min_count < 0:
        raise ValueError("ep9MinCount must be >= 0")
    out["ep9MinCount"] = min_count
    out["ep9Partial"] = bool(filters.get("ep9Partial")) is True
    limit = filters.get("limit")
    if limit in (None, ""):
        limit = DEFAULT_LIMIT
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        raise ValueError("limit must be an integer") from None
    out["limit"] = max(1, min(MAX_LIMIT, limit))
    return out


def _value(value):
    return value if isinstance(value, (int, float)) else None


def _in_range(value, low, high) -> bool:
    number = _value(value)
    if number is None:
        return low is None and high is None
    if low is not None and number < low:
        return False
    if high is not None and number > high:
        return False
    return True


def _alerts_for(state: dict | None, lookback: int = DEFAULT_LOOKBACK) -> list[str]:
    if not state:
        return []
    ttm = state.get("ttm")
    if isinstance(ttm, dict):
        squeeze = ttm.get("squeeze")
        numeric = isinstance(squeeze, (int, float))
        state = {**state, "ttm": {**ttm,
                                  "high": squeeze == 3,
                                  "mid": squeeze == 2,
                                  "low": squeeze == 1,
                                  "sqzActive": numeric and squeeze > 0}}
    active: list[str] = []
    lmacd = state.get("lmacd")
    if isinstance(lmacd, dict):
        state = {**state, "lmacd": {
            **lmacd,
            "any": any(bool(lmacd.get(field)) for field in LMACD_ALERT_FIELDS),
        }}
    for key, (group, field) in ALERT_PATHS.items():
        section = state.get(group)
        if not isinstance(section, dict):
            continue
        cross = CROSS_ALERT_FIELDS.get(key)
        if cross:
            bars_ago = section.get(cross[1])
            if isinstance(bars_ago, (int, float)):
                # lookback counts the current session, so 1 = today only.
                hold = ALERT_HOLD_BARS.get(key, 0)
                if bars_ago < lookback + hold:
                    active.append(key)
            elif section.get(field):
                active.append(key)          # legacy artifact without barsAgo
        elif section.get(field):
            active.append(key)
    return active


# ---------------------------------------------------------- historical runs

def _bar_date(bar) -> str:
    if isinstance(bar, dict):
        return str(bar.get("d") or "")
    if isinstance(bar, (list, tuple)) and bar:
        return str(bar[0])
    return ""


def _bar_number(bar, key: str, index: int) -> float | None:
    if isinstance(bar, dict):
        value = bar.get(key)
    elif isinstance(bar, (list, tuple)) and len(bar) > index:
        value = bar[index]
    else:
        value = None
    return float(value) if isinstance(value, (int, float)) else None


def _adjusted(bar) -> float | None:
    value = _bar_number(bar, "a", 5)
    if value is None or value <= 0:
        value = _bar_number(bar, "c", 4)
    return value if value is not None and value > 0 else None


def _clamp_bars(bars: list, as_of: str) -> list:
    out = []
    for bar in bars or []:
        date = _bar_date(bar)
        if date and date <= as_of:
            out.append(bar)
    return out


def _session_change(bars: list, offset: int) -> float | None:
    """Percentage change over ``offset`` sessions (adjusted close)."""
    if len(bars) < 2:
        return None
    end = len(bars) - 1
    start = max(0, end - offset)
    current = _adjusted(bars[end])
    previous = _adjusted(bars[start])
    if current is None or previous is None:
        return None
    return (current / previous - 1.0) * 100.0


def _last_finite(values: list) -> float | None:
    for value in reversed(values or []):
        if isinstance(value, (int, float)):
            return float(value)
    return None


class _Benchmark:
    """Date-indexed benchmark adjusted closes."""

    def __init__(self, bars: list):
        pairs = []
        for bar in bars or []:
            date = _bar_date(bar)
            close = _adjusted(bar)
            if date and close is not None:
                pairs.append((date, close))
        pairs.sort(key=lambda item: item[0])
        self.dates = [date for date, _ in pairs]
        self.closes = [close for _, close in pairs]
        self.by_date = dict(pairs)

    def close_on_or_before(self, date: str) -> float | None:
        index = bisect_right(self.dates, date) - 1
        return self.closes[index] if index >= 0 else None


_RS_LOOKBACKS = ((63, 0.4), (126, 0.2), (189, 0.2), (252, 0.2))


def _relative_strength_score(bars: list, bench: _Benchmark) -> float | None:
    """Weighted relative performance (100 = benchmark), as in the build."""
    if len(bars) < 2 or not bench.dates:
        return None
    last = bars[-1]
    last_close = _adjusted(last)
    bench_now = bench.close_on_or_before(_bar_date(last))
    if last_close is None or bench_now is None:
        return None
    end = len(bars) - 1
    stock_perf = 0.0
    bench_perf = 0.0
    for lookback, weight in _RS_LOOKBACKS:
        start = bars[max(0, end - lookback)]
        start_close = _adjusted(start)
        bench_start = bench.close_on_or_before(_bar_date(start))
        if start_close is None or bench_start is None:
            return None
        stock_perf += weight * (last_close / start_close)
        bench_perf += weight * (bench_now / bench_start)
    if bench_perf <= 0:
        return None
    return (stock_perf / bench_perf) * 100.0


def _rank_relative_strength(scores: dict[str, float]) -> dict[str, int]:
    entries = sorted(scores.items(), key=lambda item: (item[1], item[0]))
    count = len(entries)
    out: dict[str, int] = {}
    for index, (symbol, _) in enumerate(entries):
        rating = 50 if count <= 1 else math.floor(
            1 + (index / (count - 1)) * 98 + 0.5)
        out[symbol] = max(1, min(99, rating))
    return out


def _beta_1y(bars: list, bench: _Benchmark) -> float | None:
    """One-year daily beta vs the benchmark, matching the build script."""
    if len(bars) < 2 or not bench.by_date:
        return None
    pairs = []
    for bar in bars:
        bench_close = bench.by_date.get(_bar_date(bar))
        stock_close = _adjusted(bar)
        if bench_close is not None and stock_close is not None:
            pairs.append((stock_close, bench_close))
    window = pairs[-253:]
    if len(window) < 61:
        return None
    stock_returns = []
    bench_returns = []
    for index in range(1, len(window)):
        stock0, bench0 = window[index - 1]
        stock1, bench1 = window[index]
        if stock0 <= 0 or bench0 <= 0:
            continue
        stock_returns.append(stock1 / stock0 - 1.0)
        bench_returns.append(bench1 / bench0 - 1.0)
    if len(stock_returns) < 60:
        return None
    mean_stock = sum(stock_returns) / len(stock_returns)
    mean_bench = sum(bench_returns) / len(bench_returns)
    covariance = 0.0
    variance = 0.0
    for stock, bench_value in zip(stock_returns, bench_returns):
        covariance += (stock - mean_stock) * (bench_value - mean_bench)
        variance += (bench_value - mean_bench) ** 2
    if variance <= 0:
        return None
    return round(covariance / variance, 3)


def effective_session(as_of: str, benchmark_bars: list) -> str:
    """Latest benchmark session on or before ``as_of`` (YYYY-MM-DD)."""
    text = str(as_of or "").strip()
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        raise ValueError("as_of must be YYYY-MM-DD") from None
    sessions = [
        _bar_date(bar) for bar in benchmark_bars or []
        if _bar_date(bar) and _bar_date(bar) <= text
    ]
    if not sessions:
        raise ValueError("no cached session on or before as_of")
    return max(sessions)


def latest_session(benchmark_bars: list) -> str | None:
    """Newest cached benchmark session, or None without history."""
    dates = [_bar_date(bar) for bar in benchmark_bars or [] if _bar_date(bar)]
    return max(dates) if dates else None


def _with_extra_symbols(raw: dict, extra_symbols) -> dict:
    """Add imported symbols that are not part of the industry snapshot."""
    extras = sorted({
        str(symbol or "").strip().upper()
        for symbol in (extra_symbols or [])
        if str(symbol or "").strip()
    })
    if not extras:
        return raw
    detail = {
        "dataset": "industries", "sector": "", "section": "", "ticker": "",
        "constituents": [{"symbol": symbol} for symbol in extras],
    }
    return {**raw, "details": [*(raw.get("details") or []), detail]}


def build_universe(raw: dict, signals: dict | None = None,
                   lookback: int = DEFAULT_LOOKBACK,
                   timeframe: str = "daily",
                   extra_symbols=None) -> tuple[list[dict], dict]:
    """Flatten snapshot constituents and merge indicator/Weis signals."""
    raw = _with_extra_symbols(raw, extra_symbols)
    meta = raw.get("meta") or {}
    signal_map = (signals or {}).get("signals") or {}
    rows: dict[str, dict] = {}
    pct_keys = {"chg1d", "chg1w", "chg1m", "chg3m", "chg6m", "chg1y"}
    for detail in raw.get("details") or []:
        dataset = detail.get("dataset") or "industries"
        sector = str(detail.get("sector") or "").strip()
        section = str(detail.get("section") or "").strip()
        index_ticker = str(detail.get("ticker") or detail.get("id") or "").strip()
        for constituent in detail.get("constituents") or []:
            symbol = str(constituent.get("symbol") or "").strip().upper()
            if not symbol:
                continue
            row = rows.get(symbol)
            if row is None:
                row = {
                    "symbol": symbol,
                    "sectors": [], "sections": [],
                    "themes": [], "themeSections": [], "indexes": [],
                    "last": None, "marketCap": None, "beta1y": None,
                    "rsiRoc": None, "obvSpikeRsi": None,
                    "rsScore": None, "rsRating": None,
                    "chg1d": None, "chg1w": None, "chg1m": None,
                    "chg3m": None, "chg6m": None, "chg1y": None,
                    "efvr": None,
                }
                rows[symbol] = row
            sectors = row["themes"] if dataset == "themes" else row["sectors"]
            sections = row["themeSections"] if dataset == "themes" else row["sections"]
            if sector and sector not in sectors:
                sectors.append(sector)
            if section and section not in sections:
                sections.append(section)
            if index_ticker and index_ticker not in row["indexes"]:
                row["indexes"].append(index_ticker)
            for key in ("last", "marketCap", "beta1y", "rsiRoc",
                        "obvSpikeRsi", "rsScore", "rsRating", "chg1d", "chg1w",
                        "chg1m", "chg3m", "chg6m", "chg1y"):
                if row[key] is None and constituent.get(key) is not None:
                    value = constituent.get(key)
                    row[key] = (float(value) * 100
                                if key in pct_keys and isinstance(value, (int, float))
                                else value)

    for symbol, row in rows.items():
        state = signal_map.get(symbol)
        if timeframe == "weekly":
            weekly_state = state.get("weekly") if isinstance(state, dict) else None
            active_state = weekly_state if isinstance(weekly_state, dict) else None
        else:
            active_state = state
        row["alerts"] = _alerts_for(active_state, lookback)
        if active_state and isinstance(active_state.get("raviAlert"), dict):
            row["raviAlert"] = active_state["raviAlert"]
            low = row["raviAlert"].get("lowValue")
            heat = row["raviAlert"].get("heatChange")
            row["raviLow"] = float(low) if isinstance(low, (int, float)) else None
            row["raviHeatChange"] = (
                float(heat) if isinstance(heat, (int, float)) else None)
        if active_state and isinstance(active_state.get("lmacd"), dict):
            row["lmacd"] = active_state["lmacd"]
    universe = sorted(rows.values(), key=lambda row: row["symbol"])
    meta_out = {
        "asOf": meta.get("lastDate"),
        "generatedAt": meta.get("generatedAt"),
        "symbols": len(universe),
        "sectors": sorted({sector for row in universe for sector in row["sectors"]}),
        "sections": sorted({section for row in universe for section in row["sections"]}),
        "themes": sorted({theme for row in universe for theme in row["themes"]}),
        "themeSections": sorted({
            section for row in universe for section in row["themeSections"]
        }),
        "alertsAvailable": bool(signal_map),
        "alertsAsOf": (signals or {}).get("asOf"),
    }
    return universe, meta_out


def screener_history_limit(global_formula: str = "",
                           formula_text: str = "",
                           filters: dict | None = None) -> int | None:
    """Trailing daily bars needed by the formulas and the ADR column.

    None means at least one formula is recursive and needs full history.
    """
    if (filters or {}).get("timeframe") == "weekly":
        # Weekly evaluation needs the full payload (daily bars + weekly series).
        return None
    required = ADR_PERIOD
    needs_ep9 = bool((filters or {}).get("ep9Window")) \
        or any(token in (formula_text or "").upper()
               for token in ("EP9", "SUGAR_BABY"))
    if needs_ep9:
        required = max(required, max(EP9_WINDOWS.values()) + 1)
    for text in (global_formula, formula_text):
        if not text:
            continue
        compiled = formula_mod.compile_formula(text)
        # Weekly formulas need the full cached payload; the compact tail cache
        # serves daily bars only.
        if formula_mod.requires_weekly(compiled):
            return None
        bars = formula_mod.required_history(compiled)
        if bars is None:
            return None
        required = max(required, bars)
    return required


def intraday_sessions(timeframe: str, bars: int | None = None) -> int:
    """Sessions to warm for an intraday timeframe and formula bar budget."""
    per = INTRADAY_BARS_PER_SESSION.get(timeframe) or 78
    wanted = max(INTRADAY_DEFAULT_BARS, int(bars or 0))
    cap = INTRADAY_MAX_SESSIONS_BY_INTERVAL.get(
        timeframe, INTRADAY_MAX_SESSIONS)
    return max(1, min(cap, math.ceil(wanted / per) + 1))


def _matches_scope(row: dict, sectors: set, sections: set, themes: set) -> bool:
    if sectors and not sectors.intersection(row["sectors"]):
        return False
    if sections and not sections.intersection(row["sections"]):
        return False
    if themes and not themes.intersection(row["themes"]):
        return False
    return True


def _matches_price_filters(row: dict, filters: dict) -> bool:
    if not _in_range(row["last"], filters["minPrice"], filters["maxPrice"]):
        return False
    if not _in_range(row["marketCap"], filters["minMarketCap"],
                     filters["maxMarketCap"]):
        return False
    for key in ("1d", "1w", "1m", "3m", "6m", "1y"):
        if not _in_range(row[f"chg{key}"], filters[f"minChg{key}"],
                         filters[f"maxChg{key}"]):
            return False
    return _in_range(row["rsiRoc"], filters["minRsiRoc"],
                     filters["maxRsiRoc"])


def _matches_rs_filter(row: dict, filters: dict) -> bool:
    return _in_range(row["rsRating"], filters["minRsRating"],
                     filters["maxRsRating"])


def _matches_filters(row: dict, filters: dict,
                     sectors: set, sections: set, themes: set) -> bool:
    return (_matches_scope(row, sectors, sections, themes)
            and _matches_price_filters(row, filters)
            and _matches_rs_filter(row, filters))


def _apply_indicators(row: dict, bars: list, weekly: list, filters: dict,
                      formula_text: str, compiled_global,
                      compiled_formula, *, daily_bars: list | None = None) -> bool:
    """Global formula, EP9, formula score, ADR and volume for one row."""
    # Weekly screens evaluate formulas, ADR and volume on weekly bars; EP9 and
    # every snapshot-derived column stay daily. Intraday screens evaluate
    # formulas on the intraday series but keep EP9 and volume daily.
    timeframe = filters.get("timeframe") or "daily"
    eval_bars = weekly if timeframe == "weekly" else bars
    daily = daily_bars if daily_bars is not None else bars
    # The account-level universe filter stays on daily bars for intraday
    # screens: its liquidity/ADR thresholds are daily measures.
    global_bars = daily if timeframe in INTRADAY_INTERVALS else eval_bars
    if compiled_global is not None:
        try:
            passed = bool(global_bars) and formula_mod.evaluate_value(
                compiled_global, global_bars, row, weekly=weekly)
        except Exception:  # noqa: BLE001 - missing/invalid values fail closed
            passed = False
        if not passed:
            return False
    needs_ep9 = bool(filters.get("ep9Window")) \
        or any(token in formula_text.upper()
               for token in ("EP9", "SUGAR_BABY"))
    if needs_ep9:
        row["ep9"] = ep9_metrics(
            daily or [], filters.get("ep9Volume", 9_000_000),
            filters.get("ep9Move", 4.0), filters.get("ep9MinPrice", 3.0))
        window = filters.get("ep9Window") or ""
        if window:
            length = EP9_WINDOWS[window]
            if not filters.get("ep9Partial") and len(daily or []) < length + 1:
                return False
            mode = filters.get("ep9Mode") or "all"
            count = (row["ep9"][f"bull{window}"] if mode == "bull"
                     else row["ep9"][f"bear{window}"] if mode == "bear"
                     else row["ep9"][f"total{window}"])
            if count < (filters.get("ep9MinCount") or 0):
                return False
    if compiled_formula is not None:
        try:
            value = formula_mod.evaluate_value(
                compiled_formula, eval_bars, row, weekly=weekly) if eval_bars else (
                False if compiled_formula.kind == "bool" else 0.0)
        except Exception:  # noqa: BLE001 - bad runtime value fails the row
            value = False if compiled_formula.kind == "bool" else 0.0
        if compiled_formula.kind == "bool":
            if not value:
                return False
        else:
            score = float(value) if isinstance(value, (int, float)) else 0.0
            if score < filters.get("formulaMin", 0.0):
                return False
            row["formula_value"] = score
    row["adr"] = (formula_mod.average_daily_range(eval_bars, ADR_PERIOD)
                  if eval_bars else None)
    row["volume"] = None
    if daily:
        volumes = _bar_column(daily, "v", 6)
        for value in reversed(volumes):
            if value is not None:
                row["volume"] = value
                break
    return True


def _historical_rows(raw: dict, filters: dict, bars_loader, as_of: str,
                     benchmark_bars: list, extra_symbols=None
                     ) -> tuple[list[dict], dict]:
    """Recompute universe rows from cached bars truncated at ``as_of``.

    Pass one rebuilds price/change/RSI/OBV/beta/RS fields and applies the
    non-RS filters. RS ratings are ranked across the full scored universe, then
    RS filters run. Matching rows are kept without bars; the caller reloads
    bars for the survivors to evaluate formulas and EP9.
    """
    from .sa import _obv_spike_rsi, _rsi_roc  # circular-import safe at call time

    universe, meta = build_universe(
        raw, None, filters.get("lookback", DEFAULT_LOOKBACK),
        extra_symbols=extra_symbols)
    sectors = set(filters["sectors"])
    sections = set(filters["sections"])
    themes = set(filters["themes"])
    bench = _Benchmark(benchmark_bars)
    kept: list[dict] = []
    scores: dict[str, float] = {}
    for row in universe:
        try:
            payload = bars_loader(row["symbol"])
        except Exception:  # noqa: BLE001 - unavailable bars drop the row
            payload = None
        if isinstance(payload, dict):
            bars = payload.get("bars") or []
        else:
            bars = payload or []
        bars = _clamp_bars(bars, as_of)
        if len(bars) < 2:
            continue
        closes = [_adjusted(bar) for bar in bars]
        volumes = [_bar_number(bar, "v", 6) for bar in bars]
        if any(value is None for value in closes) \
                or any(value is None for value in volumes):
            continue
        row["last"] = _bar_number(bars[-1], "c", 4)
        if row["last"] is None:
            row["last"] = closes[-1]
        for offset, key in ((1, "1d"), (5, "1w"), (21, "1m"),
                            (63, "3m"), (126, "6m"), (252, "1y")):
            row[f"chg{key}"] = _session_change(bars, offset)
        row["rsiRoc"] = _last_finite(_rsi_roc(closes))
        row["obvSpikeRsi"] = _last_finite(_obv_spike_rsi(closes, volumes))
        row["beta1y"] = _beta_1y(bars, bench)
        row["marketCap"] = None
        row["alerts"] = []
        score = _relative_strength_score(bars, bench)
        row["rsScore"] = round(score, 2) if score is not None else None
        if score is not None:
            scores[row["symbol"]] = score
        if not _matches_scope(row, sectors, sections, themes):
            continue
        if _matches_price_filters(row, filters):
            kept.append(row)
    ratings = _rank_relative_strength(scores)
    for row in kept:
        row["rsRating"] = ratings.get(row["symbol"])
    survivors = [
        row for row in kept if _matches_rs_filter(row, filters)
    ]
    meta["snapshotAsOf"] = meta["asOf"]
    meta["asOf"] = as_of
    meta["historical"] = True
    return survivors, meta


def run_screener(raw: dict, filters: dict, signals: dict | None = None,
                 bars_loader=None, *, global_formula: str = "",
                 as_of: str | None = None,
                 benchmark_bars: list | None = None,
                 universe_symbols: set[str] | None = None,
                 extra_symbols=None) -> dict:
    universe, meta = build_universe(
        raw, signals, filters.get("lookback", DEFAULT_LOOKBACK),
        filters.get("timeframe", "daily"), extra_symbols=extra_symbols)
    sectors = set(filters["sectors"])
    sections = set(filters["sections"])
    themes = set(filters["themes"])
    if as_of:
        if bars_loader is None:
            raise ValueError("historical screening requires bar history")
        if filters.get("alerts"):
            raise ValueError(
                "historical runs do not support alert or Weis filters; "
                "use formula conditions such as DSS_BULL or CMF(20) > 0")
        if filters.get("minMarketCap") is not None \
                or filters.get("maxMarketCap") is not None:
            raise ValueError(
                "historical runs do not support market-cap filters")
        universe, meta = _historical_rows(
            raw, filters, bars_loader, as_of, benchmark_bars or [],
            extra_symbols=extra_symbols)
    formula_text = filters.get("formula") or ""
    compiled_formula = None
    if formula_text:
        if bars_loader is None:
            raise ValueError("formula evaluation requires bar history")
        compiled_formula = formula_mod.compile_formula(formula_text)
    global_formula = normalize_global_formula(global_formula)
    compiled_global = formula_mod.compile_formula(global_formula) if global_formula else None
    if compiled_global is not None and bars_loader is None:
        raise ValueError("global formula evaluation requires bar history")
    history_limit = screener_history_limit(global_formula, formula_text, filters)
    rows = []
    for row in universe:
        if universe_symbols is not None \
                and row["symbol"] not in universe_symbols:
            continue
        if not _matches_filters(row, filters, sectors, sections, themes):
            continue
        wanted_alerts = filters.get("alerts") or []
        if wanted_alerts:
            active = set(row.get("alerts") or [])
            flags = [key in active for key in wanted_alerts]
            matched = all(flags) if filters.get("alertMode") == "all" else any(flags)
            if not matched:
                continue
        bars = None
        weekly: list = []
        daily: list = []
        if bars_loader is not None:
            try:
                payload = bars_loader(row["symbol"])
            except Exception:  # noqa: BLE001 - unavailable bars simply fail the row
                payload = []
            if isinstance(payload, dict):
                bars = payload.get("bars") or []
                weekly = payload.get("weekly") or []
                daily = payload.get("daily") or (
                    [] if filters.get("timeframe") in INTRADAY_INTERVALS else bars)
            else:
                bars = payload or []
                daily = bars
            if as_of:
                bars = _clamp_bars(bars, as_of)
                weekly = _clamp_bars(weekly, as_of)
            if history_limit is not None and len(bars) > history_limit:
                bars = bars[-history_limit:]
        if not _apply_indicators(row, bars, weekly, filters, formula_text,
                                 compiled_global, compiled_formula,
                                 daily_bars=daily):
            continue
        rows.append(row)
    ravi_rank = "ravi.hmaLowHigh" in (filters.get("alerts") or [])
    if ravi_rank:
        rows.sort(key=lambda row: (
            not isinstance(row.get("raviHeatChange"), (int, float)),
            -(row.get("raviHeatChange") or 0),
            not isinstance(row.get("raviLow"), (int, float)),
            row.get("raviLow") if isinstance(row.get("raviLow"), (int, float)) else 0,
            not bool(row.get("raviAlert", {}).get("highAboveZero")),
            not isinstance(row.get("rsRating"), (int, float)),
            -(row.get("rsRating") or 0),
            row["symbol"],
        ))
    elif filters.get("ep9Window"):
        window = filters["ep9Window"]
        rows.sort(key=lambda row: (
            -(row.get("ep9", {}).get("score") or 0),
            -(row.get("ep9", {}).get(f"total{window}") or 0),
            not isinstance(row.get("rsRating"), (int, float)),
            -(row.get("rsRating") or 0),
            row["symbol"],
        ))
    elif formula_text and compiled_formula is not None \
            and compiled_formula.kind == "number":
        rows.sort(key=lambda row: (
            -float(row.get("formula_value") or 0),
            not isinstance(row.get("rsRating"), (int, float)),
            -(row.get("rsRating") or 0),
            row["symbol"],
        ))
    else:
        rows.sort(key=lambda row: (
            not isinstance(row.get("rsRating"), (int, float)),
            -(row.get("rsRating") or 0),
            row["symbol"],
        ))
    total = len(rows)
    historical = bool(as_of)
    snapshot_as_of = meta.get("snapshotAsOf") or meta["asOf"]
    warnings: list[str] = []
    if historical:
        warnings = [
            "Historical runs use today's index membership.",
            "Market-cap, alert and Weis filters are unavailable.",
        ]
    return {
        "asOf": meta["asOf"],
        "generatedAt": meta["generatedAt"],
        "universe": meta["symbols"],
        "total": total,
        "rows": rows[:filters["limit"]],
        "sectors": meta["sectors"],
        "sections": meta["sections"],
        "themes": meta.get("themes", []),
        "themeSections": meta.get("themeSections", []),
        "alertsAvailable": meta["alertsAvailable"],
        "alertsAsOf": meta["alertsAsOf"],
        "historical": historical,
        "isLatest": not historical or meta["asOf"] == snapshot_as_of,
        "warnings": warnings,
        "filters": filters,
    }
