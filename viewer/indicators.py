"""Indicator math for the viewer's native chart (stdlib only).

All functions return a list aligned with the input series; undefined leading
values are None. Periods come from the decision text (detect_indicators) or
sensible defaults when unstated.
"""

from __future__ import annotations

import math

DEFAULT_PERIODS = {"EMA": 20, "SMA": 50, "RSI": 14, "ATR": 14}


def _sma_at(values: list[float], i: int, n: int) -> float | None:
    if i + 1 < n:
        return None
    return sum(values[i + 1 - n: i + 1]) / n


def sma(values: list[float], n: int) -> list[float | None]:
    return [_sma_at(values, i, n) for i in range(len(values))]


def ema(values: list[float], n: int) -> list[float | None]:
    """Classic EMA: SMA seed over the first n points, then Wilder recursion."""
    out: list[float | None] = [None] * len(values)
    if len(values) < n or n <= 0:
        return out
    seed = sum(values[:n]) / n
    out[n - 1] = seed
    k = 2.0 / (n + 1)
    prev = seed
    for i in range(n, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def rsi(values: list[float], n: int = 14) -> list[float | None]:
    """Wilder RSI; first value after n deltas."""
    out: list[float | None] = [None] * len(values)
    if len(values) < n + 1:
        return out
    gains = losses = 0.0
    for i in range(1, n + 1):
        d = values[i] - values[i - 1]
        gains += max(d, 0.0)
        losses += max(-d, 0.0)
    avg_gain, avg_loss = gains / n, losses / n
    out[n] = 100.0 if avg_loss == 0 else 100 - 100 / (1 + avg_gain / avg_loss)
    for i in range(n + 1, len(values)):
        d = values[i] - values[i - 1]
        avg_gain = (avg_gain * (n - 1) + max(d, 0.0)) / n
        avg_loss = (avg_loss * (n - 1) + max(-d, 0.0)) / n
        out[i] = 100.0 if avg_loss == 0 else 100 - 100 / (1 + avg_gain / avg_loss)
    return out


def ema_stream(values: list[float | None], n: int) -> list[float | None]:
    """EMA over a series that may start with Nones (e.g. MACD line)."""
    out: list[float | None] = [None] * len(values)
    k = 2.0 / (n + 1)
    prev: float | None = None
    for i, v in enumerate(values):
        if v is None:
            continue
        prev = v if prev is None else v * k + prev * (1 - k)
        out[i] = prev
    return out


def macd(values: list[float], fast: int = 12, slow: int = 26, signal: int = 9):
    """(macd_line, signal_line, histogram) aligned to input."""
    ef, es = ema(values, fast), ema(values, slow)
    line = [None if (a is None or b is None) else a - b for a, b in zip(ef, es)]
    sig = ema_stream(line, signal)
    hist = [None if (a is None or b is None) else a - b for a, b in zip(line, sig)]
    return line, sig, hist


def bollinger(values: list[float], n: int = 20, mult: float = 2.0):
    """(middle, upper, lower)."""
    mid = sma(values, n)
    upper: list[float | None] = [None] * len(values)
    lower: list[float | None] = [None] * len(values)
    for i in range(len(values)):
        if mid[i] is None:
            continue
        window = values[i + 1 - n: i + 1]
        var = sum((v - mid[i]) ** 2 for v in window) / n
        sd = math.sqrt(var)
        upper[i] = mid[i] + mult * sd
        lower[i] = mid[i] - mult * sd
    return mid, upper, lower


def true_range(high: list[float], low: list[float], close: list[float]) -> list[float]:
    tr: list[float] = []
    for i in range(len(high)):
        if i == 0:
            tr.append(high[i] - low[i])
        else:
            tr.append(max(high[i] - low[i],
                          abs(high[i] - close[i - 1]),
                          abs(low[i] - close[i - 1])))
    return tr


def atr(high: list[float], low: list[float], close: list[float],
        n: int = 14) -> list[float | None]:
    """Wilder ATR."""
    tr = true_range(high, low, close)
    out: list[float | None] = [None] * len(tr)
    if len(tr) < n:
        return out
    prev = sum(tr[:n]) / n
    out[n - 1] = prev
    for i in range(n, len(tr)):
        prev = (prev * (n - 1) + tr[i]) / n
        out[i] = prev
    return out


def vwap(high: list[float], low: list[float], close: list[float],
         volume: list[float]) -> list[float | None]:
    """Cumulative VWAP from series start (no session reset - daily data)."""
    out: list[float | None] = []
    pv_sum = v_sum = 0.0
    for h, l, c, v in zip(high, low, close, volume):
        if not v:
            out.append(None)
            continue
        pv_sum += (h + l + c) / 3 * v
        v_sum += v
        out.append(pv_sum / v_sum if v_sum else None)
    return out


def series_for(kind: str, candles: dict, period: int | None) -> dict:
    """Compute one indicator series from a candles dict (open/high/low/close/volume)."""
    c = [x for x in (candles.get("close") or []) if x is not None]
    h = candles.get("high") or []
    l = candles.get("low") or []
    v = candles.get("volume") or []
    if kind == "EMA":
        return {"line": ema(c, period or DEFAULT_PERIODS["EMA"])}
    if kind == "SMA":
        return {"line": sma(c, period or DEFAULT_PERIODS["SMA"])}
    if kind == "RSI":
        return {"line": rsi(c, period or 14)}
    if kind == "MACD":
        line, sig, hist = macd(c)
        return {"line": line, "line2": sig, "hist": hist}
    if kind == "BOLL":
        mid, up, lo = bollinger(c)
        return {"line": mid, "line2": up, "line3": lo}
    if kind == "ATR":
        return {"line": atr(h, l, c, period or DEFAULT_PERIODS["ATR"])}
    if kind == "VWAP":
        return {"line": vwap(h, l, c, v)}
    return {}