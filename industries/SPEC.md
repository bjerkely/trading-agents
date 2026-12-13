# SPEC — Industry Indexes

A stack-agnostic implementation brief for rebuilding this project elsewhere.
It documents the contracts, the maths, the invariants and the mistakes that cost
real debugging time. The reference implementation is TypeScript (Node 24, React +
Vite + lightweight-charts), but §12 explains how to port it.

---

## 1. Purpose and non-goals

**Goal.** Turn a sector watchlist (`###Industry,TICK,TICK,…`) into a set of
*synthetic, equal-weight industry indexes* that behave like funds — ticker, level,
daily NAV, returns, volatility, breadth, constituent attribution — and display them
in a dense grid of tile charts with a drill-down view.

**Non-goals.** No live quotes, no order routing, no fund accounting, no real
corporate-action ledger, no intraday data. Everything is end-of-day and local.

The output is a research tool, not an investable product. Any ticker shown
(`SEMI`, `SWAP`, …) is synthetic and does not exist on an exchange.

---

## 2. Input contract

### 2.1 Watchlist file

```
###Communication Equipment,AAPL,ADTN,CIEN,CSCO
###Semiconductors,AMD,AVGO,INTC,NVDA
###Software - Application,ADBE,CRM,NOW
```

- Sections are delimited by `###`; the first token is the industry name, the rest
  are tickers. The whole file may be one line or many — split on `###` then on
  `[,\n\r\t]`.
- Validate each ticker: `^[A-Z][A-Z0-9.-]{0,9}$`. Drop invalid tokens with a warning.
- De-duplicate within a section, and report any symbol that appears in two sections
  (the reference dataset has none, but a re-implementation should not assume that).

### 2.2 Index config (`config/indexes.json`)

```json
{
  "generatedAt": "2026-10-31T…",
  "baseDate": "2025-10-30",
  "indexes": [
    { "id": "semiconductors", "ticker": "SEMI", "name": "Semiconductors", "section": "Semiconductors" },
    { "id": "all-technology", "ticker": "ALLT", "name": "All Technology", "section": "", "aggregate": true }
  ]
}
```

Rules:

- One index per section, plus one aggregate over the union of all tickers.
- The parser **preserves existing entries** (so user renames survive) and only
  appends sections that are new. Missing sections are reported, not deleted.
- `id` is a slug of the section name; `ticker` is a short 3–5 character label.

### 2.3 Parameters

| Constant | Reference value | Meaning |
|---|---|---|
| `INCEPTION_DATE` | `2024-11-01` | first computed bar (warm-up for averages) |
| `BASE_DATE` | `2025-10-30` | display base; rebased to 1000.00 |
| `RANGE` | `5Y` | provider request range, trimmed to inception |
| base level | `1000` | level at `BASE_DATE` |
| rebalance | monthly | last trading day of each month, at the close |
| lookback tolerance | 10 calendar days | still-listed check for eligibility |

---

## 3. Output artifacts

Compact arrays keep the payload small; adapt freely, but keep the semantics.

```
data/watchlist.json
  { generatedAt, source, sections: [{ name, tickers[] }], totalTickers, uniqueTickers, warnings[] }

data/bars/<SYMBOL>.json
  { symbol, provider, fetchedAt, version, bars: [[date, o, h, l, c, adjClose, volume], …] }

data/index.json
  { meta, details: [IndexRecord, …] }

data/meta.json
  { generatedAt, baseDate, inceptionDate, lastDate, tradingDays,
    symbolsRequested, symbolsWithData, missingSymbols[], fetchFailures[],
    lastFetchAt, indexes: [{ id, ticker, name, count }] }

data/fetch-report.json
  { fetchedAt, requested, succeeded, skipped, failed[], lastDate, durationMs }
```

`IndexRecord`:

