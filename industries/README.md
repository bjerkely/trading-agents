# Industry Indexes

> Building something similar? See [SPEC.md](SPEC.md) for a stack-agnostic
> implementation brief, data contracts and the pitfalls that cost us time.

Synthetic equal-weight industry indexes built from Finviz sector watchlists.
The dashboard supports a persisted dark/light appearance; when embedded in the
REA viewer, the viewer header controls the theme for the dashboard.

The app opens on an **Industry Dashboard** (sector cards, Relative Timing
strongest/weakest, new buy/sell, pullback and extreme-momentum lists, industry
heatmap, top/bottom movers), plus a dedicated **Signals** view with seven
indicator tabs:

- **RT** — new buys/sells, pullback, extreme momentum
- **ROC** — Linda `RSI(3)` of `ROC(1)`: Strong (>70), Neutral, Weak (<30)
- **RS** — indexes ranked by the share of constituents rated ≥80 in the 1–99 relative-strength rating
- **Weis** — index Weis-breadth table plus individual stocks in the five Weis wave states, ranked by RS rating
- **MACD** — bullish/bearish crosses, accelerating/decelerating histogram
- **DSS** — bullish/bearish crosses, overbought/oversold
- **Squeeze** — low/mid/high squeeze states

Signal tiles show a price sparkline (trio MAs, optional Guppy toggle) plus the
matching indicator pane, three per row. Every signal list is ordered by the
industry's **average constituent Beta 1Y**, highest first; the tile meta shows
the value. The exception is **ROC**, which is ranked by RSI_ROC inside its three
strength buckets (strongest first in Strong and Neutral, weakest first in Weak).
The ROC tab also shows a compact **Breadth ranking** above the buckets, sorted
by net breadth `(strong − weak) / members`, with a strong/neutral/weak bar plus
each index's strongest and weakest constituent by RSI_ROC.

The **RS** tab is a compact table of industry indexes sorted by the share of
constituents rated **≥80**, with the breadth split, average rating, and the
strongest/weakest constituent by rating. It is a latest-session view.

The **Weis** tab opens with a **Weis breadth** table of industry indexes (share
of members in a large bullish wave, with Bull/Bear/Sticky counts), followed by
**individual stocks** in five states: Developing Large Bullish, Developing Large
Bearish, Completed Large Bullish and Bearish (last 5 sessions, with age), and
Sticky Completed Bullish (last 30 bars). Each stock tile shows a candlestick
chart with the 10/21/55 SMA trio and the Weis wave-volume histogram; the header
**Guppy** button switches the tiles to the 12-EMA set. Clicking a tile opens a
stock analysis drawer with **Guppy, MACD, DSS, RT, RSI_ROC, RS and ZVR** toggles
(MACD/DSS/RT start on, the rest off), the Weis pane directly below price, and a
color-coded per-user watchlist row (six protected defaults plus custom lists)
for adding/removing the ticker across lists. The viewer's **Watchlists** tab
embeds a per-user workspace (max 20 lists) with the same Guppy/Weis/MACD/DSS/
RT/RSI_ROC/RS/ZVR controls and **Charts** (two per row) / **Detail** (one per row)
display modes. Each section also supports removing all of its tickers at once.
Watchlist chips appear in the stock drawer and chart cards; compact colored dots
for the six default lists appear on stock mini-charts and the constituent hover
pop-up. All labels share one per-user state.
Sections are sorted by RS rating (highest first) and capped at the top 18. The
table and stock signals are latest-session only. The constituent hover card also
plots the stock-level Weis histogram beneath price and volume.
Tile and relative-performance views are one click away.

Each tile also shows the signal's **breadth**: how many of the index's
constituents independently satisfy the same condition. For example, a
`Breadth 16/64` badge on a New RT Buy means 16 of that index's 64 members also
crossed their own RT above 1.0 in the last five sessions. Cross-based sections
use the same five-session window as the index scan; state-based sections
(pullback, overbought/oversold, squeeze) count members currently in that state.
Hover the badge for the exact definition.

The Signals view also has an **As of** picker (and `?asof=YYYY-MM-DD`). Scans,
tile charts and the detail drawer use the last session on or before the chosen
date. Breadth is a latest-session snapshot, so it is hidden for past dates; the
drawer labels its constituent table as the current membership snapshot.

- **110 published industry indexes** (112 definitions; groups with fewer than 3 constituents are omitted) + 8 sector aggregates from eight Finviz watchlists
- **2,778 constituents** across eight sectors (no overlap)
- Indexes with fewer than **3 constituents** are omitted from the snapshot and never appear in the dashboard or Signals
- Equal weight, monthly rebalance, base value **1000.00** on the first trading day on/after `2025-10-30`
- **2 years** of computed history (1 year is displayed, the extra year pre-warms the averages)
- EOD data, adjusted closes
- Chart overlays: **10/21/55 SMA by default**, or the 12-line **Guppy** set (price hidden), or none

