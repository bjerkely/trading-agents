"""Resolve what happened after a council call and turn it into calibration.

Outcome maths is deliberately simple and transparent: SPY forward returns over
1/3/5/10 sessions from the cached bars, the run-up/drawdown over the 5-session
horizon, and the leading sector's forward return.  A run only resolves once the
full 5-session horizon exists, so a partial tape never invents a verdict.

The retro prompt is one extra chair-model call; it is stored with the run and
fed into the shared memory block of future councils.
"""

from __future__ import annotations

import json

OUTCOME_VERSION = "sa-outcome-v1"
RETRO_VERSION = "sa-retro-v1"
FORWARD_SESSIONS = (1, 3, 5, 10)
NEUTRAL_BAND_PCT = 1.0


def _pct(start: float, end: float) -> float | None:
    if not start:
        return None
    return round((end / start - 1.0) * 100.0, 3)


def _verdict(stance: str, forward_5d: float) -> tuple[str, str]:
    if stance == "bullish":
        return ("hit" if forward_5d > 0 else "miss"), "up"
    if stance == "bearish":
        return ("hit" if forward_5d < 0 else "miss"), "down"
    flat = abs(forward_5d) <= NEUTRAL_BAND_PCT
    return ("hit" if flat else "miss"), "flat"


def resolve_outcome(snapshot: dict, result: dict, spy_bars: list[dict],
                    index_details: list[dict] | None = None) -> dict | None:
    """Return an outcome dict once the 5-session horizon is available."""
    as_of = str(snapshot.get("asOf") or "")
    if not as_of or not spy_bars:
        return None
    dates = [str(bar.get("d") or "") for bar in spy_bars]
    if as_of not in dates:
        return None
    index = dates.index(as_of)
    closes = []
    for bar in spy_bars:
        try:
            closes.append(float(bar.get("a") if bar.get("a") is not None
                                else bar.get("c")))
        except (TypeError, ValueError):
            closes.append(float("nan"))
    if index >= len(closes):
        return None

    forward: dict[str, float] = {}
    for offset in FORWARD_SESSIONS:
        target = index + offset
        if target >= len(closes):
            continue
        value = _pct(closes[index], closes[target])
        if value is not None:
            forward[str(offset)] = value
    if "5" not in forward:
        return None  # not enough sessions for the 3-5 day horizon

    window = closes[index:index + 6]
    start = closes[index]
    run_up = _pct(start, max(window)) if all(x == x for x in window) else None
    draw_down = _pct(start, min(window)) if all(x == x for x in window) else None

    stance = str((result.get("chair") or {}).get("stance") or "neutral")
    verdict, direction = _verdict(stance, forward["5"])

    sector_out = None
    sectors = (snapshot.get("sectors") or {}).get("sectors") or []
    if sectors and index_details:
        ticker = sectors[0].get("ticker")
        for item in index_details:
            if str(item.get("ticker")) != str(ticker):
                continue
            series = [point for point in (item.get("series") or [])
                      if isinstance(point, list) and len(point) > 1]
            points = {str(point[0]): point[1] for point in series}
            if as_of not in points:
                continue
            target_date = dates[index + 5] if index + 5 < len(dates) else None
            if target_date and target_date in points:
                try:
                    sector_out = {
                        "ticker": ticker,
                        "name": sectors[0].get("name") or ticker,
                        "returnPct": _pct(float(points[as_of]),
                                         float(points[target_date])),
                    }
                except (TypeError, ValueError):
                    sector_out = None
            break

    score = (result.get("chair") or {}).get("score")
    try:
        score_value = int(score)
    except (TypeError, ValueError):
        score_value = None
    score_aligned = None
    if score_value is not None:
        score_aligned = (score_value >= 50) == (forward["5"] > 0)

    return {
        "version": OUTCOME_VERSION,
        "asOf": as_of,
        "horizonSessions": 5,
        "spy": {
            "forward": forward,
            "close": round(start, 4),
            "maxRunUpPct": run_up,
            "maxDrawdownPct": draw_down,
        },
        "sector": sector_out,
        "verdict": verdict,
        "direction": direction,
        "scoreAligned": score_aligned,
    }


RETRO_SYSTEM = """You are reviewing your own past US market call after the fact.
You will see the SA snapshot the council debated, its verdict, and the realized
SPY outcome. Be specific and honest. Do not invent data, and do not rewrite the
original call. This is calibration for future councils, not financial advice.

Return ONLY valid JSON:
{"whatWorked":["..."],"whatMissed":["..."],"lessons":["..."],
"calibration":"one or two sentences on how to adjust the process",
"confidenceAdjustment":0}
confidenceAdjustment is -30..30: how much the council should move confidence
in similar setups, based on this result. lessons must be short, reusable rules."""


def _compact(snapshot: dict) -> dict:
    context = {key: value for key, value in snapshot.items()
               if key != "generatedAt"}
    breadth = dict(context.get("breadth") or {})
    history = breadth.pop("history", [])
    context["breadth"] = breadth
    context["recentHistory"] = history[-10:]
    return context


def retro_messages(snapshot: dict, result: dict, outcome: dict) -> list[dict]:
    chair = result.get("chair") or {}
    councilors = [
        {
            "name": item.get("name"),
            "stance": (item.get("round2") or item.get("round1") or {}).get("stance"),
            "score": (item.get("round2") or item.get("round1") or {}).get("score"),
            "keyPoint": (item.get("round2") or item.get("round1") or {}).get("keyPoint"),
        }
        for item in (result.get("councilors") or [])
    ]
    payload = {
        "snapshot": _compact(snapshot),
        "council": {
            "chair": chair,
            "votes": result.get("votes"),
            "councilors": councilors,
        },
        "realizedOutcome": outcome,
    }
    return [
        {"role": "system", "content": RETRO_SYSTEM},
        {"role": "user", "content": json.dumps(payload, indent=2,
                                               ensure_ascii=False)},
    ]


def normalize_retro(value: dict) -> dict:
    def items(key: str, cap: int) -> list[str]:
        raw = value.get(key)
        if not isinstance(raw, list):
            return []
        return [str(item)[:280] for item in raw][:cap]

    try:
        adjustment = int(round(float(value.get("confidenceAdjustment") or 0)))
    except (TypeError, ValueError):
        adjustment = 0
    return {
        "version": RETRO_VERSION,
        "whatWorked": items("whatWorked", 5),
        "whatMissed": items("whatMissed", 5),
        "lessons": items("lessons", 6),
        "calibration": str(value.get("calibration") or "")[:600],
        "confidenceAdjustment": max(-30, min(30, adjustment)),
    }
