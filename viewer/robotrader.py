"""Forward-only paper trade journal and chronological expectancy research.

No broker orders are sent. OHLC fills are conservative simulations, not ticks.
Only previously observed setups may enter; historical breakouts are missed.
"""

from __future__ import annotations

import copy
import json
import math
import sqlite3
import statistics
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path


RULE_VERSION = "sticky-sqz-v1-half-1r-rest-3r"
DISCOVERY_TRADES = 30
VALIDATION_TRADES = 60
FEATURES = (
    "stickyBuyBars", "squeezeBars", "squeezeIntensity", "slopeRPerBar",
    "anchorSpacingBars", "breakoutClearanceR", "volumeRatio20",
    "score", "scoreWhales", "scoreLargeDots", "scoreObvSpikes",
)
OPEN_STATUSES = ("entered", "partial")
PENDING_STATUSES = ("pending", "waiting_sqz")


def epoch(value) -> float:
    return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def numeric(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) \
        and math.isfinite(value)


def metrics(trades: list[dict]) -> dict:
    closed = [t for t in trades if t.get("status") == "closed"]
    values = [t["netR"] for t in closed]
    count = len(values)
    mean = statistics.mean(values) if count else None
    error = (1.96 * statistics.stdev(values) / math.sqrt(count)
             if count > 1 else None)
    equity = peak = drawdown = 0.0
    for trade in sorted(closed, key=lambda t: (t["exitBar"], t["id"])):
        equity += trade["netR"]
        peak = max(peak, equity)
        drawdown = max(drawdown, peak - equity)
    return {
        "closedTrades": count,
        "expectancyR": mean,
        "grossExpectancyR": statistics.mean(t["grossR"] for t in closed)
        if count else None,
        "approx95IntervalR": [mean - error, mean + error]
        if error is not None else None,
        "winRate": sum(v > 0 for v in values) / count if count else None,
        "maxDrawdownR": drawdown,
        "ambiguousTrades": sum(bool(t.get("ambiguous")) for t in closed),
    }


def matches(trade: dict, rule: dict) -> bool:
    value = trade.get("features", {}).get(rule["feature"])
    if not numeric(value):
        return False
    return value <= rule["threshold"] if rule["operator"] == "<=" \
        else value >= rule["threshold"]


def learn(trades: list[dict], proposal: dict | None, now: str) -> dict:
    """One discovery hypothesis per TF; never retune against validation data.

    The modest sample gates are collection milestones, NOT proof of an edge.
    No proposal automatically changes the baseline or places orders.
    """
    closed = [t for t in trades if t.get("status") == "closed"]
    if proposal is None and len(closed) >= DISCOVERY_TRADES:
        # All outcomes used here were known at proposal time. In-flight entries
        # cannot later leak into the prospective validation cohort.
        baseline = metrics(closed)["expectancyR"]
        best = None
        for feature in FEATURES:
            values = [t["features"].get(feature) for t in closed]
            values = [v for v in values if numeric(v)]
            if len(values) < DISCOVERY_TRADES:
                continue
            threshold = statistics.median(values)
            for operator in ("<=", ">="):
                rule = {"feature": feature, "operator": operator,
                        "threshold": threshold}
                kept = [t for t in closed if matches(t, rule)]
                if len(kept) < 10 or len(closed) - len(kept) < 10:
                    continue
                improvement = metrics(kept)["expectancyR"] - baseline
                if improvement > 0 and (best is None or improvement > best[0]):
                    best = (improvement, rule, kept)
        proposal = {
            "createdAt": now,
            "discoveryIds": [t["id"] for t in closed],
            "discovery": metrics(closed),
            "rule": best[1] if best else None,
            "discoveryFiltered": metrics(best[2]) if best else None,
        }
    if proposal is None:
        return {"status": "collecting", "objective": "net expectancy R/trade",
                "discoveryMinimum": DISCOVERY_TRADES,
                "discoveryCollected": len(closed), "proposal": None}
    proposal = copy.deepcopy(proposal)
    rule = proposal["rule"]
    if rule is None:
        return {"status": "no_candidate", "proposal": proposal,
                "message": "No useful discovery split; baseline unchanged."}
    validation = [t for t in closed
                  if epoch(t["entryObservedAt"]) > epoch(proposal["createdAt"])]
    kept = [t for t in validation if matches(t, rule)]
    rejected = [t for t in validation if not matches(t, rule)]
    enough = len(validation) >= VALIDATION_TRADES \
        and len(kept) >= 30 and len(rejected) >= 10
    filtered = metrics(kept)
    baseline = metrics(validation)
    proposal.update({"validation": baseline, "validationFiltered": filtered,
                     "validationRejected": metrics(rejected),
                     "validationMinimum": VALIDATION_TRADES,
                     "minimumKept": 30, "minimumRejected": 10,
                     "retention": len(kept) / len(validation)
                     if validation else None})
    improvement = filtered["expectancyR"] - baseline["expectancyR"] \
        if kept and validation else None
    comparison_interval = None
    if len(kept) > 1 and len(rejected) > 1:
        weight = len(rejected) / len(validation)
        error = 1.96 * weight * math.sqrt(
            statistics.variance(t["netR"] for t in kept) / len(kept)
            + statistics.variance(t["netR"] for t in rejected) / len(rejected))
        comparison_interval = [improvement - error, improvement + error]
    evidence = "insufficient"
    if enough and comparison_interval:
        evidence = "promising_not_proven" if comparison_interval[0] > 0 \
            and filtered["expectancyR"] > 0 else (
                "not_improved" if comparison_interval[1] <= 0 else "inconclusive")
    proposal.update(improvementR=improvement,
                    approx95ImprovementIntervalR=comparison_interval,
                    evidence=evidence)
    return {
        "status": "review_required" if enough else "validating",
        "objective": "net expectancy R/trade",
        "proposal": proposal,
        "autoPromote": False,
        "message": "Frozen hypothesis; only entries observed after proposal "
        "creation count for validation. Manual review required; no automatic "
        "rule changes. Intervals are approximate and ignore correlated trades.",
    }


