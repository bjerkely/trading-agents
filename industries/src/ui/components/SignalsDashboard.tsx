import { useMemo, type ReactNode } from 'react';
import type {
  BreadthCount,
  IndexRecord,
  MaMode,
  RocLeader,
  RsLeader,
  Timeframe,
} from '../../shared/types.ts';
import { isSignalIndex } from '../../shared/index-filter.ts';
import {
  buildChart, buildDss, buildMacd, buildRsiRoc, buildRtCore, buildTtm, recordAsOf,
  type TtmData,
} from '../chart.ts';
import { shortDate } from '../format.ts';
import { SugarDot } from '../watchlists.tsx';
import { scanRt, type RtSnapshot } from '../rt.ts';
import { scanTtm, type TtmSnapshot } from '../ttm-signals.ts';
import { TTM_GROUPS, ttmMatches } from '../../shared/ttm-squeeze.ts';
import {
  scanDss,
  scanMacd,
  scanRoc,
  type DssSnapshot,
  type MacdSnapshot,
  type RocSnapshot,
} from '../signals.ts';
import MiniChart from './MiniChart.tsx';
import MiniDssChart from './MiniDssChart.tsx';
import MiniMacdChart from './MiniMacdChart.tsx';
import MiniRocChart from './MiniRocChart.tsx';
import MiniRtChart from './MiniRtChart.tsx';
import MiniSqueezeChart from './MiniSqueezeChart.tsx';
import { chartColors, useTheme } from '../theme.tsx';

export type SignalFamily = 'rt' | 'roc' | 'rs' | 'macd' | 'dss' | 'squeeze';

export interface SignalTileData {
  record: IndexRecord;
  value: string;
  detail: string;
  tone: 'up' | 'down' | 'neutral' | 'squeeze';
  age?: string;
  /** Small label shown before the value, e.g. "RSI_ROC". */
  valueLabel?: string;
  /** Members taking part in the same signal. */
  breadth?: BreadthCount;
  /** Completes "${n} of ${total} members ..." in the tooltip. */
  breadthHint?: string;
  /** Reuse the TTM data already built by the squeeze scan for this tile. */
  ttmData?: TtmData;
}

interface Props {
  indexes: IndexRecord[];
  tf: Timeframe;
  ma: MaMode;
  signal: SignalFamily;
  onSignal: (signal: SignalFamily) => void;
  asOf: string | null;
  minDate: string;
  maxDate: string;
  onAsOf: (date: string | null) => void;
  onSelect: (id: string, order?: string[]) => void;
}

function displayRt(value: number): string {
  return Math.abs(value - 1) < 0.01 ? value.toFixed(3) : value.toFixed(2);
}

function betaLabel(value: number | null | undefined): string {
  return value === null || value === undefined ? 'β —' : `β ${value.toFixed(2)}`;
}

/** High average constituent beta first; missing values last. */
function orderByBeta(
  groups: Record<string, SignalTileData[]>,
): Record<string, SignalTileData[]> {
  const out: Record<string, SignalTileData[]> = {};
  for (const [title, items] of Object.entries(groups)) {
    out[title] = items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => {
        const av = a.item.record.stats.avgBeta ?? null;
        const bv = b.item.record.stats.avgBeta ?? null;
        if (av === null && bv === null) return a.index - b.index;
        if (av === null) return 1;
        if (bv === null) return -1;
        if (av !== bv) return bv - av;
        return a.index - b.index;
      })
      .map(({ item }) => item);
  }
  return out;
}

function ageLabel(barsAgo: number | undefined): string | undefined {
  if (barsAgo === undefined) return undefined;
  return barsAgo === 0 ? 'today' : `${barsAgo}d ago`;
}

function withBreadth(
  count: BreadthCount | undefined,
  hint: string,
): Pick<SignalTileData, 'breadth' | 'breadthHint'> {
  return count ? { breadth: count, breadthHint: hint } : {};
}