## Quick start

```bash
npm install
npm run build:watchlist   # parse both watchlists -> config/indexes.json + data/watchlist.json
npm run refresh           # fetch all sectors (first run several minutes) + compute indexes
npm run fetch:sector -- Healthcare   # or pull one sector at a time
npm run dev               # API on :8787, UI on http://localhost:5173
```

Production build:

```bash
npm run build
npm start                 # serves dist/ and the API on http://127.0.0.1:8787
```

## The indexes

| Ticker | Section | Members |
|---|---|---|
| `T-COMM` | Communication Equipment | 25 |
| `T-HARD` | Computer Hardware | 24 |
| `T-CELE` | Consumer Electronics | 4 |
| `T-COMP` | Electronic Components | 29 |
| `T-DIST` | Electronics & Computer Distribution | 7 |
| `T-ITSV` | Information Technology Services | 50 |
| `T-INST` | Scientific & Technical Instruments | 17 |
| `T-SEMQ` | Semiconductor Equipment & Materials | 24 |
| `T-SEMI` | Semiconductors | 54 |
| `T-SWAP` | Software – Application | 128 |
| `T-SWIN` | Software – Infrastructure | 107 |
| `T-SOLR` | Solar | 10 |
| `T-ALL` | All Technology (aggregate) | 479 |

**Healthcare** (`finviz_Healthcare.txt`, 535 tickers):

| Ticker | Section | Members |
|---|---|---|
| `H-BIOT` | Biotechnology | 265 |
| `H-DIAG` | Diagnostics & Research | 32 |
| `H-PHRM` | Drug Manufacturers – General | 16 |
| `H-DRGX` | Drug Manufacturers – Specialty & Generic | 43 |
| `H-HCIT` | Health Information Services | 23 |
| `H-HPLN` | Healthcare Plans | 11 |
| `H-HCFA` | Medical Care Facilities | 36 |
| `H-MDEV` | Medical Devices | 71 |
| `H-MDIS` | Medical Distribution | 5 |
| `H-MINS` | Medical Instruments & Supplies | 33 |
| `H-ALL` | All Healthcare (aggregate) | 535 |

**Other sectors** (industry tickers are generated as `PREFIX-SUFFIX` and stored
in `config/indexes.json`):

| Sector | Prefix | Industries | Members | Aggregate |
|---|---|---:|---:|---|
| Financials | `F-` | 14 | 426 | `F-ALL` |
| Consumer Cyclical | `C-` | 23 | 336 | `C-ALL` |
| Communication Services | `CS-` | 7 | 135 | `CS-ALL` |
| Industrials | `I-` | 24 | 455 | `I-ALL` |
| Basic Materials | `B-` | 14 | 217 | `B-ALL` |
| Energy | `E-` | 8 | 195 | `E-ALL` |

> The committed snapshot contains **118 published indexes** (120 definitions;
> two have fewer than three constituents and are omitted), built from 2,773 of
> 2,778 watchlist symbols. Bars and market caps live in the shared cache outside
> the repository.

Rename tickers, change display names, or drop a section by editing `config/indexes.json`
and re-running `npm run build:index`. The parser preserves your edits and only appends new sections.

## Methodology

Shares-based, like a real fund, rather than chain-linked:

```
at rebalance r:   s_i = (I_r / |M|) / P_i,r
between:          I_t = Σ s_i · P_i,t
```

- **Inception**: first trading day on/after `2024-11-01` (2 years of history).
- **Display base**: `2025-10-30`, rebased to `1000.00`. The published series is the
  full 2-year path scaled by `1000 / level(2025-10-30)`, so returns are unchanged and
  the averages have a year of warm-up behind the visible window.
- **Display base is also a rebalance date** (in addition to month ends). That keeps the
  published 1-year path identical to an index that starts fresh at equal weights on day one.
- **Rebalance**: last trading day of each month, equal weights applied at the close
  *after* the day's P&L, so the level is continuous by construction.
- **Late joiner** (a constituent that IPOs mid-period, e.g. `RZAI`, `CSQR`, `SKHY`):
  enters at the next monthly rebalance. Early history is never rewritten by a stock
  that has only existed for a few weeks.
- **Delisting / halt**: a symbol with no bar for 10 calendar days drops out at the next
  rebalance; missing bars in between are forward-filled at the last close. Sparse names
  (e.g. `SHAZ`, which reports roughly weekly) are held at their last mark between prints.
- **Prices**: provider adjusted close (split/dividend aware).

