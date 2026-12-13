import { useMemo } from 'react';
import type { IndexRecord, MaMode, Timeframe } from '../../shared/types.ts';
import { buildChart, sliceRecord } from '../chart.ts';
import { pct, signClass, withAlpha } from '../format.ts';
import { scanRt } from '../rt.ts';
import MiniChart from './MiniChart.tsx';
import { chartColors, useTheme } from '../theme.tsx';

interface Props {
  indexes: IndexRecord[];
  tf: Timeframe;
  ma: MaMode;
  names: number;
  onSelect: (id: string) => void;
  onSector: (sector: string) => void;
  onOpenSignals: () => void;
}

function changeFor(record: IndexRecord, tf: Timeframe): number | null {
  return sliceRecord(record, tf).change;
}

function displayRt(value: number, precise = false): string {
  return precise ? value.toFixed(3) : value.toFixed(2);
}

export default function DashboardPanel({
  indexes,
  tf,
  ma,
  names,
  onSelect,
  onSector,
  onOpenSignals,
}: Props) {
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const aggregates = useMemo(
    () => indexes.filter((record) => record.section === ''),
    [indexes],
  );
  const industries = useMemo(
    () => indexes.filter((record) => record.section !== ''),
    [indexes],
  );
  const rtInfo = useMemo(() => scanRt(indexes), [indexes]);
  const byRt = (a: typeof rtInfo[number], b: typeof rtInfo[number]) =>
    b.rt - a.rt;
  const rtRanked = [...rtInfo].sort(byRt);
  const rtBuys = rtInfo
    .filter((item) => item.cross?.kind === 'buy')
    .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0));
  const rtSells = rtInfo
    .filter((item) => item.cross?.kind === 'sell')
    .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0));
  const rtPullbacks = rtInfo.filter((item) => item.pullback).sort(byRt);
  const rtExtremes = rtInfo.filter((item) => item.extreme).sort(byRt);
  const scored = industries.map((record) => ({
    record,
    change: changeFor(record, tf),
  }));
  const ranked = [...scored].sort(
    (a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity),
  );
  const sectorChanges = aggregates.map((record) => ({
    record,
    change: changeFor(record, tf),
  }));
  const sectorsUp = sectorChanges.filter((s) => (s.change ?? 0) > 0).length;
  const leaders = ranked.slice(0, 5);
  const laggards = ranked.slice(-5).reverse();

  return (
    <div className="dashboard">
      <div className="dash-summary">
        <span><b>{aggregates.length}</b> sectors</span>
        <span className="sep" />
        <span><b>{industries.length}</b> industries</span>
        <span className="sep" />
        <span><b>{names.toLocaleString('en-US')}</b> names</span>
        <span className="sep" />
        <span>
          <span className="up">{sectorsUp} up</span> ·{' '}
          <span className="down">{aggregates.length - sectorsUp} down</span> · {tf}
        </span>
        {ranked[0]?.change !== null && ranked[0] && (
          <>
            <span className="sep" />
            <span>
              Leader <b>{ranked[0].record.ticker}</b>{' '}
              <span className={signClass(ranked[0].change)}>
                {pct(ranked[0].change)}
              </span>
            </span>
          </>
        )}
        {ranked.length > 1 && (
          <span>
            Laggard <b>{ranked[ranked.length - 1].record.ticker}</b>{' '}
            <span className={signClass(ranked[ranked.length - 1].change)}>
              {pct(ranked[ranked.length - 1].change)}
            </span>
          </span>
        )}
      </div>

      <section className="dash-section">
        <h2>Sectors</h2>
        <div className="sector-cards">
          {sectorChanges.map(({ record, change }) => {
            const chart = buildChart(record, tf, ma);
            return (
              <button
                key={record.id}
                type="button"
                className="sector-card"
                onClick={() => onSector(record.sector)}
                title={`Open ${record.name} industries`}
              >
                <div className="sector-card-top">
                  <div>
                    <span className="sector-card-ticker">{record.ticker}</span>
                    <span className="sector-card-name">{record.name}</span>
                  </div>
                  <span className={`pill ${signClass(change)}`}>
                    {pct(change)}
                  </span>
                </div>
                <MiniChart
                  price={chart.price}
                  overlays={chart.overlays}
                  mode={ma}
                  color={
                    signClass(change) === 'up'
                      ? colors.up
                      : signClass(change) === 'down'
                        ? colors.down
                        : colors.flat
                  }
                  height={58}
                />
                <div className="sector-card-stats">
                  <span>1D <b className={signClass(record.stats.chg1d)}>{pct(record.stats.chg1d)}</b></span>
                  <span>1M <b className={signClass(record.stats.chg1m)}>{pct(record.stats.chg1m)}</b></span>
                  <span>YTD <b className={signClass(record.stats.ytd)}>{pct(record.stats.ytd)}</b></span>
                  <span>Breadth <b>{record.stats.breadth === null ? '—' : `${Math.round(record.stats.breadth * 100)}%`}</b></span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="dash-section">
        <h2>
          Relative Timing
          <span className="dash-note">latest · signals: last 5 sessions</span>
          <button type="button" className="link-btn" onClick={onOpenSignals}>
            Open Signals dashboard →
          </button>
        </h2>
        <div className="rt-lists">
          <div className="rt-list">
            <h3>Strongest RT</h3>
            {rtRanked.slice(0, 5).map(({ record, rt }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className={`rt-value ${(rt as number) >= 1 ? 'up' : 'down'}`}>
                  {(rt as number).toFixed(2)}
                </span>
              </button>
            ))}
          </div>
          <div className="rt-list">
            <h3>Weakest RT</h3>
            {rtRanked.slice(-5).reverse().map(({ record, rt }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className={`rt-value ${(rt as number) >= 1 ? 'up' : 'down'}`}>
                  {(rt as number).toFixed(2)}
                </span>
              </button>
            ))}
          </div>
          <div className="rt-list">
            <h3>New RT Buys</h3>
            {rtBuys.length ? rtBuys.slice(0, 5).map(({ record, rt, cross }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row rt-row-signal"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className="rt-value up">{displayRt(rt as number, true)}</span>
                <span className="rt-age">
                  {cross?.barsAgo === 0 ? 'today' : `${cross?.barsAgo}d ago`}
                </span>
              </button>
            )) : <div className="rt-empty">None in the last 5 sessions</div>}
          </div>
          <div className="rt-list">
            <h3>New RT Sells</h3>
            {rtSells.length ? rtSells.slice(0, 5).map(({ record, rt, cross }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row rt-row-signal"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className="rt-value down">{displayRt(rt as number, true)}</span>
                <span className="rt-age">
                  {cross?.barsAgo === 0 ? 'today' : `${cross?.barsAgo}d ago`}
                </span>
              </button>
            )) : <div className="rt-empty">None in the last 5 sessions</div>}
          </div>
          <div className="rt-list">
            <h3>RT Pullback</h3>
            {rtPullbacks.length ? rtPullbacks.slice(0, 5).map(({ record, rt }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className={`rt-value ${(rt as number) >= 1 ? 'up' : 'down'}`}>
                  {displayRt(rt as number)}
                </span>
              </button>
            )) : <div className="rt-empty">None currently</div>}
          </div>
          <div className="rt-list">
            <h3>RT Extreme Momentum</h3>
            {rtExtremes.length ? rtExtremes.slice(0, 5).map(({ record, rt }) => (
              <button
                key={record.id}
                type="button"
                className="rt-row"
                onClick={() => onSelect(record.id)}
              >
                <span><b>{record.ticker}</b> {record.name}</span>
                <span className={`rt-value ${(rt as number) >= 1 ? 'up' : 'down'}`}>
                  {displayRt(rt as number)}
                </span>
              </button>
            )) : <div className="rt-empty">None currently</div>}
          </div>
        </div>
      </section>

      <section className="dash-section">
        <h2>Industries</h2>
        <div className="heatmap">
          {aggregates.map((sector) => {
            const rows = scored.filter(
              (item) => item.record.sector === sector.sector,
            );
            if (!rows.length) return null;
            return (
              <div key={sector.sector} className="heat-sector">
                <button
                  type="button"
                  className="heat-sector-head"
                  onClick={() => onSector(sector.sector)}
                >
                  {sector.sector}
                  <span>{rows.length}</span>
                </button>
                <div className="heat-grid">
                  {rows.map(({ record, change }) => {
                    const cls = signClass(change);
                    const alpha = Math.min(
                      0.32,
                      0.06 + Math.abs(change ?? 0) * 0.7,
                    );
                    return (
                      <button
                        key={record.id}
                        type="button"
                        className={`heat-cell ${cls}`}
                        style={{
                          background: withAlpha(
                            cls === 'up'
                              ? colors.up
                              : cls === 'down'
                                ? colors.down
                                : colors.flat,
                            alpha,
                          ),
                        }}
                        onClick={() => onSelect(record.id)}
                        title={`${record.ticker} — ${record.name} · ${pct(change)}`}
                      >
                        <span className="heat-ticker">{record.ticker}</span>
                        <span className="heat-change">{pct(change)}</span>
                        <span className="heat-count">{record.count} names</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="dash-movers">
        <section className="dash-section">
          <h2>Top movers · {tf}</h2>
          {leaders.map(({ record, change }) => (
            <button
              key={record.id}
              type="button"
              className="mover-row"
              onClick={() => onSelect(record.id)}
            >
              <span><b>{record.ticker}</b> {record.name}</span>
              <span className={signClass(change)}>{pct(change)}</span>
            </button>
          ))}
        </section>
        <section className="dash-section">
          <h2>Bottom movers · {tf}</h2>
          {laggards.map(({ record, change }) => (
            <button
              key={record.id}
              type="button"
              className="mover-row"
              onClick={() => onSelect(record.id)}
            >
              <span><b>{record.ticker}</b> {record.name}</span>
              <span className={signClass(change)}>{pct(change)}</span>
            </button>
          ))}
        </section>
      </div>
    </div>
  );
}
