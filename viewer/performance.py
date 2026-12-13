"""Absolute performance of an analyzed ticker since its analysis-date close.

No database state: prices come from the local industry bars (adjusted closes,
five years) with the selected provider for names outside that universe.
The verdict is the portfolio rating; the trader action is shown for context.
"""

from __future__ import annotations

import bisect
import threading
import time
from datetime import date as date_cls
from typing import Callable

FLAT_BAND_PCT = 0.5
MILESTONES = (1, 5, 10, 20)
BULLISH = {"buy", "overweight"}
BEARISH = {"sell", "underweight"}
NEUTRAL = {"hold", "review", "?"}


def direction(value: object) -> str:
    text = str(value or "").strip().lower()
    if text in BULLISH:
        return "bullish"
    if text in BEARISH:
        return "bearish"
    return "neutral"


def classify_hit(verdict_direction: str, return_pct: float | None) -> str:
    """hit/miss/flat/neutral using the ±0.5% flat band."""
    if return_pct is None:
        return "unknown"
    if verdict_direction == "bullish":
        if return_pct > FLAT_BAND_PCT:
            return "hit"
        if return_pct < -FLAT_BAND_PCT:
            return "miss"
        return "flat"
    if verdict_direction == "bearish":
        if return_pct < -FLAT_BAND_PCT:
            return "hit"
        if return_pct > FLAT_BAND_PCT:
            return "miss"
        return "flat"
    return "neutral"


def with_verdict(performance: dict, rating: object, action: object,
                 excerpt: str = "") -> dict:
    """Attach the rating/action verdict and hit judgment to a metrics dict."""
    verdict_dir = direction(rating)
    action_dir = direction(action)
    action_known = str(action or "").strip().lower() in BULLISH | BEARISH | {"hold"}
    mixed = (verdict_dir != "neutral" and action_known
             and action_dir != verdict_dir)
    payload = dict(performance or {})
    payload.update({
        "verdict": str(rating or "?"),
        "action": str(action or "?"),
        "verdictDirection": verdict_dir,
        "actionDirection": action_dir,
        "mixed": mixed,
        "hit": classify_hit(verdict_dir, payload.get("returnPct")),
        "verdictSummary": excerpt or "",
    })
    return payload