```ts
{
  id, ticker, name, section, count,
  inceptionDate,          // first date in series
  displayFrom,            // first published date (= baseDate)
  baseDate, lastDate,     // detail only
  series: [[date, level, open, high, low], …],
  stats: {
    chg1d, chg1w, chg1m, chg3m, chg6m, ytd, chg1y, chgSinceBase,
    vol1y, maxDrawdown, breadth
  },
  constituents: [{
    symbol, weight, last, chg1d, chg1m, contribution   // contribution in basis points
  }]
}
```

Levels, `open/high/low` and weights are rounded to 4–6 decimals; ratios must not be
recomputed from rounded values in ways that change results.

---

## 4. Index engine

Pure functions over `Map<symbol, Bar[]>` and a global trading calendar (union of all
bar dates, ascending).

### 4.1 Model

Shares-based, like a real fund — not chain-linked:

```
at a rebalance r:   s_i = (I_r / |M|) / P_i,r
between rebalances: I_t = Σ_{i∈M} s_i · P_i,t
```

`P` is the **adjusted close**. `M` is the eligible member set at `r`.

### 4.2 Loop order — this matters

```ts
for (const date of calendar) {
  if (date < baseDate) continue;

  // capture previous close state for attribution
  prevShares = copy(shares); prevPrices = copy(prices); prevLevel = level;

  // advance each symbol's pointer, remember today's bar
  for (const s of symbols) {
    while (bars[s][i].d <= date) {
      if (bars[s][i].d === date) today.set(s, bars[s][i]);
      prices.set(s, bars[s][i].adj);          // forward-fills halted names
      i++;
    }
  }

  // 1) MARK TO MARKET with the shares that were in force during the day
  level = Σ shares_i · prices_i            // (first day: level = BASE_LEVEL)
  series.push({ date, v: level, o, h, l })  // OHLC aggregated from member bars

  // 2) REBALANCE AT THE CLOSE (after the day's P&L)
  if (isFirst || isRebalance) {
    eligible = symbols.filter(s =>
      firstBar(s) <= date && lastBar(s) >= date - 10 days);
    shares = eligible.map(s => level / eligible.length / price(s));
  }
}
```

**Rebalancing before marking to market absorbs the day's return.** That was a real
bug: a +10% day on a rebalance date produced a flat index. Step 1 must complete
before step 2.

### 4.3 Rules

- **Eligibility**: `firstBar <= date` (already trading) **and**
  `lastBar >= date − 10 calendar days` (still listed). Never compare absolute date
  distance — that makes every historical symbol look delisted.
- **Late IPO** (e.g. `RZAI`, `CSQR`, `SKHY`): joins at the next scheduled rebalance.
  Never retroactively add it to history.
- **Removal / delisting**: drops out at the next rebalance; weight is redistributed
  by the equal-weight reset.
- **Missing bar** (halt, sparse print): forward-fill the last close. Document that
  this produces stale marks for thinly traded names (see §11).
- **Calendar**: union of all bar dates. A symbol with no bar on a date is
  forward-filled, not skipped.

### 4.4 Warm-up, display base and rebasing

The published series is one year of a two-year computation:

```
inception      2024-11-01   →  build the index from here at 1000 (internal)
display base   2025-10-30   →  published level must be exactly 1000.00
published(t)   =  internal(t) × (1000 / internal(displayBase))
```

Three requirements:

1. **Force a rebalance on the display base** (in addition to month ends). Without
   it, weights at the base are one month drifted and every published return shifts.
2. **Rebase the whole series** by the factor above; returns are unchanged.
3. **Stats must use the published window**, not the internal series — see §5.

### 4.5 Invariants (assert these)

| Invariant | Expected |
|---|---|
| level at display base | `=== 1000.00` |
| level continuity across a rebalance | `|Δ| < 1e-9` |
| Σ constituent weights | `1.0` (rounding tolerance ~1e-4) |
| Σ contributions (bps) | index 1D return (≤ 1 bp drift) |
| first published date | `=== displayFrom` |
| series length | ≈ 500 points for a 2-year window, 252 displayed |