function SignalTile({
  item,
  family,
  tf,
  ma,
  onSelect,
}: {
  item: SignalTileData;
  family: SignalFamily;
  tf: Timeframe;
  ma: MaMode;
  onSelect: (id: string) => void;
}) {
  const { record } = item;
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const price = useMemo(() => buildChart(record, tf, ma), [record, tf, ma]);
  const mini: ReactNode = useMemo(() => {
    if (family === 'rt') {
      const rt = buildRtCore(record, tf);
      return rt ? (
        <MiniRtChart rt={rt.rt} short={rt.short} long={rt.long} squeeze={rt.squeeze} height={64} />
      ) : null;
    }
    if (family === 'macd') {
      const macd = buildMacd(record, tf);
      return macd ? <MiniMacdChart data={macd} height={64} /> : null;
    }
    if (family === 'dss') {
      const dss = buildDss(record, tf);
      return dss ? <MiniDssChart data={dss} height={64} /> : null;
    }
    if (family === 'roc') {
      const roc = buildRsiRoc(record, tf);
      return roc ? <MiniRocChart data={roc} height={64} /> : null;
    }
    const ttm = item.ttmData ?? buildTtm(record, tf);
    return ttm ? <MiniSqueezeChart data={ttm} height={72} /> : null;
  }, [family, record, tf, item.ttmData]);

  return (
    <button
      type="button"
      className={`rt-tile signal-tile ${item.tone}`}
      onClick={() => onSelect(record.id)}
      title={`${record.ticker} — ${record.name} · ${item.value} · ${betaLabel(record.stats.avgBeta)}`}
    >
      <div className="rt-tile-top">
        <span className="rt-tile-ticker">{record.ticker}</span>
        <span className="rt-tile-reading">
          {item.valueLabel && (
            <span className="rt-tile-value-label">{item.valueLabel}</span>
          )}
          <span className={`rt-tile-value ${item.tone}`}>{item.value}</span>
        </span>
      </div>
      <div className="rt-tile-name">{record.name}</div>
      <div className="rt-tile-meta">
        <span className="sector-tag">{record.sector}</span>
        {item.breadth ? (
          <span
            className="signal-breadth"
            title={`${item.breadth.n} of ${item.breadth.total} members ${item.breadthHint}`}
          >
            Breadth <b>{item.breadth.n}/{item.breadth.total}</b>
          </span>
        ) : (
          <span>{record.count} names</span>
        )}
        <span className="beta-tag" title="Average constituent Beta 1Y">
          {betaLabel(record.stats.avgBeta)}
        </span>
      </div>
      <MiniChart
        price={price.price}
        overlays={price.overlays}
        mode={ma}
        color={item.tone === 'up' ? colors.up : item.tone === 'down' ? colors.down : colors.flat}
        height={110}
      />
      {mini}
      <div className="rt-tile-mom">{item.detail}</div>
      {item.age && <div className="rt-tile-age">{item.age}</div>}
    </button>
  );
}

function rtItems(rt: RtSnapshot[]): Record<string, SignalTileData[]> {
  const byRt = (a: RtSnapshot, b: RtSnapshot) => b.rt - a.rt;
  return {
    'New RT Buys': rt
      .filter((x) => x.cross?.kind === 'buy')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => ({
        record: x.record,
        value: displayRt(x.rt),
        detail: `Short ${x.short.toFixed(1)}% · Long ${x.long.toFixed(1)}%`,
        tone: x.rt >= 1 ? 'up' : 'down',
        age: ageLabel(x.cross?.barsAgo),
        ...withBreadth(
          x.record.signalBreadth?.rt.buy,
          'also have a new RT buy (last 5 sessions)',
        ),
      })),
    'New RT Sells': rt
      .filter((x) => x.cross?.kind === 'sell')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => ({
        record: x.record,
        value: displayRt(x.rt),
        detail: `Short ${x.short.toFixed(1)}% · Long ${x.long.toFixed(1)}%`,
        tone: x.rt >= 1 ? 'up' : 'down',
        age: ageLabel(x.cross?.barsAgo),
        ...withBreadth(
          x.record.signalBreadth?.rt.sell,
          'also have a new RT sell (last 5 sessions)',
        ),
      })),
    'RT Pullback': rt
      .filter((x) => x.pullback)
      .sort(byRt)
      .map((x) => ({
        record: x.record,
        value: displayRt(x.rt),
        detail: `Short ${x.short.toFixed(1)}% · Long ${x.long.toFixed(1)}%`,
        tone: x.rt >= 1 ? 'up' : 'down',
        ...withBreadth(
          x.record.signalBreadth?.rt.pullback,
          'are currently in an RT pullback',
        ),
      })),
    'RT Extreme Momentum': rt
      .filter((x) => x.extreme)
      .sort(byRt)
      .map((x) => ({
        record: x.record,
        value: displayRt(x.rt),
        detail: `Short ${x.short.toFixed(1)}% · Long ${x.long.toFixed(1)}%`,
        tone: x.rt >= 1 ? 'up' : 'down',
        ...withBreadth(
          x.record.signalBreadth?.rt.extreme,
          'are currently at extreme momentum',
        ),
      })),
  };
}