class RoboJournal:
    def __init__(self, path: Path, cost_bps: float = 5):
        if not numeric(cost_bps) or cost_bps < 0:
            raise ValueError("RoboTrader cost bps must be finite and nonnegative")
        self.path = Path(path)
        self.cost_bps = cost_bps
        self._observed_intervals: set[str] = set()
        self._resumed_at: dict[str, str] = {}

    @contextmanager
    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30)
        try:
            db.execute("CREATE TABLE IF NOT EXISTS robo_state "
                       "(interval TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _load(db, interval):
        row = db.execute("SELECT payload FROM robo_state WHERE interval = ?",
                         (interval,)).fetchone()
        return json.loads(row[0]) if row else None

    def tracked_symbols(self, interval: str) -> set[str]:
        with self._connect() as db:
            state = self._load(db, interval) or {}
        return {t["symbol"] for t in state.get("trades", [])
                if t["status"] in (*OPEN_STATUSES, *PENDING_STATUSES)}

    @staticmethod
    def _event(trade, kind, bar, now, **details):
        trade["events"].append({"kind": kind, "bar": bar,
                                "observedAt": now, **details})

    def _sell(self, trade, quantity, price, bar, now, reason):
        trade["grossR"] += quantity * (price - trade["entry"]["price"]) \
            / trade["initialRisk"]
        trade["costR"] += quantity * price * trade["costBpsPerSide"] \
            / 10_000 / trade["initialRisk"]
        trade["remaining"] -= quantity
        trade["netR"] = trade["grossR"] - trade["costR"]
        self._event(trade, reason, bar, now, price=price, quantity=quantity)
        if trade["remaining"] == 0:
            trade.update(status="closed", exitBar=bar, closedAt=now)

    def _manage(self, trade, bars, now):
        # If the cache no longer includes the last managed bar, fills during
        # the missing history cannot be inferred. Pause rather than invent P&L.
        if not bars:
            trade["dataGap"] = True
            return
        if epoch(bars[0][0]) > epoch(trade["lastManagedBar"]):
            if not trade.get("dataGap"):
                self._event(trade, "missing_history", bars[0][0], now)
            trade["dataGap"] = True
            return
        trade["dataGap"] = False
        for bar in bars:
            if epoch(bar[0]) <= epoch(trade["lastManagedBar"]):
                continue
            if len(bar) < 5 or not all(numeric(v) and v > 0 for v in bar[1:5]):
                trade["dataGap"] = True
                return
            label, opening, high, low = bar[:4]
            if low > min(opening, bar[4]) or high < max(opening, bar[4]):
                trade["dataGap"] = True
                return
            trade["lastManagedBar"] = label
            entry = trade["entry"]["price"]
            risk = trade["initialRisk"]
            trade["mfeR"] = max(trade["mfeR"], (high - entry) / risk)
            trade["maeR"] = max(trade["maeR"], (entry - low) / risk)
            stop = trade["stop"]
            next_target = trade["target1"] if trade["remaining"] == 1 \
                else trade["target3"]
            # A gap is ordered information. An opening below the stop fills
            # there, not at an imaginary guaranteed stop price.
            if opening <= stop:
                self._sell(trade, trade["remaining"], opening, label, now,
                           "gap_stop")
                break
            if trade["remaining"] == 0.5 and opening >= trade["target3"]:
                self._sell(trade, 0.5, trade["target3"], label, now, "target_3r")
                break
            # An opening above 1R proves that the partial precedes this bar's
            # low. Conservative limit targets receive no favorable gap fill.
            if trade["remaining"] == 1 and opening >= trade["target1"]:
                self._sell(trade, 0.5, trade["target1"], label, now, "target_1r")
                trade.update(status="partial", stop=entry)
                if opening >= trade["target3"]:
                    self._sell(trade, 0.5, trade["target3"], label, now,
                               "target_3r")
                    break
                stop = entry
                next_target = trade["target3"]
            if low <= stop:
                if high >= next_target:
                    trade["ambiguous"] = True
                    self._event(trade, "ambiguous_stop_first", label, now)
                self._sell(trade, trade["remaining"], stop, label, now, "stop")
                break
            if trade["remaining"] == 1 and high >= trade["target1"]:
                self._sell(trade, 0.5, trade["target1"], label, now, "target_1r")
                trade.update(status="partial", stop=entry)
                if low <= entry:
                    trade["ambiguous"] = True
                    self._event(trade, "ambiguous_new_breakeven_stop", label, now)
                    self._sell(trade, 0.5, entry, label, now, "breakeven")
                    break
            if trade["remaining"] == 0.5 and high >= trade["target3"]:
                self._sell(trade, 0.5, trade["target3"], label, now, "target_3r")
                break

    def observe(self, interval: str, snapshots: list[dict],
                bars_by_symbol: dict[str, list], *, fresh: bool,
                now: str | None = None) -> dict:
        now = now or utc_now()
        with self._connect() as db:
            # Multiple HTTP requests/collector processes must never duplicate
            # entries, partial exits, or discovery proposals.
            db.execute("BEGIN IMMEDIATE")
            self._resumed_at.setdefault(interval, now)
            state = self._load(db, interval) or {
                "startedAt": now, "trades": [], "proposal": None}
            trades = state["trades"]
            for trade in trades:
                if trade["status"] in OPEN_STATUSES:
                    self._manage(trade, bars_by_symbol.get(trade["symbol"], []), now)
            by_id = {t["id"]: t for t in trades}
            observed_ids = set()
            for snapshot in snapshots:
                key = f'{interval}:{snapshot["symbol"]}:{snapshot["buyBar"]}'
                observed_ids.add(key)
                previous = by_id.get(key)
                if previous and previous["status"] not in PENDING_STATUSES:
                    continue
                if not fresh or not snapshot.get("current"):
                    continue
                bars = bars_by_symbol.get(snapshot["symbol"], [])
                if len(bars) < 2:
                    continue
                if previous and (epoch(bars[-1][0]) < epoch(previous["lastObservedBar"])
                                 or epoch(now) < epoch(previous["lastObservedAt"])):
                    continue
                signal = snapshot.get("entry")
                can_enter = bool(
                    interval in self._observed_intervals and previous and signal
                    and signal["bar"] == bars[-1][0]
                    and previous["lastObservedBar"] == bars[-2][0]
                    and epoch(previous["barObservedAt"]) < snapshot["barClosedAt"]
                    and epoch(self._resumed_at[interval]) < snapshot["barClosedAt"]
                    and not any(t["symbol"] == snapshot["symbol"]
                                and t["status"] in OPEN_STATUSES for t in trades)
                )
                trade = copy.deepcopy(snapshot)
                trade.update({"id": key, "ruleVersion": RULE_VERSION,
                              "firstObservedAt": previous["firstObservedAt"]
                              if previous else now,
                              "lastObservedAt": now,
                              "barObservedAt": previous["barObservedAt"]
                              if previous and previous["lastObservedBar"] == bars[-1][0]
                              else now,
                              "lastObservedBar": bars[-1][0],
                              "events": previous["events"] if previous else []})
                trade["initialObservation"] = previous["initialObservation"] \
                    if previous else copy.deepcopy({
                        "bar": bars[-1][0], "features": snapshot.get("features"),
                        "line": snapshot.get("line"), "phaseLow": snapshot.get("phaseLow"),
                        "buyBar": snapshot["buyBar"],
                        "squeezeStart": snapshot.get("squeezeStart"),
                    })
                if previous is None:
                    self._event(trade, "setup_observed", bars[-1][0], now)
                # A breakout discovered on the first observation or after a
                # skipped bar is evidence of a missed opportunity, not a fill.
                if signal and not can_enter:
                    trade.update(status="missed", entry=None)
                    self._event(trade, "missed_breakout", signal["bar"], now)
                elif can_enter:
                    price = signal["price"]
                    stop = snapshot.get("phaseLow")
                    if not numeric(stop) or stop <= 0 or stop >= price:
                        trade.update(status="invalid", entry=None)
                    else:
                        risk = price - stop
                        trade.update({
                            "status": "entered", "initialStop": stop,
                            "stop": stop, "initialRisk": risk,
                            "target1": price + risk, "target3": price + 3 * risk,
                            "remaining": 1.0, "grossR": 0.0,
                            "costBpsPerSide": self.cost_bps,
                            "costR": price * self.cost_bps / 10_000 / risk,
                            "entryObservedAt": now, "lastManagedBar": signal["bar"],
                            "mfeR": 0.0, "maeR": 0.0, "ambiguous": False,
                            "dataGap": False,
                        })
                        trade["netR"] = -trade["costR"]
                        self._event(trade, "entry", signal["bar"], now,
                                    price=price, initialStop=stop)
                if previous:
                    trades[trades.index(previous)] = trade
                else:
                    trades.append(trade)
                    by_id[key] = trade
            # An armed setup survives rank changes, but not a terminated BUY
            # phase. Open positions are managed independently of either.
            if fresh:
                for trade in trades:
                    if trade["status"] in PENDING_STATUSES \
                            and trade["id"] not in observed_ids \
                            and bars_by_symbol.get(trade["symbol"]):
                        trade["status"] = "expired"
                        self._event(trade, "phase_ended", None, now)
            research = learn(trades, state["proposal"], now)
            state["proposal"] = research.get("proposal")
            state["lastScanAt"] = now
            db.execute("INSERT INTO robo_state VALUES (?, ?) ON CONFLICT(interval) "
                       "DO UPDATE SET payload=excluded.payload",
                       (interval, json.dumps(state, allow_nan=False)))
        self._observed_intervals.add(interval)
        summary = metrics(trades)
        summary.update({
            "openTrades": sum(t["status"] in OPEN_STATUSES for t in trades),
            "missedSetups": sum(t["status"] == "missed" for t in trades),
            "pendingSetups": sum(t["status"] in PENDING_STATUSES for t in trades),
            "dataGapTrades": sum(bool(t.get("dataGap")) for t in trades),
        })
        active = [t for t in trades if t["status"] in
                  (*OPEN_STATUSES, *PENDING_STATUSES)]
        history = [t for t in trades if t["status"] not in
                   (*OPEN_STATUSES, *PENDING_STATUSES)]
        return {
            "setups": active + history[-100:], "summary": summary,
            "learning": research, "startedAt": state["startedAt"],
            "lastScanAt": now, "ruleVersion": RULE_VERSION,
            "paperOnly": True, "forwardOnly": True,
            "costBpsPerSide": self.cost_bps,
            "executionModel": "Completed-bar close entries; conservative OHLC "
            "stop-first exits; adverse stop gaps fill at open. Costs are an "
            "estimate per side, not broker fills. MFE/MAE use full exit-bar "
            "extrema and are approximate. No automatic rule promotion.",
        }