---

## 5. Statistics

All on the **published window** (from `displayFrom`), in trading sessions:

```
chg1d  = I_t / I_{t−1} − 1
chg1w  = I_t / I_{t−5} − 1
chg1m  = I_t / I_{t−21} − 1
chg3m  = I_t / I_{t−63} − 1
chg6m  = I_t / I_{t−126} − 1
chg1y  = I_t / I_{t−252} − 1      // clamp the index at 0 → equals the base
ytd    = I_t / I(last close of prior calendar year) − 1
vol1y  = stdev(ln(I_t / I_{t−1}), last 252) × √252
maxDD  = min over t of (I_t / runningPeak_t − 1)
breadth        = count(chg1d_i > 0) / count(members)
contribution_i = (prevShares_i · prevPrice_i / prevLevel) · chg1d_i     // ×10,000 → bps
```

- **Clamp the 1Y lookback to the first published point.** Computing 252 sessions back
  on the 500-point series reaches *before* the display base and was off by 0.4–4.4pp.
- **Breadth**: equal count, not weighted. A constituent at exactly `0.00%` is *not*
  an advancer, so the UI's "down" count is really "not up". Store the up-count if you
  want exact integer labels instead of `round(breadth × N)`.
- **Contributions** use previous-close weights, which is why they reconcile with the
  index's daily return.
- **Sparse symbols** produce stale `chg1d`, which still counts toward breadth.

---

## 6. Indicators

Overlays are computed on the **full series** and then clipped to the visible window,
so switching 1M ↔ 1Y never changes an average's value.

```
SMA(n):  out[i] = mean(v[i−n+1 … i])            for i ≥ n−1, else null
EMA(n):  seed = mean(v[0 … n−1]) at index n−1
         k = 2/(n+1);  out[i] = v[i]·k + out[i−1]·(1−k)
```

| Mode | Set | Behaviour |
|---|---|---|
| `trio` (default) | SMA 10, 21, 55 | price + 3 lines |
| `guppy` | EMA 3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60 | **price hidden**, 12 lines only |
| `off` | none | price only |

Colours: `MA10 #f2b544`, `MA21 #5b8cff`, `MA55 #a855f7`; Guppy short green→amber,
long blue→magenta. Averages apply to tiles and the detail drawer; the multi-index
compare view stays MA-free.

Two years of data are required: with 55/60-period averages, a one-year dataset leaves
the left third of the chart empty.

---

## 7. Data provider adapter

```ts
interface Provider {
  name: string;
  fetchHistory(symbol: string): Promise<Bar[]>;   // ascending, adjusted close
}
```

Reference implementation (validated, unofficial):

| Provider | Endpoint | Notes |
|---|---|---|
| stockanalysis | `https://stockanalysis.com/api/symbol/s/{SYM}/history?range=5Y&period=Daily` | JSON `{ data: [{ t, o, h, l, c, a, v }] }`, newest-first |
| nasdaq (fallback) | `https://api.nasdaq.com/api/quote/{SYM}/historical?assetclass=stocks&fromdate=…&limit=9999` | close-only, slower |

Operational rules:

- **Only `1Y` and `5Y` are honoured upstream**; `2Y`, `3Y`, `10Y`, `MAX` silently
  return one year. Fetch 5Y, then **trim to `INCEPTION_DATE`** before caching.
- Concurrency 6, 3 retries with exponential backoff + jitter, 20 s timeout.
- Cache key includes a **version string** (`${RANGE}:${INCEPTION_DATE}`). Without it
  a range/inception change silently reuses stale bars.
- Skip a symbol when its cache was fetched on the current UTC date; otherwise refetch
  the whole range (the endpoint does not support incremental windows cheaply).
- Record failures in `fetch-report.json`; never abort the run for one symbol.
- A symbol with fewer than 2 bars after trimming is a failure with a clear reason.

---

## 8. API

Single process, no framework required.