function macdItems(macd: MacdSnapshot[]): Record<string, SignalTileData[]> {
  const item = (x: MacdSnapshot, tone: SignalTileData['tone'],
    age?: number, breadth?: BreadthCount, breadthHint?: string): SignalTileData => ({
    record: x.record,
    value: x.hist.toFixed(2),
    detail: `MACD ${x.value.toFixed(2)} · Signal ${x.signal.toFixed(2)}`,
    tone,
    age: ageLabel(age),
    ...(breadth ? { breadth, breadthHint } : {}),
  });
  return {
    'MACD Bullish Cross': macd
      .filter((x) => x.cross?.kind === 'bull')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => item(x, 'up', x.cross?.barsAgo,
        x.record.signalBreadth?.macd.bull,
        'also have a MACD bull cross (last 5 sessions)')),
    'MACD Bearish Cross': macd
      .filter((x) => x.cross?.kind === 'bear')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => item(x, 'down', x.cross?.barsAgo,
        x.record.signalBreadth?.macd.bear,
        'also have a MACD bear cross (last 5 sessions)')),
    'Histogram Accelerating': macd
      .filter((x) => x.accel === 'accelerating')
      .map((x) => item(x, x.hist >= 0 ? 'up' : 'down', undefined,
        x.record.signalBreadth?.macd.accelerating,
        'have an accelerating MACD histogram')),
    'Histogram Decelerating': macd
      .filter((x) => x.accel === 'decelerating')
      .map((x) => item(x, x.hist >= 0 ? 'up' : 'down', undefined,
        x.record.signalBreadth?.macd.decelerating,
        'have a decelerating MACD histogram')),
  };
}

function dssItems(dss: DssSnapshot[]): Record<string, SignalTileData[]> {
  const item = (x: DssSnapshot, tone: SignalTileData['tone'],
    age?: number, breadth?: BreadthCount, breadthHint?: string): SignalTileData => ({
    record: x.record,
    value: x.dss.toFixed(1),
    detail: `DSS ${x.dss.toFixed(1)} · Trigger ${x.trigger.toFixed(1)}`,
    tone,
    age: ageLabel(age),
    ...(breadth ? { breadth, breadthHint } : {}),
  });
  return {
    'DSS Bullish Cross': dss
      .filter((x) => x.cross?.kind === 'bull')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => item(x, 'up', x.cross?.barsAgo,
        x.record.signalBreadth?.dss.bull,
        'also have a DSS bull cross (last 5 sessions)')),
    'DSS Bearish Cross': dss
      .filter((x) => x.cross?.kind === 'bear')
      .sort((a, b) => (a.cross?.barsAgo ?? 0) - (b.cross?.barsAgo ?? 0))
      .map((x) => item(x, 'down', x.cross?.barsAgo,
        x.record.signalBreadth?.dss.bear,
        'also have a DSS bear cross (last 5 sessions)')),
    Overbought: dss
      .filter((x) => x.dss > 80)
      .sort((a, b) => b.dss - a.dss)
      .map((x) => item(x, 'down', undefined,
        x.record.signalBreadth?.dss.overbought,
        'are currently overbought (DSS > 80)')),
    Oversold: dss
      .filter((x) => x.dss < 20)
      .sort((a, b) => a.dss - b.dss)
      .map((x) => item(x, 'up', undefined,
        x.record.signalBreadth?.dss.oversold,
        'are currently oversold (DSS < 20)')),
  };
}

