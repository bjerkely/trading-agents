"""Situational-awareness snapshot for US swing trading (3-5 day horizon).

The dashboard is intentionally computed from local data already used by the
industries dashboard: cached daily OHLCV for the US common-stock universe,
SPY, and the synthetic industry-index snapshot. No new network calls.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean



def _clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, value))


def _pct_change(values: list[float], offset: int) -> float | None:
    if len(values) <= offset or values[-1 - offset] == 0:
        return None
    return (values[-1] / values[-1 - offset] - 1.0) * 100.0


def _sma(values: list[float], period: int) -> float | None:
    if len(values) < period:
        return None
    return sum(values[-period:]) / period


def _rma_nullable(values: list[float | None], period: int) -> list[float | None]:
    """Wilder's moving average, preserving the warm-up nulls used by the UI."""
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    total = 0.0
    count = 0
    previous: float | None = None
    for index, value in enumerate(values):
        if value is None:
            total = 0.0
            count = 0
            previous = None
            continue
        if previous is None:
            total += value
            count += 1
            if count == period:
                previous = total / period
                out[index] = previous
        else:
            previous += (value - previous) / period
            out[index] = previous
    return out


def _roc_series(values: list[float | None], length: int = 1) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if length <= 0:
        return out
    for index in range(length, len(values)):
        current = values[index]
        previous = values[index - length]
        if current is None or previous is None or previous <= 0:
            continue
        out[index] = (current / previous - 1.0) * 100.0
    return out