def summarize(tracked: list[dict]) -> dict:
    """Aggregate the latest-per-ticker rows (absolute returns only)."""
    with_data = [row for row in tracked
                 if isinstance(row.get("returnPct"), (int, float))]
    returns = sorted(float(row["returnPct"]) for row in with_data)
    hits = sum(1 for row in tracked if row.get("hit") == "hit")
    misses = sum(1 for row in tracked if row.get("hit") == "miss")
    flat = sum(1 for row in tracked if row.get("hit") == "flat")
    neutral = sum(1 for row in tracked if row.get("hit") == "neutral")
    unknown = sum(1 for row in tracked if row.get("hit") == "unknown")
    scored = hits + misses
    best = max(with_data, key=lambda row: row["returnPct"], default=None)
    worst = min(with_data, key=lambda row: row["returnPct"], default=None)
    return {
        "count": len(tracked),
        "withData": len(with_data),
        "up": sum(1 for value in returns if value > 0),
        "down": sum(1 for value in returns if value < 0),
        "flatReturn": sum(1 for value in returns if value == 0),
        "hits": hits,
        "misses": misses,
        "flat": flat,
        "neutral": neutral,
        "unknown": unknown,
        "hitRatePct": round(100.0 * hits / scored, 1) if scored else None,
        "avgReturnPct": round(sum(returns) / len(returns), 2) if returns else None,
        "medianReturnPct": (
            round(returns[len(returns) // 2], 2) if len(returns) % 2
            else round((returns[len(returns) // 2 - 1]
                        + returns[len(returns) // 2]) / 2, 2)
        ) if returns else None,
        "mixed": sum(1 for row in tracked if row.get("mixed")),
        "best": ({"ticker": best.get("ticker"),
                  "returnPct": best.get("returnPct")} if best else None),
        "worst": ({"ticker": worst.get("ticker"),
                   "returnPct": worst.get("returnPct")} if worst else None),
    }


class PerformanceService:
    def __init__(self, industries, market: Callable | None = None,
                 ttl_seconds: int = 900):
        self.industries = industries
        self._market = market
        self._ttl = max(30, int(ttl_seconds))
        self._cache: dict[tuple[str, str, str], tuple[float, dict]] = {}
        self._lock = threading.RLock()

    # ------------------------------------------------------------ prices

    def _bars_series(self, ticker: str) -> list[tuple[str, float]]:
        try:
            payload = self.industries.symbol_bars(ticker, limit=2000)
        except Exception:  # noqa: BLE001 - unavailable means fall through
            return []
        rows: list[tuple[str, float]] = []
        for item in (payload or {}).get("bars") or []:
            if not isinstance(item, list) or len(item) < 6:
                continue
            try:
                close = float(item[5] if item[5] is not None else item[4])
            except (TypeError, ValueError):
                continue
            rows.append((str(item[0]), close))
        return rows

    def _yahoo_series(self, ticker: str) -> list[tuple[str, float]]:
        if self._market is None:
            return []
        try:
            payload = self._market(ticker, range_="5y")
        except TypeError:
            try:
                payload = self._market(ticker)
            except Exception:  # noqa: BLE001
                return []
        except Exception:  # noqa: BLE001
            return []
        rows: list[tuple[str, float]] = []
        for candle in (payload or {}).get("candles") or []:
            try:
                rows.append((str(candle["time"]), float(candle["close"])))
            except (KeyError, TypeError, ValueError):
                continue
        return rows

    @staticmethod
    def _baseline_index(dates: list[str], analysis_date: str) -> int:
        return bisect.bisect_right(dates, analysis_date) - 1

    def _compute(self, ticker: str, analysis_date: str) -> dict:
        base = {"ticker": ticker, "analysisDate": analysis_date}
        config = getattr(self.industries, "market_data", None)
        market_source = config.source if config else "yahoo"
        for source, loader in (("bars", self._bars_series),
                               (market_source, self._yahoo_series)):
            series = loader(ticker)
            if not series:
                continue
            dates = [row[0] for row in series]
            index = self._baseline_index(dates, analysis_date)
            if index < 0:
                continue  # this source does not reach back far enough
            baseline_date, baseline_close = series[index]
            if not baseline_close:
                continue
            last_date, last_close = series[-1]
            return_pct = round((last_close / baseline_close - 1.0) * 100.0, 3)
            milestones: dict[str, float] = {}
            for step in MILESTONES:
                target = index + step
                if target < len(series):
                    close = series[target][1]
                    milestones[str(step)] = round(
                        (close / baseline_close - 1.0) * 100.0, 3)
            window = [row[1] for row in series[index:]]
            max_run_up = (max(window) / baseline_close - 1.0) * 100.0
            max_drawdown = (min(window) / baseline_close - 1.0) * 100.0
            return {
                **base,
                "baselineDate": baseline_date,
                "baselineClose": round(baseline_close, 4),
                "lastDate": last_date,
                "lastClose": round(last_close, 4),
                "sessions": max(0, len(series) - 1 - index),
                "returnPct": return_pct,
                "milestones": milestones,
                "maxRunUpPct": round(max_run_up, 3),
                "maxDrawdownPct": round(max_drawdown, 3),
                "pending": analysis_date > last_date,
                "source": source,
            }
        return {**base, "error": "no price data on or after the analysis date"}

    def compute(self, ticker: str, analysis_date: str | None) -> dict | None:
        symbol = str(ticker or "").strip().upper()
        day = str(analysis_date or "").strip()
        if not symbol or not day:
            return None
        try:
            date_cls.fromisoformat(day)
        except ValueError:
            return {"ticker": symbol, "analysisDate": day,
                    "error": "invalid analysis date"}
        config = getattr(self.industries, "market_data", None)
        key = (config.source if config else "legacy", symbol, day)
        now = time.time()
        with self._lock:
            cached = self._cache.get(key)
            if cached and cached[0] > now:
                return dict(cached[1])
        result = self._compute(symbol, day)
        with self._lock:
            self._cache[key] = (now + self._ttl, result)
        return dict(result)

    def clear(self) -> None:
        with self._lock:
            self._cache.clear()


def latest_runs_per_ticker(runs: list[dict]) -> dict[str, dict]:
    """Newest completed run per ticker (date, then mtime/created_at, then id)."""
    def recency(run: dict) -> tuple:
        def number(value: object) -> float:
            try:
                return float(value or 0)
            except (TypeError, ValueError):
                return 0.0
        return (str(run.get("date") or ""),
                number(run.get("mtime") or run.get("created_at")),
                str(run.get("id") or ""))

    latest: dict[str, dict] = {}
    for run in runs:
        if run.get("status") != "done" or not run.get("ticker"):
            continue
        ticker = str(run["ticker"])
        current = latest.get(ticker)
        if current is None or recency(run) > recency(current):
            latest[ticker] = run
    return latest
