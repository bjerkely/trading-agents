import { useEffect, useMemo, useState } from 'react';
import { TIMEFRAMES, type SymbolBarsResponse, type Timeframe } from '../../shared/types.ts';
import { getSymbolBars } from '../api.ts';
import WatchlistChart, {
  type WatchlistIndicators,
} from './WatchlistChart.tsx';
import { TTM_GROUPS, ttmMatches, type TtmState } from '../../shared/ttm-squeeze.ts';

interface StockRow {
  symbol: string;
  sectors?: string[];
  sections?: string[];
  last?: number | null;
  marketCap?: number | null;
  rsRating?: number | null;
  rsiRoc?: number | null;
  ravi?: number | null;
  raviDelta5?: number | null;
  chg1d?: number | null;
  chg1m?: number | null;
  signals?: {
    rt?: Record<string, unknown> | null;
    macd?: Record<string, unknown> | null;
    dss?: Record<string, unknown> | null;
    efvr?: Record<string, unknown> | null;
    avwap?: Record<string, unknown> | null;
    squeeze?: number | null;
    ravi?: Record<string, unknown> | null;
    ttm?: TtmState | null;
  } | null;
}

const PAGE = 20;

type StockSignal = '' | 'rt' | 'roc' | 'ravi' | 'rs' | 'macd' | 'dss' | 'efvr' | 'avwap' | 'sqz';

const SIGNAL_LABELS: Record<Exclude<StockSignal, ''>, string> = {
  rt: 'RT',
  roc: 'ROC',
  ravi: 'RAVI',
  rs: 'RS',
  macd: 'MACD',
  dss: 'DSS',
  efvr: 'EFFvR',
  avwap: 'AVWAP',
  sqz: 'SQZ',
};

const DEFAULT_INDICATORS: WatchlistIndicators = {
  ma: 'trio',
  macd: false,
  dss: false,
  efvr: false,
  rt: false,
  ravi: false,
  rsiRoc: false,
  rs: false,
  zvr: false,
  avwap: false,
  atrPullback: false,
  kst: false,
  kstExtras: true,
};

function initialSignal(): StockSignal {
  if (typeof window === 'undefined') return '';
  const value = new URLSearchParams(window.location.search).get('signal') ?? '';
  return value in SIGNAL_LABELS ? (value as StockSignal) : '';
}

function indicatorsForSignal(signal: StockSignal): WatchlistIndicators {
  return {
    ...DEFAULT_INDICATORS,
    rt: signal === 'rt',
    ttm: signal === 'sqz',
    ravi: signal === 'ravi',
    rsiRoc: signal === 'roc',
    rs: signal === 'rs',
    macd: signal === 'macd',
    dss: signal === 'dss',
    efvr: signal === 'efvr',
    avwap: signal === 'avwap',
  };

}

function matchesSignal(row: StockRow, signal: StockSignal): boolean {
  if (!signal) return true;
  const s = row.signals ?? {};
  if (signal === 'rt') {
    const rt = s.rt ?? {};
    return Boolean(rt.buy || rt.sell || rt.pullback || rt.extreme);
  }
  if (signal === 'roc') return typeof row.rsiRoc === 'number';
  if (signal === 'ravi') {
    const ravi = s.ravi as { value?: number | null } | undefined;
    return typeof ravi?.value === 'number';
  }
  if (signal === 'rs') return typeof row.rsRating === 'number';
  if (signal === 'macd') {
    const m = s.macd ?? {};
    return Boolean(m.bull || m.bear || m.accelerating || m.decelerating);
  }
  if (signal === 'dss') {
    const d = s.dss ?? {};
    return Boolean(d.bull || d.bear || d.overbought || d.oversold);
  }
  if (signal === 'efvr') {
    const e = s.efvr ?? {};
    return Boolean(e.priceRange || e.narrowRange || e.scoreCross || e.hold
      || e.accumulation || e.greatest || e.greenDot || e.redDot
      || e.pocketPivot || e.cvLow || e.scoreSma);
  }
  if (signal === 'avwap') {
    const a = s.avwap ?? {};
    return Boolean(a.insideBand || a.aboveBand || a.belowBand || a.gapAtrAlert);
  }
  if (signal === 'sqz') return TTM_GROUPS.some((group) => ttmMatches(s.ttm, group.key));
  return true;
}