Derived per index: 1D / 1W / 1M / 3M / 6M / YTD / 1Y returns, annualized volatility,
max drawdown, breadth (% constituents up on the day), and per-constituent contribution
in basis points. Statistics are computed on the **published 1-year window**, not the
2-year warm-up, so the 1Y figure starts exactly at the display base.
Contributions use previous-close weights, so they sum to the index's daily return.

## Moving averages

| Mode | Chart | Default |
|---|---|---|
| `10/21/55` | 3 simple moving averages over the price | ✅ |
| `Guppy` | 12 EMAs — 3, 5, 8, 10, 12, 15 (short) and 30, 35, 40, 45, 50, 60 (long) — **price hidden** | |
| `Off` | price only | |

- Available on every tile and in the detail drawer; the compare view stays MA-free.
- The stock drawer and watchlist charts also have a **Daily / Weekly** interval
  toggle. Weekly bars are Monday-based and include the current partial week.
- In the detail drawer, the header **‹ / ›** buttons or **← / →** move through
  the current list without closing the chart.
- Averages are computed on the full 2-year series and clipped to the visible window,
  so changing timeframe never changes an average's value.
- The drawer shows a legend with the current value of each line.
- Persisted in the URL: `?ma=guppy`, `?ma=off` (the trio is the default and omitted).

The default timeframe is **6M** (`?tf=1W|1M|3M|6M|YTD|1Y`).

The detail drawer also has an independent **MACD(12,26,9)** pane, enabled by
default (`?macd=0` disables it): MACD/signal lines plus a histogram in a second
pane, usable with any MA mode. Histogram bars keep their sign colour, and
intensity shows momentum: **bright = accelerating** (moving away from zero),
**pale = decelerating** (moving toward zero).

A **DSS Bressert** pane is enabled by default from the drawer header or
`?dss=0` to disable it: double-smoothed stochastic **10 / 9 / 5** with
80/20 guides. The reference Pine script in
`../references/Stochastic Double Smoothed.txt` requests 60-minute bars; this port
uses the daily index OHLC because the snapshot is EOD. DSS and MACD can be
enabled independently.

An optional **Relative Timing Core** pane (`RT` toggle, `?rt=1`, off by
default) plots **short-term momentum** (blue) and **long-term momentum**
(orange) as percentages. The background is tinted per bar from RT: green while
RT ≥ 1, red while RT < 1. The RT value itself, squeeze dots and setup alerts
are not plotted. The Pine source is `../references/Relative Timing Core.txt`.

An optional **Relative Strength** pane (`RS` toggle, `?rs=1`, off by default)
plots the index/SPY ratio normalized to 100 at the display base, with a dashed
100 parity line. The source idea is `../references/RS.txt`.

An optional **Zanger Volume Ratio** pane (`ZVR` toggle, `?zvr=1`, off by
default) plots volume as a percentage of the average of the prior 30 sessions.
Bars are coloured by the reference thresholds: **≤60% dry-out** (blue),
**≤85% light** (aqua), **≥150% high** (red), **≥200% extreme** (fuchsia).
The reference script is
`../references/Zanger Volume Ratio V3.txt`. Because the snapshot is EOD, the
dashboard uses daily volume (aggregate constituent volume for an index) instead
of the script's intraday time-of-day slices.

**Guppy v2 alerts** (VCP UP/down, consolidation, flag, bull momentum, UP
pullback and ALL UP) are computed in `src/shared/guppy.ts` during
`npm run build:signals` and stored per symbol in `data/constituent-signals.json`.
The viewer exposes them as a screener alert group; the chart Guppy toggle
remains the visual 12-EMA overlay. See the viewer README for the admin/public
surface controls.

## Constituent links

Every ticker in the drawer's constituent table links to its TradingView chart
(`https://www.tradingview.com/chart/?symbol=AAPL`) in a new tab. Links use the bare
symbol, which TradingView resolves to the primary US listing; a few ADRs can resolve to
a foreign listing (e.g. `SAP` → Xetra). Only the ticker cell is a link, so column sorting
and text selection keep working.

Hovering or focusing a symbol opens a pop-up with the day's weight, market cap,
beta, contribution and returns plus a daily candlestick/volume chart (with a
30-session volume average) and a **Weis wave-volume histogram** for the drawer's
current timeframe. Bars are fetched on demand from the shared cache
(`~/.cache/industries-dashboard/bars/`) through `/api/industries/symbol/:symbol`;
the client caches the last 64 symbols. Missing symbols show an explicit empty
state instead of a blank chart.

With the pop-up open (hovering a ticker) or a ticker link focused, **↑ / ↓**
move to the previous/next constituent and keep the pop-up pinned to the
selected row; the table scrolls as needed and the card stops at the first and
last member.

