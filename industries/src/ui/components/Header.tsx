import type { Meta, MaMode, Timeframe } from '../../shared/types.ts';
import { TIMEFRAMES } from '../../shared/types.ts';
import { shortDate } from '../format.ts';
import { useTheme } from '../theme.tsx';
import type { DataFreshness } from '../api.ts';

export type SortKey = 'tf' | 'chg1d' | 'ticker' | 'name';
export type View = 'dashboard' | 'signals' | 'tiles' | 'compare' | 'watchlists' | 'stocks';

interface Props {
  meta: Meta;
  freshness: DataFreshness | null;
  canRefresh: boolean;
  tf: Timeframe;
  onTf: (tf: Timeframe) => void;
  ma: MaMode;
  onMa: (ma: MaMode) => void;
  guppy: boolean;
  onGuppy: (on: boolean) => void;
  sectors: string[];
  sector: string;
  onSector: (sector: string) => void;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  query: string;
  onQuery: (query: string) => void;
  heat: boolean;
  onHeat: (heat: boolean) => void;
  view: View;
  onView: (view: View) => void;
  refreshing: boolean;
  progress: { done: number; total: number } | null;
  onRefresh: () => void;
}

function freshnessTime(value: string | null | undefined): string {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '?';
  return date.toLocaleString([], {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

export default function Header({
  meta,
  freshness,
  canRefresh,
  tf,
  onTf,
  ma,
  onMa,
  guppy,
  onGuppy,
  sectors,
  sector,
  onSector,
  sort,
  onSort,
  query,
  onQuery,
  heat,
  onHeat,
  view,
  onView,
  refreshing,
  progress,
  onRefresh,
}: Props) {
  const { theme, toggle } = useTheme();
  const ageDays = Math.round((Date.now() - Date.parse(`${meta.lastDate}T20:00:00Z`)) / 86_400_000);
  const stale = ageDays > 4;
  const staleSession = Boolean(
    freshness?.latestSession && meta.lastDate < freshness.latestSession,
  );
  const staleVersion = Boolean(
    freshness?.latestFetchedAt
      && meta.generatedAt
      && Date.parse(meta.generatedAt) < Date.parse(freshness.latestFetchedAt),
  );
  const staleData = staleSession || staleVersion;
  const staleText = staleSession
    ? `STALE · ${meta.lastDate} · latest ${freshness?.latestSession}`
    : `STALE · loaded ${freshnessTime(meta.generatedAt)} · latest ${
      freshnessTime(freshness?.latestFetchedAt)}`;

  return (
    <header className="header">
      <div className="header-top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18">
              <rect x="3" y="4" width="7" height="7" rx="1.5" />
              <rect x="14" y="4" width="7" height="7" rx="1.5" opacity="0.55" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" opacity="0.55" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
          </span>
          <div className="brand-text">
            <h1>Industry Indexes</h1>
            <p>
              {sectors.length} sectors · {meta.indexes.length} synthetic indexes ·{' '}
              {meta.symbolsWithData} names · base 1000 on {shortDate(meta.baseDate)}
            </p>
          </div>
        </div>

        <div className="header-right">
          <button
            type="button"
            className="btn theme-toggle"
            onClick={toggle}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? '☀ Light' : '☾ Dark'}
          </button>
          <span className={`data-chip${stale ? ' stale' : ''}`} title={`Last bar: ${meta.lastDate}`}>
            <span className="dot" />
            EOD {shortDate(meta.lastDate)}
          </span>
          {staleData && (
            <span className="freshness-badge"
              title="This tab is showing older data than the latest fetch. Run Refresh data.">
              {staleText}
            </span>
          )}
          {canRefresh && (
            <button type="button" className="btn" onClick={onRefresh} disabled={refreshing}
              title="Force a full download of fresh market data">
              {refreshing
                ? progress && progress.total > 0
                  ? `Refreshing ${progress.done}/${progress.total}`
                  : 'Refreshing…'
                : 'Refresh data'}
            </button>
          )}
        </div>
      </div>

      <div className="controls">
        {sectors.length > 1 && view !== 'dashboard' && view !== 'signals' && (
          <div className="sector-tabs" role="tablist" aria-label="Sector">
            <button
              type="button"
              role="tab"
              aria-selected={sector === 'all'}
              className={`sector-tab${sector === 'all' ? ' active' : ''}`}
              onClick={() => onSector('all')}
            >
              All
            </button>
            {sectors.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={sector === name}
                className={`sector-tab${sector === name ? ' active' : ''}`}
                onClick={() => onSector(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}

        <div className="seg" role="tablist" aria-label="View">
          <button
            type="button"
            className={view === 'dashboard' ? 'active' : ''}
            onClick={() => onView('dashboard')}
          >
            Dashboard
          </button>
          <button type="button" className={view === 'signals' ? 'active' : ''} onClick={() => onView('signals')}>
            Signals
          </button>
          <button type="button" className={view === 'tiles' ? 'active' : ''} onClick={() => onView('tiles')}>
            Tiles
          </button>
          <button type="button" className={view === 'compare' ? 'active' : ''} onClick={() => onView('compare')}>
            Compare
          </button>
        </div>

        <div className="seg" aria-label="Timeframe">
          {TIMEFRAMES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tf === t.id ? 'active' : ''}
              onClick={() => onTf(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {view === 'signals' ? null : (
          <div className="seg ma-seg" aria-label="Moving averages">
            <button
              type="button"
              className={ma === 'trio' ? 'active' : ''}
              onClick={() => onMa('trio')}
              title="10 / 21 / 55 simple moving averages"
            >
              10/21/55
            </button>
            <button
              type="button"
              className={ma === 'off' ? 'active' : ''}
              onClick={() => onMa('off')}
              title="No averages"
            >
              Off
            </button>
          </div>
        )}

        {view === 'tiles' && (
          <>
            <label className="field">
              <span>Sort</span>
              <select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
                <option value="tf">Selected period</option>
                <option value="chg1d">1 day</option>
                <option value="ticker">Ticker</option>
                <option value="name">Name</option>
              </select>
            </label>

            <label className="field search">
              <span className="sr-only">Filter</span>
              <input
                type="search"
                placeholder="Filter ticker or industry…"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
              />
            </label>

            <button
              type="button"
              className={`toggle ${heat ? 'on' : ''}`}
              onClick={() => onHeat(!heat)}
              aria-pressed={heat}
              title="Tint tiles by performance"
            >
              Heat tint
            </button>
          </>
        )}

        <div className="spacer" />
        <span className="controls-note">
          {view === 'signals'
            ? 'latest daily bar · crosses: last 5 sessions'
            : `Equal weight · monthly rebalance · ${meta.tradingDays} sessions`}
        </span>
      </div>
    </header>
  );
}