| Route | Method | Returns |
|---|---|---|
| `/api/meta` | GET | `Meta` |
| `/api/indexes` | GET | `{ meta, indexes: IndexRecord[] }` (constituents stripped) |
| `/api/index/:id` | GET | `IndexDetail` (accepts `id` or ticker, case-insensitive) |
| `/api/refresh` | POST | `202` + current refresh state (single-flight) |
| `/api/refresh/status` | GET | `{ running, startedAt, finishedAt, done, total, error }` |
| `/api/health` | GET | `{ ok, uptime }` |

- Refresh runs the same pipeline as the CLI (`parse → fetch → build`) in-process and
  reports `done/total` progress; concurrent calls return the running state.
- Serve the built SPA from `dist/` with an `index.html` fallback; `Cache-Control:
  no-store` for API responses.
- A missing snapshot returns `503 { error: "No data yet. Run: npm run refresh" }`.

---

## 9. UI

### 9.1 Grid (home)

Responsive `repeat(auto-fill, minmax(272px, 1fr))`, one tile per index:

```
TICKER                       +12.34%     ← period pill (colour by sign)
Industry name
1,234.56            24 names            ← level, member count
[sparkline: area or 3 MA lines or 12 Guppy lines]
1D  +1.20%   1M  +4.5%   YTD  +28%   BREADTH 62%
```

Header controls: view (`Tiles | Compare`), timeframe (`1W 1M 3M 6M YTD 1Y`), averages
(`10/21/55 | Guppy | Off`), sort (`period | 1D | ticker | name`), filter, heat tint.
Above the grid: a summary strip — `N indexes · up/down · leader/laggard`.
Data date chip turns amber when the last bar is more than 4 days old.

### 9.2 Detail drawer

Right-side panel (min(640px, 100vw)) with:

- candlestick chart (+ MA lines, or Guppy with candles hidden) and MA legend chips;
- 9 stat cells (1D, 1W, 1M, 3M, YTD, 1Y, vol, max DD, breadth);
- breadth bar with up/down counts;
- sortable constituent table: symbol, weight, last, 1D, 1M, 1D contribution (bps);
- each symbol links to `https://www.tradingview.com/chart/?symbol=<SYM>` in a new tab
  (`target="_blank" rel="noopener noreferrer"`), with an `↗` affordance on hover.

### 9.3 Compare

All indexes rebased to 100 at the window start, one line each, toggleable legend.
No averages here.

### 9.4 URL state

`?tf=1Y`, `?view=compare`, `?heat=1`, `?ma=guppy`, `?index=semiconductors`.
Defaults are omitted from the URL; state is written with `history.replaceState`.

### 9.5 Theme tokens (dark)

```
bg #08090c · panel #10141b · panel-2 #151a23 · border #232a36
text #e9ecf4 · dim #97a1b4 · faint #6b7488
up #2fbf71 · down #ef4d5a · accent #5b8cff
mono font, tabular numerals, radius 12px, 14px gutters
```

Breakpoints: 860px (single-column controls, search full width), 560px (header stacks,
drawer full width, 2-column stat grid). Respect `prefers-reduced-motion`.

---

## 10. Reference implementation facts

TypeScript, Node 24.22.2, `type: module`.

| Dependency | Role |
|---|---|
| `react`, `react-dom` | UI |
| `lightweight-charts` v5 | canvas charts (`addSeries(AreaSeries/LineSeries/CandlestickSeries)`) |
| `vite`, `@vitejs/plugin-react` | build/dev server |
| `tsx` | run `.ts` scripts and the API without a build step |

| Script | Does |
|---|---|
| `npm run build:watchlist` | parse watchlist → config + `watchlist.json` |
| `npm run fetch` | bars only (`-- --force` re-downloads) |
| `npm run build:index` | bars → `index.json` + `meta.json` |
| `npm run refresh` | parse + fetch + build |
| `npm run dev` | API on `:8787`, Vite on `:5173` (proxying `/api`) |
| `npm run build` | typecheck + production bundle |
| `npm start` | serve `dist/` + API on `:8787` |
| `npm test` | `node --test` over `tests/*.test.ts` |