The constituent table also carries **Mkt Cap**, **Beta 1Y**, **RS**,
**RSI_ROC** and **OBV RSI** columns. Market caps come from Nasdaq's public
screener (one batch request, cached in `data/fundamentals.json`); Beta 1Y is
computed from up to 252 daily adjusted returns versus **SPY**
(`covariance / benchmark variance`); RS is the 1–99 relative-strength rating
(weighted 63/126/189/252 performance vs SPY, rated across the app's universe;
green ≥80, red ≤20); RSI_ROC is the constituent's own `RSI(3)` of `ROC(1)`
(green above 70, red below 30); OBV RSI is `RSI(2)` of `ROC(1)` of `RSI(3)` of
OBV, highlighted yellow above the 90 spike threshold. Missing values are shown
as `—`, and all five columns are sortable.

## Data

Raw bars and the Nasdaq market-cap snapshot are cached **outside the repo** in
`~/.cache/industries-dashboard` (override with `INDUSTRIES_CACHE_DIR`). Every branch/worktree
and viewer account shares this cache; only `data/index.json`, `data/meta.json`
and the watchlist/config stay in the repository.

Primary source is the JSON history endpoint used by stockanalysis.com
(`/api/symbol/s/<SYM>/history?range=5Y&period=Daily`), with Nasdaq's public quote API as a
fallback. Only `1Y` and `5Y` are honoured upstream — `2Y`/`3Y`/`MAX` silently return one
year — so the fetcher requests 5Y and **trims to 2 years** before caching. SPY is
fetched as the benchmark for 1-year beta but is not an index constituent.
Market caps are refreshed once per day from Nasdaq's screener endpoint.
Both are unofficial; the fetcher is polite (6 concurrent, retries with backoff) and every
symbol is cached in `data/bars/<SYMBOL>.json`.

- `npm run refresh` skips symbols already fetched today, so a daily refresh only pays for
  new bars (a few seconds when cached). A changed range/inception invalidates the cache
  automatically via the `version` field in each cache file.
- Each cache file also stores `weekly` bars, aggregated Monday-based from the full 5Y
  provider payload (including the current partial week). Weekly formula variables use the
  `W` prefix in the viewer screener.
- The dashboard's **Refresh data** button always forces a full download
  (`npm run refresh -- --force`); the CLI remains cache-aware.
- A completed refresh exits 0 even when a few delisted/renamed tickers fail;
  those are listed in `data/fetch-report.json`. Add `--strict` when a script
  should treat any symbol failure as a non-zero exit.
- `npm run fetch -- --force` re-downloads everything.
- `data/index.json` is the computed snapshot the API serves; `data/meta.json` holds coverage,
  the last bar date and fetch failures. A stale dataset (>4 days) turns the header chip amber.

Caveat: adjusted closes approximate total return; they are not an exact dividend
reinvestment ledger. Quotes are EOD only, and the dashboard does not place orders.

## Layout

```
config/indexes.json        index definitions (editable)
finviz_Technology.txt      source watchlist (479 names)
finviz_Healthcare.txt      source watchlist (535 names)
finviz_Financials.txt      source watchlist (426 names)
finviz_Consumer_Cyclical.txt       source watchlist (336 names)
finviz_Communication_Services.txt  source watchlist (135 names)
finviz_Industrials.txt     source watchlist (455 names)
finviz_Basic_Materials.txt source watchlist (217 names)
finviz_Energy.txt          source watchlist (195 names)
scripts/
  parse-watchlist.ts       ### sections -> watchlist + config
  fetch-prices.ts          provider + cache + backoff
  build-indexes.ts         index engine -> data/index.json
  refresh.ts               full pipeline
  dev.mjs                  API + Vite together
src/shared/                types, index engine, analytics, indicators (scripts/API/UI)
src/server/index.ts        node:http API + static files
src/ui/chart.ts            visible-window slicing + overlay assembly
src/ui/                    React + lightweight-charts front end
tests/                     index-engine and indicator unit tests
```

### API

| Route | Purpose |
|---|---|
| `GET /api/meta` | coverage, last bar date, fetch failures |
| `GET /api/indexes` | all tiles (series + stats, no constituents) |
| `GET /api/index/:id` | one index with constituents and contributions |
| `GET /api/symbol/:symbol` | cached daily OHLCV for a constituent hover card |
| `POST /api/refresh` | run the pipeline in-process (single flight) |
| `GET /api/refresh/status` | progress for the running refresh |

## Tests

```bash
npm test        # index math: base level, equal weighting, rebalance continuity,
                # late joiners, forward fill, YTD/drawdown, SMA/EMA/Guppy fixtures
npm run typecheck
```

## Daily refresh (optional)

```cron
30 22 * * 1-5  cd /path/to/industries_dashboard && /usr/bin/npm run refresh >> data/refresh.log 2>&1
```

The UI's **Refresh data** button does the same thing through the API and reports progress.
