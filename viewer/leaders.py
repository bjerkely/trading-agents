"""Computed "RT_leaders" and "RS_leaders" watchlists.

Up to three leading stocks from each of the top-RT theme indexes plus the
highest-RT industry indexes, ordered so that indexes in the RT > 1 buy regime
come first. The list is rebuilt from the current snapshot on every request, so
it follows each data refresh.

An optional ``accept`` callback applies the Screener's Global filter before a
stock is ranked, matching the Screener's row semantics.
"""

from __future__ import annotations

LEADERS_THEME_LIMIT = 40
LEADERS_INDUSTRY_LIMIT = 3
LEADERS_PER_INDEX = 3

PCT_KEYS = ("chg1d", "chg1w", "chg1m", "chg3m", "chg6m", "chg1y")


def _number(value) -> float | None:
    return float(value) if isinstance(value, (int, float)) else None


def _rank_key(constituent: dict) -> tuple:
    """RS rating, then RSI_ROC, then 1M change, then symbol."""
    rs = _number(constituent.get("rsRating"))
    rsi = _number(constituent.get("rsiRoc"))
    chg = _number(constituent.get("chg1m"))
    return (
        -(rs if rs is not None else float("-inf")),
        -(rsi if rsi is not None else float("-inf")),
        -(chg if chg is not None else float("-inf")),
        str(constituent.get("symbol") or "").strip().upper(),
    )


def screener_row(symbol: str, constituent: dict) -> dict:
    """Constituent as a Screener-like row: change fields are percent units."""
    row = dict(constituent)
    row["symbol"] = symbol
    for key in PCT_KEYS:
        value = row.get(key)
        if isinstance(value, (int, float)):
            row[key] = value * 100
    return row


def _percentile_map(items: list[tuple[str, float]]) -> dict[str, float]:
    """Percentile rank per symbol (0..1), with average ranks for ties."""
    if not items:
        return {}
    ordered = sorted(items, key=lambda item: (item[1], item[0]))
    count = len(ordered)
    if count == 1:
        return {ordered[0][0]: 0.5}
    out: dict[str, float] = {}
    index = 0
    while index < count:
        end = index
        while end + 1 < count and ordered[end + 1][1] == ordered[index][1]:
            end += 1
        percentile = ((index + end) / 2) / (count - 1)
        for position in range(index, end + 1):
            out[ordered[position][0]] = percentile
        index = end + 1
    return out


MOMENTUM_KEYS = ("chg1m", "chg3m", "chg6m")


def _stock_index_maps(raw: dict):
    """Unique constituents plus each symbol's highest-RT industry/theme."""
    by_symbol: dict[str, dict] = {}
    best_industry: dict[str, dict] = {}
    best_theme: dict[str, dict] = {}
    for detail in raw.get("details") or []:
        rt = _number(detail.get("rt"))
        dataset = str(detail.get("dataset") or "industries")
        meta = {
            "name": str(detail.get("name") or ""),
            "ticker": str(detail.get("ticker") or detail.get("id") or ""),
            "rt": round(rt, 4) if rt is not None else None,
            "dataset": dataset,
        }
        for constituent in detail.get("constituents") or []:
            symbol = str(constituent.get("symbol") or "").strip().upper()
            if not symbol:
                continue
            if symbol not in by_symbol:
                by_symbol[symbol] = constituent
            if rt is None:
                continue
            pool = best_industry if dataset == "industries" else best_theme
            current = pool.get(symbol)
            if current is None or rt > (current.get("rt") or float("-inf")):
                pool[symbol] = dict(meta)
    return by_symbol, best_industry, best_theme


def build_m_watchlist(raw: dict,
                       limit: int = 100,
                       accept=None) -> dict:
    """Top momentum stocks by the average 1M/3M/6M percentile rank.

    Each selected symbol also carries its highest-RT industry index name
    (falling back to the highest-RT theme).
    """
    by_symbol, best_industry, best_theme = _stock_index_maps(raw)

    eligible: list[tuple[str, dict, tuple[float, float, float]]] = []
    for symbol, constituent in by_symbol.items():
        values = tuple(_number(constituent.get(key)) for key in MOMENTUM_KEYS)
        if any(value is None for value in values):
            continue
        eligible.append((symbol, constituent, values))  # type: ignore[arg-type]

    p1 = _percentile_map([(symbol, values[0]) for symbol, _, values in eligible])
    p3 = _percentile_map([(symbol, values[1]) for symbol, _, values in eligible])
    p6 = _percentile_map([(symbol, values[2]) for symbol, _, values in eligible])

    ranked: list[tuple] = []
    for symbol, constituent, _values in eligible:
        score = (p1[symbol] + p3[symbol] + p6[symbol]) / 3
        rs = _number(constituent.get("rsRating"))
        ranked.append((
            -score, -p6[symbol], -p3[symbol], -p1[symbol],
            -(rs if rs is not None else float("-inf")),
            symbol, constituent,
        ))
    ranked.sort(key=lambda item: item[:-1])

    symbols: list[str] = []
    index_names: dict[str, dict] = {}
    for *_sort, symbol, constituent in ranked:
        if len(symbols) >= max(0, limit):
            break
        if accept is not None and not accept(symbol, constituent):
            continue
        symbols.append(symbol)
        meta = best_industry.get(symbol) or best_theme.get(symbol)
        if meta is not None:
            index_names[symbol] = meta

    meta = raw.get("meta") or {}
    return {
        "symbols": symbols,
        "indexNames": index_names,
        "asOf": meta.get("lastDate"),
    }

