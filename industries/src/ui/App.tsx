import { useCallback, useEffect, useMemo, useState } from 'react';
import { TIMEFRAMES, type IndexesResponse, type MaMode, type Timeframe } from '../shared/types.ts';
import { isVisibleIndex } from '../shared/index-filter.ts';
import {
  clearSymbolBarsCache,
  getDataFreshness,
  getIndexes,
  getRefreshStatus,
  startRefresh,
  type DataFreshness,
} from './api.ts';
import { pct, signClass } from './format.ts';
import { sliceRecord } from './chart.ts';
import Tile from './components/Tile.tsx';
import Header, { type SortKey, type View } from './components/Header.tsx';
import DetailDrawer from './components/DetailDrawer.tsx';
import ComparePanel from './components/ComparePanel.tsx';
import DashboardPanel from './components/DashboardPanel.tsx';
import SignalsDashboard, {
  type SignalFamily,
} from './components/SignalsDashboard.tsx';
import WatchlistsDashboard from './components/WatchlistsDashboard.tsx';
import StocksDashboard from './components/StocksDashboard.tsx';
import { isEditableTarget, scrollPageToTop } from './scroll.ts';

function readUrlState(): {
  tf: Timeframe;
  view: View;
  dataset: 'industries' | 'themes';
  signal: SignalFamily;
  heat: boolean;
  ma: MaMode;
  macd: boolean;
  dss: boolean;
  efvr: boolean;
  rt: boolean;
  rs: boolean;
  zvr: boolean;
  guppy: boolean;
  sector: string;
  asOf: string | null;
  selected: string | null;
} {
  if (typeof window === 'undefined') {
    return { tf: '6M', view: 'dashboard', dataset: 'industries', signal: 'rt', heat: false,
      ma: 'trio', macd: true, dss: true, efvr: false, rt: false, rs: false, zvr: false,
      guppy: false, sector: 'Technology', asOf: null, selected: null };
  }
  const params = new URLSearchParams(window.location.search);
  const dataset = params.get('dataset') === 'themes' ? 'themes' : 'industries';
  const tfParam = params.get('tf');
  const tf = TIMEFRAMES.some((t) => t.id === tfParam) ? (tfParam as Timeframe) : '6M';
  const viewParam = params.get('view');
  const view: View = viewParam === 'tiles' ? 'tiles'
    : viewParam === 'compare' ? 'compare'
      : viewParam === 'watchlists' ? 'watchlists'
        : viewParam === 'stocks' ? 'stocks'
        : viewParam === 'signals' || viewParam === 'rt' ? 'signals'
          : 'dashboard';
  const signalParam = params.get('signal');
  const signal: SignalFamily = signalParam === 'roc' || signalParam === 'rs'
    || signalParam === 'macd' || signalParam === 'dss'
    || signalParam === 'squeeze' ? signalParam : 'rt';
  const maParam = params.get('ma');
  const ma: MaMode = maParam === 'guppy' || maParam === 'off' ? maParam : 'trio';
  const sectorRaw = params.get('sector') ?? '';
  const sectorParam = sectorRaw.replace(/-/g, ' ').toLowerCase();
  const sector = sectorParam === 'all' ? 'all'
    : dataset === 'themes'
      ? (sectorRaw || 'all')
      : SECTOR_NAMES.find((name) => name.toLowerCase() === sectorParam) ?? 'Technology';
  const asOfParam = params.get('asof');
  const asOf = asOfParam && /^\d{4}-\d{2}-\d{2}$/.test(asOfParam) ? asOfParam : null;
  return {
    tf,
    view,
    dataset,
    signal,
    heat: params.get('heat') === '1',
    ma,
    macd: params.get('macd') !== '0',
    dss: params.get('dss') !== '0',
    efvr: params.get('efvr') === '1',
    rt: params.get('rt') === '1',
    rs: params.get('rs') === '1',
    zvr: params.get('zvr') === '1',
    guppy: params.get('guppy') === '1' || params.get('rtguppy') === '1',
    sector,
    asOf,
    selected: params.get('index'),
  };
}