def _rsi_series(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    gains: list[float | None] = [None] * len(values)
    losses: list[float | None] = [None] * len(values)
    for index in range(1, len(values)):
        current = values[index]
        previous = values[index - 1]
        if current is None or previous is None:
            continue
        change = current - previous
        gains[index] = max(change, 0.0)
        losses[index] = max(-change, 0.0)
    average_gain = _rma_nullable(gains, period)
    average_loss = _rma_nullable(losses, period)
    for index, gain in enumerate(average_gain):
        loss = average_loss[index]
        if gain is None or loss is None:
            continue
        if loss == 0:
            out[index] = 50.0 if gain == 0 else 100.0
        elif gain == 0:
            out[index] = 0.0
        else:
            out[index] = 100.0 - 100.0 / (1.0 + gain / loss)
    return out


def _rsi_roc(closes: list[float]) -> list[float | None]:
    """RSI(3) of ROC(1), matching the shared frontend indicator."""
    return _rsi_series(_roc_series(closes, 1), 3)


def _obv(closes: list[float], volumes: list[float]) -> list[float]:
    out = [0.0] * len(closes)
    for index in range(1, len(closes)):
        previous = out[index - 1]
        volume = volumes[index] if index < len(volumes) else 0.0
        if closes[index] > closes[index - 1]:
            out[index] = previous + volume
        elif closes[index] < closes[index - 1]:
            out[index] = previous - volume
        else:
            out[index] = previous
    return out


def _obv_spike_rsi(closes: list[float], volumes: list[float]) -> list[float | None]:
    """RSI(2) of ROC(1) of RSI(3) of OBV, matching the shared indicator."""
    obv = _obv(closes, volumes)
    rsi3 = _rsi_series(obv, 3)
    roc = _roc_series(rsi3, 1)
    guarded: list[float | None] = [None] * len(roc)
    for index in range(1, len(roc)):
        previous = rsi3[index - 1]
        if roc[index] is not None and previous is not None and previous != 0:
            guarded[index] = roc[index]
    return _rsi_series(guarded, 2)


class SituationalAwarenessService:
    def __init__(self, industries):
        self.industries = industries
        self._lock = threading.RLock()
        self._snapshots: dict[tuple[str, float, str], dict] = {}
        self._mtime: float | None = None

    # --------------------------------------------------------------- data

    def _load_json(self, path: Path) -> dict | None:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def _load_bars(self, path: Path, limit: int | None = None) -> list[dict]:
        raw = self._load_json(path)
        if not raw:
            return []
        bars = raw.get("bars") or []
        if limit is not None:
            bars = bars[-max(1, int(limit)):]
        out = []
        for item in bars:
            if not isinstance(item, list) or len(item) < 7:
                continue
            try:
                out.append({
                    "d": item[0],
                    "o": float(item[1]),
                    "h": float(item[2]),
                    "l": float(item[3]),
                    "c": float(item[4]),
                    "a": float(item[5]),
                    "v": float(item[6]),
                })
            except (TypeError, ValueError):
                continue
        return out

    def _load_spy(self) -> list[dict]:
        path = self.industries.bars_dir / "SPY.json"
        return self._load_bars(path)

    def _load_index(self) -> dict:
        path = self.industries.index_path
        return self._load_json(path) or {}

    # --------------------------------------------------------- breadth cache

    def _bars_fingerprint(self) -> tuple[list[Path], str]:
        """Return the bar files and a cheap content fingerprint.

        The digest tracks each file's name, size and nanosecond mtime plus the
        index snapshot, so a cached breadth payload can be reused across server
        restarts and only rebuilt when the underlying data really changes.
        """
        bars_dir = self.industries.bars_dir
        files = sorted(bars_dir.glob("*.json")) if bars_dir.exists() else []
        digest = hashlib.sha1()
        digest.update(f"v{BREADTH_CACHE_VERSION}".encode("ascii"))
        digest.update(b"\0")
        for path in files:
            try:
                stat = path.stat()
            except OSError:
                continue
            digest.update(path.name.encode("utf-8", "surrogateescape"))
            digest.update(b"\0")
            digest.update(str(stat.st_mtime_ns).encode("ascii"))
            digest.update(b"\0")
            digest.update(str(stat.st_size).encode("ascii"))
            digest.update(b"\0")
        try:
            stat = self.industries.index_path.stat()
        except OSError:
            pass
        else:
            digest.update(b"index\0")
            digest.update(str(stat.st_mtime_ns).encode("ascii"))
            digest.update(b"\0")
            digest.update(str(stat.st_size).encode("ascii"))
        return files, digest.hexdigest()

    @staticmethod
    def _bars_metrics(bars: list[dict], target_index: dict[str, int], days: list[dict]) -> None:
        """Accumulate per-date breadth metrics from one symbol's bars."""
        n = len(bars)
        if n < 6:
            return
        adj = [bar["a"] for bar in bars]
        vol = [bar["v"] for bar in bars]
        closes = [bar["c"] for bar in bars]
        streaks = [0] * n
        for i in range(1, n):
            streaks[i] = streaks[i - 1] + 1 if adj[i] > adj[i - 1] else 0

        prefix = [0.0] * (n + 1)
        for i, value in enumerate(adj):
            prefix[i + 1] = prefix[i] + value

        def above_ma(i: int, period: int) -> bool | None:
            if i + 1 < period:
                return None
            ma = (prefix[i + 1] - prefix[i + 1 - period]) / period
            return adj[i] >= ma

        for i, bar in enumerate(bars):
            day_index = target_index.get(bar["d"])
            if day_index is None:
                continue
            day = days[day_index]
            if adj[i] < 5:
                continue
            day["total"] += 1
            if i >= 1 and adj[i - 1]:
                daily = adj[i] / adj[i - 1] - 1.0
                if daily > 0:
                    day["adv"] += 1
                elif daily < 0:
                    day["dec"] += 1
                if daily >= 0.04:
                    day["mm_up"] += 1
                if daily <= -0.04:
                    day["mm_down"] += 1
            if i >= 5 and adj[i - 5] and min(vol[i - 2:i + 1]) >= 100_000:
                five_day = adj[i] / adj[i - 5] - 1.0
                day["ret_total"] += 1
                if five_day >= 0.20:
                    day["up20"] += 1
                if five_day <= -0.20:
                    day["down20"] += 1
            for period in (5, 10, 20, 40, 50, 200):
                value = above_ma(i, period)
                if value is None:
                    continue
                key = f"above{period}"
                day[f"{key}_total"] += 1
                if value:
                    day[key] += 1
            if streaks[i] >= 3:
                day["follow3"] += 1
            if streaks[i] >= 4:
                day["follow4"] += 1
            if streaks[i] >= 5:
                day["follow5"] += 1
            day["follow_total"] += 1

    def _breadth(self, spy: list[dict]) -> tuple[list[dict], dict]:
        # The last 90 SPY sessions are enough for the dashboard and sparklines
        # while still giving every metric a long warm-up from the cached bars.
        target_dates = [bar["d"] for bar in spy[-90:]]
        target_index = {date: index for index, date in enumerate(target_dates)}
        days = [{
            "d": date, "total": 0, "adv": 0, "dec": 0,
            "mm_up": 0, "mm_down": 0,
            "up20": 0, "down20": 0, "ret_total": 0,
            "above5": 0, "above5_total": 0,
            "above10": 0, "above10_total": 0,
            "above20": 0, "above20_total": 0,
            "above40": 0, "above40_total": 0,
            "above50": 0, "above50_total": 0,
            "above200": 0, "above200_total": 0,
            "follow3": 0, "follow4": 0, "follow5": 0, "follow_total": 0,
        } for date in target_dates]

        bars_dir = self.industries.bars_dir
        files = sorted(bars_dir.glob("*.json")) if bars_dir.exists() else []
        for path in files:
            bars = self._load_bars(path)
            if bars:
                self._bars_metrics(bars, target_index, days)

        # Add SPY close by date for the chart history.
        spy_by_date = {bar["d"]: bar["a"] for bar in spy}
        for day in days:
            day["spy"] = spy_by_date.get(day["d"])
            day["t2108"] = (100.0 * day["above40"] / day["above40_total"]
                            if day["above40_total"] else 0.0)
            day["above50_pct"] = (100.0 * day["above50"] / day["above50_total"]
                                  if day["above50_total"] else 0.0)
            day["up20_pct"] = (100.0 * day["up20"] / day["ret_total"]
                               if day["ret_total"] else 0.0)
            day["down20_pct"] = (100.0 * day["down20"] / day["ret_total"]
                                 if day["ret_total"] else 0.0)
            day["follow3_pct"] = (100.0 * day["follow3"] / day["follow_total"]
                                  if day["follow_total"] else 0.0)
            day["follow5_pct"] = (100.0 * day["follow5"] / day["follow_total"]
                                  if day["follow_total"] else 0.0)
            day["above5_pct"] = (100.0 * day["above5"] / day["above5_total"]
                                 if day["above5_total"] else 0.0)
            day["above10_pct"] = (100.0 * day["above10"] / day["above10_total"]
                                 if day["above10_total"] else 0.0)
            day["above20_pct"] = (100.0 * day["above20"] / day["above20_total"]
                                  if day["above20_total"] else 0.0)
            day["above50_pct"] = (100.0 * day["above50"] / day["above50_total"]
                                  if day["above50_total"] else 0.0)
            day["above200_pct"] = (100.0 * day["above200"] / day["above200_total"]
                                   if day["above200_total"] else 0.0)

        current = days[-1] if days else {}
        recent = days[-10:]
        up_thrusts = [day for day in recent if day["mm_up"] >= 300]
        down_thrusts = [day for day in recent if day["mm_down"] >= 300]
        last_thrust = None
        for day in reversed(days):
            if day["mm_up"] >= 300 or day["mm_down"] >= 300:
                last_thrust = {
                    "direction": "up" if day["mm_up"] >= day["mm_down"] else "down",
                    "date": day["d"],
                    "daysAgo": len(days) - 1 - days.index(day),
                    "up": day["mm_up"],
                    "down": day["mm_down"],
                }
                break
        breadth = {
            "current": current,
            "lastThrust": last_thrust,
            "upThrustDays10": len(up_thrusts),
            "downThrustDays10": len(down_thrusts),
            "history": days[-60:],
            "universe": current.get("total", 0),
        }
        return days, breadth

    @staticmethod
    def _index_return(series: list, offset: int) -> float | None:
        if len(series) <= offset:
            return None
        try:
            current = float(series[-1][1])
            previous = float(series[-1 - offset][1])
        except (TypeError, ValueError, IndexError):
            return None
        return (current / previous - 1.0) * 100 if previous else None

    def _indexes(self, raw: dict, as_of: str | None = None) -> dict:
        details = raw.get("details") or []
        sector_rows = []
        industries = []
        for item in details:
            ticker = str(item.get("ticker") or "")
            series = item.get("series") or []
            if as_of:
                series = [point for point in series
                          if isinstance(point, list) and point and point[0] <= as_of]
            if not series:
                continue
            row = {
                "ticker": ticker,
                "name": item.get("name") or ticker,
                "sector": item.get("sector") or "",
                "chg1d": self._index_return(series, 1),
                "chg5d": self._index_return(series, 5),
                "chg20d": self._index_return(series, 20),
            }
            if ticker.endswith("-ALL"):
                sector_rows.append(row)
            else:
                industries.append(row)

        above20 = above50 = total = 0
        for item in details:
            ticker = str(item.get("ticker") or "")
            if ticker.endswith("-ALL"):
                continue
            series = item.get("series") or []
            if as_of:
                series = [point for point in series
                          if isinstance(point, list) and point and point[0] <= as_of]
            values = [float(point[1]) for point in series
                      if isinstance(point, list) and len(point) > 1]
            if not values:
                continue
            total += 1
            if len(values) >= 20 and values[-1] >= mean(values[-20:]):
                above20 += 1
            if len(values) >= 50 and values[-1] >= mean(values[-50:]):
                above50 += 1

        sector_rows.sort(key=lambda item: item["chg5d"] if item["chg5d"] is not None else -999,
                         reverse=True)
        industries.sort(key=lambda item: item["chg5d"] if item["chg5d"] is not None else -999,
                        reverse=True)
        return {
            "sectors": sector_rows,
            "leaders": industries[:6],
            "laggards": list(reversed(industries[-6:])),
            "industryBreadth": {
                "above20": above20,
                "above50": above50,
                "total": total,
                "above20Pct": (100.0 * above20 / total) if total else 0.0,
                "above50Pct": (100.0 * above50 / total) if total else 0.0,
            },
            "dominantTheme": sector_rows[0] if sector_rows else None,
        }

    def _trend(self, spy: list[dict]) -> dict:
        closes = [bar["a"] for bar in spy]
        last = closes[-1] if closes else 0
        ma = {period: _sma(closes, period) for period in (10, 20, 50, 200)}
        recent = spy[-15:]
        atr = None
        if len(spy) > 15:
            ranges = []
            for i in range(len(spy) - 14, len(spy)):
                high = spy[i]["h"]
                low = spy[i]["l"]
                prev = spy[i - 1]["a"]
                ranges.append(max(high - low, abs(high - prev), abs(low - prev)))
            atr = mean(ranges) / last * 100 if ranges and last else None
        high52 = max(closes[-252:]) if closes else None
        drawdown = ((last / high52 - 1.0) * 100) if high52 else None
        return {
            "close": last,
            "chg1d": _pct_change(closes, 1),
            "chg5d": _pct_change(closes, 5),
            "chg20d": _pct_change(closes, 20),
            "chg1y": _pct_change(closes, 252),
            "ma10": ma[10],
            "ma20": ma[20],
            "ma50": ma[50],
            "ma200": ma[200],
            "above10": bool(ma[10] and last >= ma[10]),
            "above20": bool(ma[20] and last >= ma[20]),
            "above50": bool(ma[50] and last >= ma[50]),
            "above200": bool(ma[200] and last >= ma[200]),
            "atrPct": atr,
            "drawdownPct": drawdown,
        }

    def _assessment(self, trend: dict, breadth: dict, indexes: dict) -> dict:
        cur = breadth["current"]
        t2108 = cur.get("t2108", 0.0)
        above50 = cur.get("above50_pct", 0.0)
        up20 = cur.get("up20_pct", 0.0)
        down20 = cur.get("down20_pct", 0.0)
        follow3 = cur.get("follow3_pct", 0.0)
        mm_up = cur.get("mm_up", 0)
        mm_down = cur.get("mm_down", 0)
        mm_net = mm_up - mm_down

        trend_score = 0.0
        trend_score += 25 if trend["above200"] else 0
        trend_score += 15 if trend["ma50"] and trend["ma200"] and trend["ma50"] > trend["ma200"] else 0
        trend_score += 15 if trend["above50"] else 0
        trend_score += 10 if trend["above20"] else 0
        trend_score += 10 if (trend["chg20d"] or 0) > 0 else 0
        trend_score += 10 if (trend["chg5d"] or 0) > 0 else 0
        trend_score += 15 if (trend["drawdownPct"] or -99) > -5 else 5 if (trend["drawdownPct"] or -99) > -10 else 0

        up_ratio = (100.0 * up20 / (up20 + down20)) if (up20 + down20) else 50.0
        breadth_score = (
            0.35 * t2108
            + 0.25 * above50
            + 0.20 * up_ratio
            + 0.10 * min(100.0, follow3 * 2.5)
            + 0.10 * _clamp((mm_net + 300) / 6.0)
        )
        thrust = breadth.get("lastThrust")
        if thrust and thrust["direction"] == "up" and thrust["daysAgo"] <= 3:
            thrust_score = 90
        elif thrust and thrust["direction"] == "up" and thrust["daysAgo"] <= 10:
            thrust_score = 70
        elif thrust and thrust["direction"] == "down" and thrust["daysAgo"] <= 3:
            thrust_score = 15
        elif thrust and thrust["direction"] == "down" and thrust["daysAgo"] <= 10:
            thrust_score = 30
        else:
            thrust_score = 50
        risk_score = _clamp(100 - (trend["atrPct"] or 0) * 8 - max(0, -(trend["drawdownPct"] or 0)) * 2)

        score = round(0.35 * trend_score + 0.35 * breadth_score + 0.15 * thrust_score + 0.15 * risk_score)
        if score >= 72:
            key, label = "aggressive", "Aggressive long"
            posture = "Aggressive long"
            playbook = ["Breakouts and EP9 with catalyst", "Buy early; normal position size", "Stay with leaders"]
            risk = "Normal risk; keep stops"
            five_day = "Constructive window: breakouts can follow through. Stay with leaders and manage risk."
        elif score >= 58:
            key, label = "selective", "Selective long"
            posture = "Selective long"
            playbook = ["EP9 with catalyst", "SIPS", "Selective reversals"]
            risk = "Normal to reduced size; avoid stale breakouts"
            five_day = "Mixed-to-positive window with selective follow-through. Expect chop; take singles."
        elif score >= 45:
            key, label = "range", "Range-bound"
            posture = "Range / selective"
            playbook = ["SIPS", "Reversals", "Select EP9 with catalyst"]
            risk = "Reduced size; tighter stops; avoid chasing"
            five_day = "Range conditions: most breakouts need a catalyst. Trade smaller and take quick singles."
        elif score >= 30:
            key, label = "defensive", "Defensive"
            posture = "Defensive"
            playbook = ["SIPS only", "Reversals", "Wait for a breadth thrust"]
            risk = "Small size; capital preservation first"
            five_day = "Weak breadth and poor follow-through. Rallies may be sold; wait for confirmation."
        else:
            key, label = "protection", "Capital protection"
            posture = "Capital protection"
            playbook = ["No new longs", "Wait for T2108 below 20 + breadth thrust", "Protect capital"]
            risk = "Near-zero new exposure; preserve capital"
            five_day = "Capital-protection regime. Wait for a washout and a confirmed breadth thrust before new longs."

        breakouts = "Yes" if score >= 68 and mm_net > 0 and up20 >= down20 else (
            "Selective" if score >= 50 else "No")
        breakdowns = "Yes" if (score < 40 or (mm_down >= 300 and mm_down > mm_up * 1.5)) else (
            "Selective" if score < 55 else "No")
        if t2108 < 20:
            playbook.append("Bottom-bounce watch: T2108 below 20, wait for index reversal")
        if thrust and thrust["direction"] == "up" and thrust["daysAgo"] <= 5:
            playbook.append("Fresh upside breadth thrust; breakouts are more actionable")
        if up20 > down20 * 1.5 and up20 > 5:
            playbook.append("20% study expanding on the upside")
        if down20 > up20 * 1.5 and down20 > 5:
            playbook.append("20% study expanding on the downside; avoid long breakouts")

        dominant = indexes.get("dominantTheme")
        long_term = (
            "Secular bull intact: SPY above its 200-day MA and 1-year trend positive."
            if trend["above200"] and (trend["chg1y"] or 0) > 0
            else "Secular bull under pressure: SPY below its 200-day MA."
            if not trend["above200"]
            else "Long-term trend positive but short-term momentum weakening."
        )
        return {
            "score": score,
            "regime": key,
            "label": label,
            "posture": posture,
            "trendScore": round(trend_score),
            "breadthScore": round(breadth_score),
            "thrustScore": round(thrust_score),
            "riskScore": round(risk_score),
            "breakouts": breakouts,
            "breakdowns": breakdowns,
            "playbook": playbook,
            "risk": risk,
            "fiveDay": five_day,
            "longTerm": long_term,
            "dominantTheme": dominant,
            "confidence": "High" if breadth.get("universe", 0) >= 2000 else "Medium",
        }

    def _build(self, as_of: str | None = None) -> dict:
        raw = self._load_index()
        spy = self._load_spy()
        if not spy:
            raise RuntimeError("SPY bars unavailable")
        meta = raw.get("meta") or {}
        min_date = str(meta.get("baseDate") or spy[0]["d"])
        max_date = str(meta.get("lastDate") or spy[-1]["d"])
        if as_of is not None:
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(as_of)):
                raise ValueError("as_of must be YYYY-MM-DD")
            if str(as_of) < min_date or str(as_of) > max_date:
                raise ValueError(f"as_of must be between {min_date} and {max_date}")
        eligible = [bar["d"] for bar in spy if bar["d"] <= (as_of or max_date)]
        if not eligible:
            raise ValueError("no trading session on or before as_of")
        session = eligible[-1]
        if session < min_date:
            raise ValueError(f"as_of must be between {min_date} and {max_date}")
        spy = [bar for bar in spy if bar["d"] <= session]
        days, breadth = self._breadth(spy)
        trend = self._trend(spy)
        indexes = self._indexes(raw, session)
        assessment = self._assessment(trend, breadth, indexes)
        history = []
        for day in breadth["history"]:
            history.append({
                "d": day["d"],
                "spy": day.get("spy"),
                "mmUp": day["mm_up"],
                "mmDown": day["mm_down"],
                "up20": round(day["up20_pct"], 2),
                "down20": round(day["down20_pct"], 2),
                "t2108": round(day["t2108"], 2),
                "above50": round(day["above50_pct"], 2),
                "follow3": round(day["follow3_pct"], 2),
            })
        return {
            "asOf": session,
            "requestedAsOf": as_of or max_date,
            "isLatest": session == max_date,
            "range": {"minDate": min_date, "maxDate": max_date},
            "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dataVersion": meta.get("generatedAt"),
            "dataFetchedAt": meta.get("lastFetchAt"),
            "universe": {
                "symbols": len(list(self.industries.bars_dir.glob("*.json")))
                if self.industries.bars_dir.exists() else 0,
                "withData": breadth.get("universe", 0),
                "source": "cached US common-stock bars",
            },
            "trend": trend,
            "breadth": {
                "t2108": round(breadth["current"].get("t2108", 0.0), 2),
                "above10": round(breadth["current"].get("above10_pct", 0.0), 2),
                "above20": round(breadth["current"].get("above20_pct", 0.0), 2),
                "above50": round(breadth["current"].get("above50_pct", 0.0), 2),
                "above200": round(breadth["current"].get("above200_pct", 0.0), 2),
                "up20": round(breadth["current"].get("up20_pct", 0.0), 2),
                "down20": round(breadth["current"].get("down20_pct", 0.0), 2),
                "follow3": round(breadth["current"].get("follow3_pct", 0.0), 2),
                "follow5": round(breadth["current"].get("follow5_pct", 0.0), 2),
                "mmUp": breadth["current"].get("mm_up", 0),
                "mmDown": breadth["current"].get("mm_down", 0),
                "mmNet": breadth["current"].get("mm_up", 0) - breadth["current"].get("mm_down", 0),
                "adv": breadth["current"].get("adv", 0),
                "dec": breadth["current"].get("dec", 0),
                "lastThrust": breadth.get("lastThrust"),
                "upThrustDays10": breadth.get("upThrustDays10", 0),
                "downThrustDays10": breadth.get("downThrustDays10", 0),
                "universe": breadth.get("universe", 0),
            },
            "sectors": indexes,
            "assessment": assessment,
            "history": history,
            "notes": [
                "Market Monitor: stocks moving at least 4% up/down on the day.",
                "20% study: five-day moves of at least +/-20% among liquid stocks.",
                "T2108-style: share of stocks above their 40-day MA.",
                "Follow-through: share of stocks up 3 consecutive sessions.",
            ],
        }

    def snapshot(self, as_of: str | None = None, force: bool = False) -> dict:
        path = self.industries.index_path
        try:
            mtime = path.stat().st_mtime
        except OSError:
            mtime = 0.0
        key = (str(path), mtime, as_of or "")
        with self._lock:
            if not force and key in self._snapshots:
                return self._snapshots[key]
            snapshot = self._build(as_of)
            if len(self._snapshots) >= 12:
                self._snapshots.pop(next(iter(self._snapshots)))
            self._snapshots[key] = snapshot
            self._mtime = mtime
            return snapshot