def build_guppy_watchlist(raw: dict, signals: dict | None,
                           limit: int = 40,
                           accept=None) -> dict:
    """Top Guppy UpTrend stocks ranked by short/long EMA separation."""
    by_symbol, best_industry, best_theme = _stock_index_maps(raw)
    artifact = signals or {}
    states = artifact.get("signals") or {}

    ranked: list[tuple] = []
    for symbol, constituent in by_symbol.items():
        state = states.get(symbol) or {}
        if not state.get("guppyUpTrend"):
            continue
        trend = _number(state.get("guppyTrendPct"))
        fan = _number(state.get("guppyFanPct"))
        rs = _number(constituent.get("rsRating"))
        ranked.append((
            -(trend if trend is not None else float("-inf")),
            -(fan if fan is not None else float("-inf")),
            -(rs if rs is not None else float("-inf")),
            symbol,
            constituent,
        ))
    ranked.sort(key=lambda item: item[:-1])

    symbols: list[str] = []
    index_names: dict[str, dict] = {}
    for *_sort, symbol, constituent in ranked:
        if len(symbols) >= max(0, limit):
            break
        if accept is not None and not accept(symbol, constituent):
            continue
        symbols.append(symbol)
        meta = best_industry.get(symbol) or best_theme.get(symbol)
        if meta is not None:
            index_names[symbol] = meta

    meta = raw.get("meta") or {}
    return {
        "symbols": symbols,
        "indexNames": index_names,
        "asOf": artifact.get("asOf") or meta.get("lastDate"),
    }


def build_rs_watchlist(raw: dict,
                       limit: int = 40,
                       accept=None) -> dict:
    """Top ``limit`` stocks by RS rating, with the Global filter applied first."""
    by_symbol: dict[str, dict] = {}
    for detail in raw.get("details") or []:
        for constituent in detail.get("constituents") or []:
            symbol = str(constituent.get("symbol") or "").strip().upper()
            if not symbol or symbol in by_symbol:
                continue
            if _number(constituent.get("rsRating")) is None:
                continue
            by_symbol[symbol] = constituent

    candidates = list(by_symbol.values())
    candidates.sort(key=_rs_key)

    symbols: list[str] = []
    rs: dict[str, dict] = {}
    for constituent in candidates:
        if len(symbols) >= max(0, limit):
            break
        symbol = str(constituent.get("symbol") or "").strip().upper()
        if accept is not None and not accept(symbol, constituent):
            continue
        symbols.append(symbol)
        rs[symbol] = {
            "rank": len(symbols),
            "value": round(float(constituent.get("rsRating")), 2),
        }

    meta = raw.get("meta") or {}
    return {
        "symbols": symbols,
        "rs": rs,
        "asOf": meta.get("lastDate"),
    }


def _rs_key(constituent: dict) -> tuple:
    """RS rating, then RS score, RSI_ROC, 1M change, then symbol."""
    rs = _number(constituent.get("rsRating"))
    score = _number(constituent.get("rsScore"))
    rsi = _number(constituent.get("rsiRoc"))
    chg = _number(constituent.get("chg1m"))
    return (
        -(rs if rs is not None else float("-inf")),
        -(score if score is not None else float("-inf")),
        -(rsi if rsi is not None else float("-inf")),
        -(chg if chg is not None else float("-inf")),
        str(constituent.get("symbol") or "").strip().upper(),
    )

def build_leaders(raw: dict,
                  theme_limit: int = LEADERS_THEME_LIMIT,
                  industry_limit: int = LEADERS_INDUSTRY_LIMIT,
                  per_index: int = LEADERS_PER_INDEX,
                  accept=None) -> dict:
    """Return ordered ``symbols`` plus per-symbol parent-index metadata."""
    themes: list[tuple[float, dict]] = []
    industries: list[tuple[float, dict]] = []
    for detail in raw.get("details") or []:
        rt = _number(detail.get("rt"))
        if rt is None:
            continue
        dataset = str(detail.get("dataset") or "industries")
        if dataset == "themes":
            themes.append((rt, detail))
        elif dataset == "industries":
            industries.append((rt, detail))

    def by_rt(item: tuple[float, dict]) -> tuple:
        return (-item[0], str(item[1].get("ticker") or ""))

    themes.sort(key=by_rt)
    industries.sort(key=by_rt)
    selected = themes[:max(0, theme_limit)] + industries[:max(0, industry_limit)]
    selected.sort(key=by_rt)

    sources: dict[str, dict] = {}
    symbols: list[str] = []
    for rt, detail in selected:
        candidates = [
            constituent for constituent in detail.get("constituents") or []
            if _number(constituent.get("rsRating")) is not None
        ]
        candidates.sort(key=_rank_key)
        chosen: list[tuple[int, dict, str]] = []
        for constituent in candidates:
            if len(chosen) >= max(0, per_index):
                break
            symbol = str(constituent.get("symbol") or "").strip().upper()
            if not symbol:
                continue
            if accept is not None and not accept(symbol, constituent):
                continue
            chosen.append((len(chosen) + 1, constituent, symbol))
        for rank, constituent, symbol in chosen:
            if symbol in sources:
                continue
            sources[symbol] = {
                "index": str(detail.get("ticker") or detail.get("id") or ""),
                "name": str(detail.get("name") or ""),
                "dataset": str(detail.get("dataset") or "industries"),
                "rt": round(rt, 4),
                "rank": rank,
            }
            symbols.append(symbol)

    meta = raw.get("meta") or {}
    return {
        "symbols": symbols,
        "sources": sources,
        "asOf": meta.get("lastDate"),
    }