const SECTOR_NAMES = [
  'Technology',
  'Healthcare',
  'Financials',
  'Consumer Cyclical',
  'Communication Services',
  'Industrials',
  'Basic Materials',
  'Energy',
];

const initial = readUrlState();
const allowedIndicators = (() => {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('indicators');
  return raw === null ? null : new Set(raw.split(',').filter(Boolean));
})();
const indicatorParam = typeof window !== 'undefined'
  ? new URLSearchParams(window.location.search).get('indicators') : null;
const guppyAllowed = !allowedIndicators
  || allowedIndicators.has('guppy-v1')
  || allowedIndicators.has('guppy-v2');
if (!guppyAllowed) {
  initial.ma = 'trio';
  initial.guppy = false;
}
const embedded = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('embed') === '1';
const canRefresh = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('admin') === '1';
const appClass = `app${embedded ? ' embed' : ''}`;

export default function App() {
  const [data, setData] = useState<IndexesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tf, setTf] = useState<Timeframe>(initial.tf);
  const [sort, setSort] = useState<SortKey>('tf');
  const [query, setQuery] = useState('');
  const [heat, setHeat] = useState(initial.heat);
  const [ma, setMa] = useState<MaMode>(initial.ma);
  const [macd, setMacd] = useState(initial.macd);
  const [dss, setDss] = useState(initial.dss);
  const [efvr, setEfvr] = useState(initial.efvr);
  const [rt, setRt] = useState(initial.rt);
  const [rs, setRs] = useState(initial.rs);
  const [zvr, setZvr] = useState(initial.zvr);
  const [guppy, setGuppy] = useState(initial.guppy);
  const [sector, setSector] = useState(initial.sector);
  const [view, setView] = useState<View>(initial.view);
  const [signal, setSignal] = useState<SignalFamily>(initial.signal);
  const [asOf, setAsOf] = useState<string | null>(initial.asOf);
  const [selected, setSelected] = useState<string | null>(initial.selected);
  const [navOrder, setNavOrder] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dataEpoch, setDataEpoch] = useState(0);
  const [freshness, setFreshness] = useState<DataFreshness | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    try {
      setError(null);
      const next = await getIndexes(initial.dataset);
      setData(next);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }, [initial.dataset]);

  const reloadAfterRefresh = useCallback(async () => {
    clearSymbolBarsCache();
    await load();
    setDataEpoch((value) => value + 1);
    try {
      setFreshness(await getDataFreshness());
    } catch {
      /* freshness is best effort */
    }
  }, [load]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      getDataFreshness()
        .then((next) => { if (active) setFreshness(next); })
        .catch(() => { /* freshness is best effort */ });
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    // The watchlists and stocks views do not read the industry snapshot, and
    // the viewer may deny /api/industries/* for accounts without that section.
    if (readUrlState().view === 'watchlists'
        || readUrlState().view === 'stocks') return;
    void load();
  }, [load]);

  useEffect(() => {
    if (!data || !asOf) return;
    // Keep the picker inside the published window; a date equal to the latest
    // bar is the same as "Latest".
    if (asOf < data.meta.baseDate || asOf >= data.meta.lastDate) {
      setAsOf(null);
    }
  }, [data, asOf]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (tf !== '6M') params.set('tf', tf);
    if (view !== 'dashboard') params.set('view', view);
    if (initial.dataset !== 'industries') params.set('dataset', initial.dataset);
    if (view === 'signals' && signal !== 'rt') params.set('signal', signal);
    if (heat) params.set('heat', '1');
    if (ma !== 'trio') params.set('ma', ma);
    if (!macd) params.set('macd', '0');
    if (!dss) params.set('dss', '0');
    if (efvr) params.set('efvr', '1');
    if (rt) params.set('rt', '1');
    if (rs) params.set('rs', '1');
    if (zvr) params.set('zvr', '1');
    if (guppy) params.set('guppy', '1');
    if (sector !== 'Technology') {
      params.set(
        'sector',
        sector === 'all' ? 'all'
          : initial.dataset === 'themes' ? sector
            : sector.toLowerCase().replace(/\s+/g, '-'),
      );
    }
    if (asOf) params.set('asof', asOf);
    if (selected) params.set('index', selected);
    if (indicatorParam !== null) params.set('indicators', indicatorParam);
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);
  }, [tf, view, signal, heat, ma, macd, dss, efvr, rt, rs, zvr, guppy, sector, asOf, selected, initial.dataset]);

  const refresh = useCallback(async () => {
    if (!window.confirm(
      "Full refresh: download fresh market data for all symbols? "
      + "This re-downloads the full price history and can take several minutes.",
    )) return;
    setRefreshing(true);
    setProgress({ done: 0, total: 0 });
    try {
      await startRefresh();
      for (;;) {
        const status = await getRefreshStatus();
        setProgress({ done: status.done, total: status.total });
        if (!status.running) {
          if (status.error) throw new Error(status.error);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      await reloadAfterRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRefreshing(false);
      setProgress(null);
    }
  }, [reloadAfterRefresh]);

  const visibleIndexes = useMemo(
    () => (data ? data.indexes.filter((record) => (
      isVisibleIndex(record) && (record.dataset ?? 'industries') === initial.dataset
    )) : []),
    [data],
  );

  useEffect(() => {
    if (!data || !selected) return;
    if (!visibleIndexes.some((record) => record.id === selected)) {
      setSelected(null);
    }
  }, [data, selected, visibleIndexes]);

  const sectorIndexes = useMemo(() => {
    return visibleIndexes.filter(
      (record) => sector === 'all' || record.sector === sector,
    );
  }, [visibleIndexes, sector]);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const list = sectorIndexes
      .filter((record) => !q || record.ticker.toLowerCase().includes(q) || record.name.toLowerCase().includes(q))
      .map((record) => ({ record, change: sliceRecord(record, tf).change }));

    switch (sort) {
      case 'chg1d':
        list.sort((a, b) => (b.record.stats.chg1d ?? -Infinity) - (a.record.stats.chg1d ?? -Infinity));
        break;
      case 'ticker':
        list.sort((a, b) => a.record.ticker.localeCompare(b.record.ticker));
        break;
      case 'name':
        list.sort((a, b) => a.record.name.localeCompare(b.record.name));
        break;
      default:
        list.sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity));
    }
    return list;
  }, [data, sectorIndexes, query, sort, tf]);

  const rowIds = useMemo(() => rows.map(({ record }) => record.id), [rows]);
  const sectorIds = useMemo(
    () => sectorIndexes.filter((record) => record.section !== '').map((record) => record.id),
    [sectorIndexes],
  );
  const industryIds = useMemo(
    () => visibleIndexes.filter((record) => record.section !== '').map((record) => record.id),
    [visibleIndexes],
  );

  const openIndex = useCallback(
    (id: string, order?: string[]) => {
      const fallback = view === 'tiles' ? rowIds
        : view === 'compare' ? sectorIds
          : industryIds;
      const next = order?.length ? order : fallback;
      setNavOrder(next.includes(id) ? next : industryIds.includes(id) ? industryIds : [id]);
      setSelected(id);
    },
    [view, rowIds, sectorIds, industryIds],
  );

  const activeNav = useMemo(() => {
    if (!selected) return [];
    if (navOrder.includes(selected)) return navOrder;
    return industryIds.includes(selected) ? industryIds : [];
  }, [selected, navOrder, industryIds]);

  const selectedPosition = selected ? activeNav.indexOf(selected) + 1 : 0;

  const stepChart = useCallback((delta: number) => {
    if (!activeNav.length) return;
    setSelected((current) => {
      if (!current) return current;
      const index = activeNav.indexOf(current);
      if (index < 0) return activeNav[0];
      return activeNav[(index + delta + activeNav.length) % activeNav.length];
    });
  }, [activeNav]);

  const goPrev = useCallback(() => stepChart(-1), [stepChart]);
  const goNext = useCallback(() => stepChart(1), [stepChart]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Home' && !e.ctrlKey && !e.altKey && !e.metaKey
          && !e.shiftKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        scrollPageToTop();
        return;
      }
      if (e.key === 'Escape') {
        setSelected(null);
        return;
      }
      if (!selected || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      const target = e.target;
      if (target instanceof HTMLElement
        && target.closest('input, select, textarea, [contenteditable="true"]')) return;
      if (activeNav.length < 2) return;
      e.preventDefault();
      stepChart(e.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, activeNav, stepChart]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'refresh-data') {
        const requestId = event.data?.requestId;
        // The Watchlists view owns its data and acknowledges from
        // WatchlistsProvider, so let that handler do the reload. Drop the
        // per-symbol cache and remount the dashboard so its charts refetch.
        if (readUrlState().view === 'watchlists') {
          clearSymbolBarsCache();
          setDataEpoch((value) => value + 1);
          return;
        }
        void reloadAfterRefresh().then(
          () => {
            if (!requestId) return;
            window.parent.postMessage(
              { type: 'refresh-ack', requestId, ok: true }, event.origin);
          },
          (err: unknown) => {
            if (!requestId) return;
            window.parent.postMessage({
              type: 'refresh-ack',
              requestId,
              ok: false,
              error: (err as Error)?.message || 'reload failed',
            }, event.origin);
          },
        );
        return;
      }
      if (event.data?.type !== 'scroll-top') return;
      scrollPageToTop();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [reloadAfterRefresh]);

  const summary = useMemo(() => {
    if (!sectorIndexes.length) return null;
    const scored = sectorIndexes.map((record) => ({ record, change: sliceRecord(record, tf).change ?? 0 }));
    const up = scored.filter((s) => s.change > 0).length;
    const sorted = [...scored].sort((a, b) => b.change - a.change);
    return {
      up,
      down: scored.length - up,
      best: sorted[0],
      worst: sorted[sorted.length - 1],
    };
  }, [sectorIndexes, tf]);

  // Watchlists live in this SPA but do not need the industry snapshot, so
  // render them even when the Industries view is not available to this user.
  if (view === 'stocks') {
    return (
      <div className={appClass}>
        <StocksDashboard key={`stocks-${dataEpoch}`} />
      </div>
    );
  }

  if (view === 'watchlists') {
    return (
      <div className={appClass}>
        <WatchlistsDashboard
          key={`watchlists-${dataEpoch}`}
          admin={canRefresh}
        />
      </div>
    );
  }

  if (!data) {
    return (
      <div className={appClass}>
        <div className="boot">
          <div className="boot-card">
            <span className="spinner" />
            <h1>{error ? 'Could not load data' : 'Loading dashboard'}</h1>
            <p>{error ?? 'Reading the local index snapshot…'}</p>
            {error && (
              <button type="button" className="btn" onClick={() => void load()}>
                Retry
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={appClass}>
      <Header
        meta={data.meta}
        freshness={freshness}
        canRefresh={canRefresh && !embedded}
        tf={tf}
        onTf={setTf}
        ma={ma}
        onMa={setMa}
        guppy={guppy}
        onGuppy={setGuppy}
        sectors={Array.from(new Set(data.indexes
          .filter((i) => (i.dataset ?? 'industries') === initial.dataset)
          .map((i) => i.sector)))}
        sector={sector}
        onSector={setSector}
        sort={sort}
        onSort={setSort}
        query={query}
        onQuery={setQuery}
        heat={heat}
        onHeat={setHeat}
        view={view}
        onView={setView}
        refreshing={refreshing}
        progress={progress}
        onRefresh={() => void refresh()}
      />

      <main className="shell" key={`shell-${dataEpoch}`}>
        {error && (
          <div className="error-banner">
            <span>{error}</span>
            <button type="button" className="btn ghost" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {view === 'dashboard' ? (
          <DashboardPanel
            indexes={visibleIndexes}
            tf={tf}
            ma={ma}
            names={data.meta.symbolsWithData}
            onSelect={openIndex}
            onSector={(next) => {
              setSector(next);
              setView('tiles');
            }}
            onOpenSignals={() => {
              setSignal('rt');
              setView('signals');
            }}
          />
        ) : view === 'signals' ? (
          <SignalsDashboard
            indexes={visibleIndexes}
            tf={tf}
            ma={guppy ? 'guppy' : 'trio'}
            signal={signal}
            onSignal={setSignal}
            asOf={asOf}
            minDate={data.meta.baseDate}
            maxDate={data.meta.lastDate}
            onAsOf={setAsOf}
            onSelect={openIndex}
          />
        ) : view === 'tiles' ? (
          rows.length ? (
            <>
              {summary && (
                <div className="summary">
                  <span>
                    <b>{rows.length}</b> indexes
                  </span>
                  <span className="sep" />
                  <span>
                    <span className="up">{summary.up} up</span> · <span className="down">{summary.down} down</span> ·{' '}
                    {tf}
                  </span>
                  <span className="sep" />
                  <span>
                    Leader <b>{summary.best.record.ticker}</b>{' '}
                    <span className={signClass(summary.best.change)}>{pct(summary.best.change)}</span>
                  </span>
                  <span>
                    Laggard <b>{summary.worst.record.ticker}</b>{' '}
                    <span className={signClass(summary.worst.change)}>{pct(summary.worst.change)}</span>
                  </span>
                </div>
              )}
              <div className="grid">
                {rows.map(({ record }, i) => (
                  <Tile
                    key={record.id}
                    record={record}
                    tf={tf}
                    ma={ma}
                    heat={heat}
                    onSelect={(id) => openIndex(id, rowIds)}
                    style={{ animationDelay: `${Math.min(i * 22, 260)}ms` }}
                  />
                ))}
              </div>
            </>
          ) : sectorIndexes.length === 0 ? (
            <div className="empty">
              <p>No {sector === 'all' ? '' : `${sector} `}indexes yet.</p>
              <p className="empty-note">
                Run “Refresh data” to fetch the {sector === 'all' ? 'sector' : sector}{' '}
                watchlist and build the snapshot.
              </p>
            </div>
          ) : (
            <div className="empty">
              <p>No index matches “{query}”.</p>
              <button type="button" className="btn ghost" onClick={() => setQuery('')}>
                Clear filter
              </button>
            </div>
          )
        ) : sectorIndexes.length === 0 ? (
          <div className="empty">
            <p>No {sector === 'all' ? '' : `${sector} `}indexes yet.</p>
            <p className="empty-note">
              Run “Refresh data” to fetch the {sector === 'all' ? 'sector' : sector}{' '}
              watchlist and build the snapshot.
            </p>
          </div>
        ) : (
          <ComparePanel indexes={sectorIndexes} tf={tf} />
        )}

        <footer className="footer">
          <span>
            Synthetic equal-weight indexes built from{' '}
            <code>finviz_Technology.txt</code> + <code>finviz_Healthcare.txt</code> · base 1000 on{' '}
            {data.meta.baseDate} · monthly rebalance · adjusted closes
          </span>
          <span className="footer-right">
            {data.meta.symbolsWithData}/{data.meta.symbolsRequested} symbols · generated{' '}
            {new Date(data.meta.generatedAt).toLocaleString('en-US', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </footer>
      </main>

      {selected && (
        <DetailDrawer
          key={`drawer-${dataEpoch}`}
          id={selected}
          initialTtm={signal === 'squeeze'}
          asOf={asOf}
          tf={tf}
          ma={ma}
          macd={macd}
          onMacd={setMacd}
          dss={dss}
          onDss={setDss}
          efvr={efvr}
          onEfvr={setEfvr}
          rt={rt}
          onRt={setRt}
          rs={rs}
          onRs={setRs}
          zvr={zvr}
          onZvr={setZvr}
          onPrev={goPrev}
          onNext={goNext}
          position={selectedPosition}
          total={activeNav.length}
          onClose={() => setSelected(null)}
        />
      )}

    </div>
  );
}