function squeezeValue(key: typeof TTM_GROUPS[number]['key']): string {
  if (key === 'high') return 'High';
  if (key === 'mid') return 'Mid';
  if (key === 'low') return 'Low';
  if (key === 'started') return 'Started';
  if (key === 'fired') return 'Fired';
  if (key === 'active') return 'Active';
  if (key === 'aClass') return 'A-class';
  if (key === 'bullishMomentumThenSqueeze') return 'Bullish';
  if (key === 'bearishMomentumThenSqueeze') return 'Bearish';
  if (key === 'bullishMomentumSqueezeFired') return 'Bull fired';
  if (key === 'bearishMomentumSqueezeFired') return 'Bear fired';
  if (key === 'bullishDivergence') return 'Bull div';
  return 'Bear div';
}

function squeezeItems(snapshots: TtmSnapshot[]): Record<string, SignalTileData[]> {
  return Object.fromEntries(TTM_GROUPS.map((group) => [group.label, snapshots
    .filter((x) => ttmMatches(x.state, group.key))
    .map(({ record, state, data }): SignalTileData => {
      const breadth = group.key === 'low' || group.key === 'mid' || group.key === 'high'
        ? record.signalBreadth?.squeeze[group.key] : undefined;
      return {
        record,
        ttmData: data,
        valueLabel: 'TTM',
        value: squeezeValue(group.key),
        detail: `Momentum ${state.momentum?.toFixed(2) ?? '—'} ATR · Strength ${state.strength?.toFixed(0) ?? '—'}%`,
        tone: group.key.includes('bearish') ? 'down' : state.aClass ? 'up' : 'squeeze',
        ...(breadth ? { breadth, breadthHint: `are currently in a ${group.key} TTM squeeze` } : {}),
      };
    }),
  ]));
}

function rocItems(roc: RocSnapshot[]): Record<string, SignalTileData[]> {
  const item = (
    x: RocSnapshot,
    breadth?: BreadthCount,
    breadthHint?: string,
  ): SignalTileData => ({
    record: x.record,
    value: x.rsiRoc.toFixed(1),
    valueLabel: 'RSI_ROC',
    detail: `ROC1 ${x.roc >= 0 ? '+' : ''}${x.roc.toFixed(2)}%${
      x.rsiRoc > 70 ? ' · Linda green' : x.rsiRoc < 30 ? ' · Linda red' : ''
    }`,
    tone: x.rsiRoc > 70 ? 'up' : x.rsiRoc < 30 ? 'down' : 'neutral',
    ...(breadth ? { breadth, breadthHint } : {}),
  });
  return {
    'Strong (>70)': roc
      .filter((x) => x.rsiRoc > 70)
      .sort((a, b) => b.rsiRoc - a.rsiRoc)
      .map((x) => item(
        x,
        x.record.signalBreadth?.roc?.strong,
        'also have RSI_ROC > 70',
      )),
    Neutral: roc
      .filter((x) => x.rsiRoc >= 30 && x.rsiRoc <= 70)
      .sort((a, b) => b.rsiRoc - a.rsiRoc)
      .map((x) => item(
        x,
        x.record.signalBreadth?.roc?.neutral,
        'are also neutral (RSI_ROC 30–70)',
      )),
    'Weak (<30)': roc
      .filter((x) => x.rsiRoc < 30)
      .sort((a, b) => a.rsiRoc - b.rsiRoc)
      .map((x) => item(
        x,
        x.record.signalBreadth?.roc?.weak,
        'also have RSI_ROC < 30',
      )),
  };
}

interface RocBreadthRow {
  snapshot: RocSnapshot;
  strong: number;
  neutral: number;
  weak: number;
  total: number;
  net: number;
  strongest: RocLeader | null;
  weakest: RocLeader | null;
}

/** Indexes ranked by net constituent breadth: (strong - weak) / members. */
function rocBreadthRows(roc: RocSnapshot[]): RocBreadthRow[] {
  const rows: RocBreadthRow[] = [];
  for (const snapshot of roc) {
    const counts = snapshot.record.signalBreadth?.roc;
    if (!counts) continue;
    const total = counts.strong.total || snapshot.record.count;
    if (!total) continue;
    rows.push({
      snapshot,
      strong: counts.strong.n,
      neutral: counts.neutral.n,
      weak: counts.weak.n,
      total,
      net: (counts.strong.n - counts.weak.n) / total,
      strongest: counts.strongest ?? null,
      weakest: counts.weakest ?? null,
    });
  }
  return rows.sort((a, b) =>
    b.net - a.net
    || b.strong / b.total - a.strong / a.total
    || b.snapshot.rsiRoc - a.snapshot.rsiRoc);
}