Reference results for the shipped dataset (12 sections, 479 tickers, 13 indexes):

- coverage `479/479`, `0` failures; cold refresh ≈ 19 s, warm ≈ 1 s
- 500 points per index (`2024-11-01 … 2026-10-30`), 252 published sessions
- level at `2025-10-30` = `1000.00` for all 13; weights sum to `1.000000`
- SEMQ `MA10/21/55` at the last bar = `1,755.57 / 1,928.61 / 2,004.07` (used as a fixture)
- 18 unit assertions across the engine, analytics and indicators

---

## 11. Pitfalls (symptom → cause → fix)

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | Rebalance-day return vanishes; +10% day shows flat | shares reset before marking to market | mark to market first, rebalance at the close |
| 2 | Every symbol looks delisted on historical dates; empty series | eligibility used `abs(last − date) ≤ 10d` | use `last ≥ date − 10d` (one-sided) |
| 3 | 1Y returns drift 0.4–4.4pp after adding warm-up | stats computed on the 2Y series, so `−252` crossed the base | compute stats on the published window |
| 4 | Stale data after changing range/inception | cache skipped by date only | include `${RANGE}:${INCEPTION_DATE}` in the cache version |
| 5 | Breadth and daily moves look stale for a few names | sparse/ halted tickers report weekly prints | document it; optionally exclude names stale > 5 days |
| 6 | TradingView opens a German listing for `SAP` | bare symbol resolved to the primary global listing | prefix `NASDAQ:`/`NYSE:` from exchange metadata |
| 7 | Drawer says "89 down" including unchanged names | "down" computed as `count − up` | store up/flat/down counts explicitly |

Also worth testing early: provider range fallbacks (`2Y` returning 1Y), an empty
watchlist section, duplicate tickers, and a symbol whose first bar is exactly on a
rebalance date.

---

## 12. Porting notes

**Pure-function core** — translate directly, no framework knowledge needed:

| Module | Functions |
|---|---|
| index engine | `buildIndex(input) → { series, shares, prices, prev*, level, rebalances }` |
| analytics | `changeOver`, `ytdChange`, `annualizedVol`, `maxDrawdown`, `sliceWindow` |
| indicators | `sma`, `ema`, `average`, `specsFor(mode)` |
| chart data | `visiblePoints`, `sliceRecord`, `buildChart(record, tf, mode)` |
| links | `tradingViewUrl(symbol)` |

**What to swap for another sector / project**

1. Watchlist file and its parser (§2.1). Keep the `###Section,…` shape or adapt the
   splitter; the rest is independent.
2. `TICKER_FOR_SECTION` map and `config/indexes.json` seeding.
3. `INCEPTION_DATE` / `BASE_DATE`: keep them one year apart if averages are wanted,
   or set them equal for a single-year warm-up-free index.
4. Provider module (§7). Keep the adapter interface and the cache-version rule.
5. Calendar/currency assumptions: the reference assumes a single US session calendar
   and USD. Multi-market baskets need per-symbol calendars and FX handling — out of scope.

**Verification order for a re-implementation**

1. Parser: section count, ticker count, no duplicates.
2. Fetch: 100% coverage or an explicit failure list; cache re-run is fast.
3. Engine: base level exactly 1000; rebalance continuity; late-joiner behaviour.
4. Stats: contributions reconcile to the daily return; 1Y equals base-anchored return.
5. API: `/api/indexes` and `/api/index/:id` shapes; refresh progress.
6. UI: default trio on tiles + drawer, Guppy hides price, Off shows price only.
7. End-to-end: screenshot the three modes, confirm zero console errors.

If your numbers disagree with the reference, check §11 items 1–3 first; those account
for almost every discrepancy we hit.