const SIGNAL_ORDER: Array<Exclude<StockSignal, ''>> = [
  'rt', 'roc', 'ravi', 'rs', 'macd', 'dss', 'efvr', 'avwap', 'sqz',
];

export default function StocksDashboard() {
  const params = typeof window === 'undefined'
    ? null : new URLSearchParams(window.location.search);
  const [signal, setSignal] = useState<StockSignal>(() => initialSignal());
  const [stocks, setStocks] = useState<StockRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(params?.get('q') ?? '');
  const [sector, setSector] = useState(params?.get('sector') ?? '');
  const [tf, setTf] = useState<Timeframe>('6M');
  const [indicators, setIndicators] = useState<WatchlistIndicators>(
    () => indicatorsForSignal(initialSignal()));
  const [spyBars, setSpyBars] = useState<SymbolBarsResponse | null>(null);
  const [selected, setSelected] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [detail, setDetail] = useState<StockRow | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/stocks')
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `${res.status}`);
        return body as { stocks?: StockRow[] };
      })
      .then((body) => { if (active) setStocks(body.stocks ?? []); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    getSymbolBars('SPY')
      .then(setSpyBars)
      .catch(() => { /* RS pane stays unavailable */ });
  }, []);

  const sectors = useMemo(
    () => [...new Set(stocks.map((row) => (row.sectors ?? [])[0] ?? '').filter(Boolean))].sort(),
    [stocks],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return stocks
      .filter((row) => {
        if (!matchesSignal(row, signal)) return false;
        const sectorName = (row.sectors ?? [])[0] ?? '';
        if (sector && sectorName !== sector) return false;
        if (!needle) return true;
        const section = (row.sections ?? [])[0] ?? '';
        return `${row.symbol} ${sectorName} ${section}`.toLowerCase().includes(needle);
      })
      .sort((a, b) => {
        if (signal === 'ravi') {
          const ad = typeof a.raviDelta5 === 'number' ? a.raviDelta5 : null;
          const bd = typeof b.raviDelta5 === 'number' ? b.raviDelta5 : null;
          if (ad !== bd) {
            if (ad === null) return 1;
            if (bd === null) return -1;
            return bd - ad;
          }
          const av = typeof a.ravi === 'number' ? a.ravi : null;
          const bv = typeof b.ravi === 'number' ? b.ravi : null;
          if (av !== bv) {
            if (av === null) return 1;
            if (bv === null) return -1;
            return bv - av;
          }
        }
        const ar = typeof a.rsRating === 'number' ? a.rsRating : null;
        const br = typeof b.rsRating === 'number' ? b.rsRating : null;
        if (ar === null && br === null) return a.symbol.localeCompare(b.symbol);
        if (ar === null) return 1;
        if (br === null) return -1;
        if (ar !== br) return br - ar;
        return a.symbol.localeCompare(b.symbol);
      });
  }, [stocks, query, sector, signal]);

  const visible = filtered.slice(0, limit);
  const columns = 2;

  useEffect(() => {
    setLimit(PAGE);
    setSelected(0);
  }, [query, sector]);

  useEffect(() => {
    if (selected >= visible.length) setSelected(Math.max(0, visible.length - 1));
  }, [visible.length, selected]);

  useEffect(() => {
    const node = document.querySelector<HTMLElement>('.stocks-chart-card.selected');
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) return;
      if (detail) {
        if (event.key === 'Escape') setDetail(null);
        return;
      }
      if (!visible.length) return;
      if (event.key === 'Enter') {
        if (visible[selected]) setDetail(visible[selected]);
        return;
      }
      const moves: Record<string, number> = {
        ArrowLeft: -1,
        ArrowRight: 1,
        ArrowUp: -columns,
        ArrowDown: columns,
      };
      const delta = moves[event.key];
      if (delta === undefined) return;
      event.preventDefault();
      setSelected((current) => {
        const next = current + delta;
        if (next < 0 || next >= visible.length) return current;
        return next;
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail, selected, visible]);

  const toggle = (key: keyof Omit<WatchlistIndicators, 'ma'>) => {
    setIndicators((current) => ({ ...current, [key]: !current[key] }));
  };

  const selectedRow = visible[selected] ?? null;
  const signalCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const key of SIGNAL_ORDER) {
      out[key] = stocks.filter((row) => matchesSignal(row, key)).length;
    }
    return out;
  }, [stocks]);

  const chooseSignal = (next: StockSignal) => {
    setSignal(next);
    setIndicators(indicatorsForSignal(next));
    setSelected(0);
    setLimit(PAGE);
  };

  return (
    <div className="stocks-dashboard stocks-dashboard-with-sidebar">
      <aside className="stocks-sidebar" aria-label="Stock signals">
        <button type="button" className={signal === '' ? 'active' : ''}
          onClick={() => chooseSignal('')}>
          <span>All</span>
          <small>{stocks.length}</small>
        </button>
        {SIGNAL_ORDER.map((key) => (
          <button type="button" key={key} className={signal === key ? 'active' : ''}
            onClick={() => chooseSignal(key)}>
            <span>{SIGNAL_LABELS[key]}</span>
            <small>{signalCounts[key] ?? 0}</small>
          </button>
        ))}
      </aside>
      <div className="stocks-main">
      <header className="stocks-dashboard-head">
        <div>
          <div className="sa-eyebrow">Stock universe</div>
          <div className="stocks-title-row">
            <h1>Stocks</h1>
            {signal && (
              <span className="stocks-signal-badge">{SIGNAL_LABELS[signal]}</span>
            )}
          </div>
          <p className="src">
            {filtered.length} stocks · ranked by
            {signal === 'ravi' ? ' 5D warming' : ' RS'} · two charts per row
          </p>
        </div>
        <div className="stocks-dashboard-controls">
          <label>Search
            <input value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder="Symbol or industry" />
          </label>
          <label>Sector
            <select value={sector} onChange={(event) => setSector(event.target.value)}>
              <option value="">All sectors</option>
              {sectors.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>Range
            <select value={tf} onChange={(event) => setTf(event.target.value as Timeframe)}>
              {TIMEFRAMES.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
          </label>
          <button type="button" className="stocks-more"
            onClick={() => setLimit((value) => Math.min(filtered.length, value + PAGE))}
            disabled={limit >= filtered.length}>
            Load more
          </button>
        </div>
      </header>

      <div className="stocks-indicators" role="group" aria-label="Indicator toggles">
        {([
          ['macd', 'MACD'],
          ['dss', 'DSS'],
          ['ttm', 'TTM Squeeze'],
          ['rsiRoc', 'RSI_ROC'],
          ['rs', 'RS'],
        ] as Array<[keyof Omit<WatchlistIndicators, 'ma'>, string]>).map(([key, label]) => (
          <button type="button" key={key} data-indicator={key}
            className={indicators[key] ? 'active' : ''}
            onClick={() => toggle(key)}>{label}</button>
        ))}
      </div>

      {error && <div className="stocks-error">{error}</div>}
      {!error && !stocks.length && <div className="stocks-empty">Loading stock universe…</div>}
      {!error && stocks.length > 0 && !filtered.length && (
        <div className="stocks-empty">No stocks match the filter.</div>
      )}

      <div className="stocks-chart-grid">
        {visible.map((row, index) => (
          <div key={row.symbol}
            className={`stocks-chart-card${index === selected ? ' selected' : ''}`}
            data-symbol={row.symbol}
            onClick={() => setSelected(index)}>
            <WatchlistChart
              symbol={row.symbol}
              name={(row.sections ?? [])[0]}
              tf={tf}
              indicators={indicators}
              display="charts"
              spyBars={spyBars}
            />
          </div>
        ))}
      </div>

      {limit < filtered.length && (
        <div className="stocks-load-more">
          <button type="button" className="stocks-more"
            onClick={() => setLimit((value) => Math.min(filtered.length, value + PAGE))}>
            Load {Math.min(PAGE, filtered.length - limit)} more
          </button>
        </div>
      )}

      {detail && (
        <div className="stocks-detail-backdrop" onClick={() => setDetail(null)}>
          <div className="stocks-detail-box" onClick={(event) => event.stopPropagation()}>
            <header>
              <span>{detail.symbol} · {(detail.sectors ?? [])[0] ?? ''}</span>
              <button type="button" onClick={() => setDetail(null)} aria-label="Close">✕</button>
            </header>
            <WatchlistChart
              symbol={detail.symbol}
              name={(detail.sections ?? [])[0]}
              tf={tf}
              indicators={indicators}
              display="detail"
              spyBars={spyBars}
            />
          </div>
        </div>
      )}

      {selectedRow && (
        <div className="stocks-keyboard-hint">
          ← → ↑ ↓ select · Enter detail · {selected + 1}/{visible.length}
        </div>
      )}
      </div>
    </div>
  );
}