function RocBreadthRanking({
  rows,
  navIds,
  onSelect,
}: {
  rows: RocBreadthRow[];
  navIds: string[];
  onSelect: (id: string, order?: string[]) => void;
}) {
  if (!rows.length) return null;
  return (
    <section className="dash-section roc-breadth-section">
      <h2>
        Breadth ranking
        <span className="dash-note">net = (strong − weak) / members</span>
      </h2>
      <div className="roc-breadth-list">
        <div className="roc-breadth-head" aria-hidden="true">
          <span className="roc-rank">#</span>
          <span>Index</span>
          <span>Breadth</span>
          <span className="roc-counts">S / N / W</span>
          <span className="roc-net">Net</span>
          <span className="roc-rsi">RSI_ROC</span>
          <span className="roc-leader">Strongest</span>
          <span className="roc-leader">Weakest</span>
        </div>
        {rows.map((row, index) => {
          const width = (n: number) => `${(n / row.total) * 100}%`;
          return (
            <button
              key={row.snapshot.record.id}
              type="button"
              className="roc-breadth-row"
              onClick={() => onSelect(row.snapshot.record.id, navIds)}
              title={`${row.strong} strong · ${row.neutral} neutral · ${row.weak} weak`}
            >
              <span className="roc-rank">{index + 1}</span>
              <span className="roc-name">
                <b>{row.snapshot.record.ticker}</b> {row.snapshot.record.name}
              </span>
              <span className="roc-breadth-bar" aria-hidden="true">
                <span className="strong" style={{ width: width(row.strong) }} />
                <span className="neutral" style={{ width: width(row.neutral) }} />
                <span className="weak" style={{ width: width(row.weak) }} />
              </span>
              <span className="roc-counts">
                {row.strong}/{row.neutral}/{row.weak}
              </span>
              <span className={`roc-net ${row.net > 0 ? 'up' : row.net < 0 ? 'down' : ''}`}>
                {row.net > 0 ? '+' : ''}{Math.round(row.net * 100)}%
              </span>
              <span className="roc-rsi">{row.snapshot.rsiRoc.toFixed(1)}</span>
              <span
                className="roc-leader"
                title={row.strongest
                  ? `Highest RSI_ROC: ${row.strongest.symbol} ${row.strongest.rsiRoc.toFixed(1)}`
                  : 'No constituent RSI_ROC'}
              >
                {row.strongest ? (
                  <>
                    <b>{row.strongest.symbol}
                      <SugarDot symbol={row.strongest.symbol} />
                    </b>{' '}
                    <span className={
                      row.strongest.rsiRoc > 70
                        ? 'up'
                        : row.strongest.rsiRoc < 30 ? 'down' : ''
                    }>
                      {row.strongest.rsiRoc.toFixed(1)}
                    </span>
                  </>
                ) : '—'}
              </span>
              <span
                className="roc-leader"
                title={row.weakest
                  ? `Lowest RSI_ROC: ${row.weakest.symbol} ${row.weakest.rsiRoc.toFixed(1)}`
                  : 'No constituent RSI_ROC'}
              >
                {row.weakest ? (
                  <>
                    <b>{row.weakest.symbol}
                      <SugarDot symbol={row.weakest.symbol} />
                    </b>{' '}
                    <span className={
                      row.weakest.rsiRoc > 70
                        ? 'up'
                        : row.weakest.rsiRoc < 30 ? 'down' : ''
                    }>
                      {row.weakest.rsiRoc.toFixed(1)}
                    </span>
                  </>
                ) : '—'}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

interface RsBreadthRow {
  record: IndexRecord;
  strong: number;
  mid: number;
  weak: number;
  total: number;
  avg: number | null;
  strongest: RsLeader | null;
  weakest: RsLeader | null;
}

/** Indexes ranked by the share of constituents rated ≥80. */
function rsBreadthRows(indexes: IndexRecord[]): RsBreadthRow[] {
  const rows: RsBreadthRow[] = [];
  for (const record of indexes) {
    if (!isSignalIndex(record)) continue;
    const counts = record.signalBreadth?.rs;
    if (!counts) continue;
    const strong = counts.strong.n;
    const mid = counts.mid.n;
    const weak = counts.weak.n;
    const rated = strong + mid + weak;
    const total = rated || counts.strong.total || record.count;
    if (!total) continue;
    rows.push({
      record,
      strong,
      mid,
      weak,
      total,
      avg: counts.avg ?? null,
      strongest: counts.strongest ?? null,
      weakest: counts.weakest ?? null,
    });
  }
  return rows.sort((a, b) =>
    b.strong / b.total - a.strong / a.total
    || (b.avg ?? -1) - (a.avg ?? -1)
    || (b.strongest?.rating ?? -1) - (a.strongest?.rating ?? -1));
}

function RsBreadthRanking({
  rows,
  navIds,
  onSelect,
  isLatest,
}: {
  rows: RsBreadthRow[];
  navIds: string[];
  onSelect: (id: string, order?: string[]) => void;
  isLatest: boolean;
}) {
  if (!isLatest) {
    return (
      <div className="empty rt-empty-block">
        RS breadth is latest-session only. Choose Latest to see it.
      </div>
    );
  }
  if (!rows.length) {
    return <div className="empty rt-empty-block">No RS ratings available.</div>;
  }
  const ratingClass = (rating: number) =>
    rating >= 80 ? 'up' : rating <= 20 ? 'down' : '';
  return (
    <section className="dash-section">
      <h2>
        RS breadth (≥80)
        <span className="dash-note">share of members rated ≥80 · latest session</span>
      </h2>
      <div className="roc-breadth-list">
        <div className="roc-breadth-head rs-breadth-head" aria-hidden="true">
          <span className="roc-rank">#</span>
          <span>Index</span>
          <span>Breadth</span>
          <span className="roc-counts">S / M / W</span>
          <span className="roc-rsi">Avg RS</span>
          <span className="roc-leader">Strongest</span>
          <span className="roc-leader">Weakest</span>
        </div>
        {rows.map((row, index) => {
          const width = (n: number) => `${(n / row.total) * 100}%`;
          return (
            <button
              key={row.record.id}
              type="button"
              className="roc-breadth-row rs-breadth-row"
              onClick={() => onSelect(row.record.id, navIds)}
              title={`${row.strong} rated ≥80 · ${row.mid} mid · ${row.weak} below 20`}
            >
              <span className="roc-rank">{index + 1}</span>
              <span className="roc-name">
                <b>{row.record.ticker}</b> {row.record.name}
              </span>
              <span className="roc-breadth-bar" aria-hidden="true">
                <span className="strong" style={{ width: width(row.strong) }} />
                <span className="neutral" style={{ width: width(row.mid) }} />
                <span className="weak" style={{ width: width(row.weak) }} />
              </span>
              <span className="roc-counts">
                {row.strong}/{row.mid}/{row.weak}
              </span>
              <span className="roc-rsi">
                {row.avg === null ? '—' : row.avg.toFixed(1)}
              </span>
              <span
                className="roc-leader"
                title={row.strongest
                  ? `Highest RS rating: ${row.strongest.symbol} ${row.strongest.rating}`
                  : 'No RS rating'}
              >
                {row.strongest ? (
                  <>
                    <b>{row.strongest.symbol}
                      <SugarDot symbol={row.strongest.symbol} />
                    </b>{' '}
                    <span className={ratingClass(row.strongest.rating)}>
                      {row.strongest.rating}
                    </span>
                  </>
                ) : '—'}
              </span>
              <span
                className="roc-leader"
                title={row.weakest
                  ? `Lowest RS rating: ${row.weakest.symbol} ${row.weakest.rating}`
                  : 'No RS rating'}
              >
                {row.weakest ? (
                  <>
                    <b>{row.weakest.symbol}
                      <SugarDot symbol={row.weakest.symbol} />
                    </b>{' '}
                    <span className={ratingClass(row.weakest.rating)}>
                      {row.weakest.rating}
                    </span>
                  </>
                ) : '—'}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export default function SignalsDashboard({
  indexes,
  tf,
  ma,
  signal,
  onSignal,
  asOf,
  minDate,
  maxDate,
  onAsOf,
  onSelect,
}: Props) {
  const session = useMemo(() => {
    if (!asOf) return maxDate;
    let last = '';
    for (const point of indexes[0]?.series ?? []) {
      if (point[0] <= asOf) last = point[0];
      else break;
    }
    return last || minDate;
  }, [indexes, asOf, minDate, maxDate]);

  const scopedIndexes = useMemo(() => {
    if (!asOf) return indexes;
    const out: IndexRecord[] = [];
    for (const record of indexes) {
      const scoped = recordAsOf(record, asOf);
      if (scoped) out.push(scoped);
    }
    return out;
  }, [indexes, asOf]);

  const rt = useMemo(() => scanRt(scopedIndexes), [scopedIndexes]);
  const macd = useMemo(() => scanMacd(scopedIndexes), [scopedIndexes]);
  const dss = useMemo(() => scanDss(scopedIndexes), [scopedIndexes]);
  const roc = useMemo(() => scanRoc(scopedIndexes), [scopedIndexes]);
  const ttm = useMemo(
    () => signal === 'squeeze' ? scanTtm(scopedIndexes, tf) : [],
    [scopedIndexes, signal, tf],
  );

  const groups: Record<string, SignalTileData[]> = signal === 'rs'
    ? {}
    : signal === 'roc'
      ? rocItems(roc)
      : orderByBeta(
        signal === 'rt' ? rtItems(rt)
          : signal === 'macd' ? macdItems(macd)
            : signal === 'dss' ? dssItems(dss)
              : squeezeItems(ttm),
      );
  const rsRows = useMemo(
    () => (signal === 'rs' ? rsBreadthRows(scopedIndexes) : []),
    [signal, scopedIndexes],
  );
  const navIds = signal === 'rs'
    ? rsRows.map((row) => row.record.id)
    : [...new Set(
        Object.values(groups).flat().map((item) => item.record.id),
      )];
  const breadthRows = useMemo(
    () => (signal === 'roc' ? rocBreadthRows(roc) : []),
    [signal, roc],
  );
  const isLatest = !asOf || session >= maxDate;
  const tabs: Array<{ id: SignalFamily; label: string }> = [
    { id: 'rt', label: 'RT' },
    { id: 'roc', label: 'ROC' },
    { id: 'rs', label: 'RS' },
    { id: 'macd', label: 'MACD' },
    { id: 'dss', label: 'DSS' },
    { id: 'squeeze', label: 'Squeeze' },
  ];

  return (
    <div className="signals-dashboard">
      <div className="signal-toolbar">
        <div className="signal-tabs" role="tablist" aria-label="Signal indicator">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={signal === tab.id}
              className={`signal-tab${signal === tab.id ? ' active' : ''}`}
              onClick={() => onSignal(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="signal-date">
          <label>
            <span>As of</span>
            <input
              type="date"
              min={minDate}
              max={maxDate}
              value={asOf ?? maxDate}
              onChange={(event) => {
                const next = event.target.value;
                onAsOf(!next || next >= maxDate ? null : next);
              }}
            />
          </label>
          {asOf ? (
            <button type="button" className="link-btn" onClick={() => onAsOf(null)}>
              Latest
            </button>
          ) : (
            <span className="dash-note">latest session</span>
          )}
          {asOf && session !== asOf && (
            <span className="dash-note">session {shortDate(session)}</span>
          )}
          {asOf && session < maxDate && (
            <span className="dash-note">breadth: latest</span>
          )}
        </div>
      </div>

      {signal === 'roc' && (
        <RocBreadthRanking
          rows={breadthRows}
          navIds={navIds}
          onSelect={onSelect}
        />
      )}

      {signal === 'rs' && (
        <RsBreadthRanking
          rows={rsRows}
          navIds={navIds}
          onSelect={onSelect}
          isLatest={isLatest}
        />
      )}

      {signal !== 'rs' && Object.entries(groups).map(([title, items]) => (
        <section className="dash-section" key={title}>
          <h2>
            {title}
            <span className="dash-note">{items.length}</span>
          </h2>
          {items.length ? (
            <div className="rt-tiles signal-tiles">
              {items.map((item) => (
                <SignalTile
                  key={`${title}:${item.record.id}`}
                  item={item}
                  family={signal}
                  tf={tf}
                  ma={ma}
                  onSelect={(id) => onSelect(id, navIds)}
                />
              ))}
            </div>
          ) : (
            <div className="empty rt-empty-block">None currently</div>
          )}
        </section>
      ))}
    </div>
  );
}
