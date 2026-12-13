# Trading Agents

A self-hosted, multi-user stock research viewer: industry/theme dashboards,
watchlists, a screener, chart markers and a rules-based market read.

## What's included

- **Stocks** — dashboard, 20% Study, ROC, RS, MACD and Pocket Pivot tabs with
  daily/weekly charts.
- **Screener** — universe filters (sector, industry, theme, watchlist, price,
  market cap, 1D–1Y changes, RS, RSI_ROC, EP9), a formula engine and charts.
- **Watchlists** — per-user lists, notes, shared workspaces and read-only
  grants; charts with the core indicators.
- **Industries / Themes** — synthetic equal-weight indexes built from Finviz
  sector and theme watchlists, with breadth, signals and constituents.
- **SA** — rules-based situational awareness: breadth, trend, follow-through,
  sector leadership and risk posture.
- **News** — per-ticker headlines from Yahoo Finance, Finviz, Google Finance
  and Massive (Massive optional), plus the market-wide earnings feed.
- **Runs** — read-only analysis history.
- **Journal** — private daily notes with chart snapshots and drawings.
- **Admin** — accounts, per-account view access and analysis sharing,
  watchlist sharing, Stocks tab visibility, events and system status.

Market data needs **no API key**: the default provider is StockAnalysis with a
Nasdaq fallback (Yahoo and Nasdaq are also selectable in Admin → System).
Charts use daily and weekly bars.

## Requirements

- Python 3.11+
- Node.js 20+ (only for the `industries` data pipeline)

## Quick start

```bash
cp viewer/users.example.json viewer/users.json   # then edit the accounts
```

Build the industry dashboard and its data (network required):

```bash
cd industries
npm ci
npm run build
npm run refresh          # fetches daily bars and rebuilds indexes/signals
cd ..
```

Run the viewer:

```bash
python3 -m viewer --mode multi --port 8777
```

Open <http://127.0.0.1:8777/> and sign in with an account from
`viewer/users.json`.

Single-user mode (no login, local only):

```bash
python3 -m viewer --mode single --root data
```

The data directory is created on first use and is gitignored. Industry data
lives in `industries/data/` and is rebuilt by `npm run refresh`.

## Configuration

- `viewer/users.json` — accounts, roles, quotas, view access and shared
  workspaces. It is gitignored; start from `viewer/users.example.json`.
- `data/market-data.json` — selected price provider. Default: StockAnalysis.
- No environment variables are required. The optional `FINVIZ_IMPORT_DIR`
  points at a folder of Finviz CSV exports to expose as read-only watchlists.

## Tests

```bash
python3 -m unittest discover -s tests
cd industries && npm test
```

## Notes

- Market data is fetched from third-party sites and is subject to their terms;
  do not redistribute provider data.
- Nothing here is investment advice.
- The viewer is designed for a trusted local network. If you expose it, put an
  HTTP gate in front (`--basic-auth user:pass` or a reverse proxy with TLS).

## License

No license is granted by default. See the repository owner before reusing or
redistributing this code.
