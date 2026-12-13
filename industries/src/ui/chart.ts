/**
 * Chart data assembly.
 *
 * A record carries ~2 years of levels (warm-up) but only publishes one year
 * from `displayFrom`. Averages are computed on the full series and then
 * clipped to the visible window, so switching timeframes never changes an
 * average's value.
 */
import {
  annualizedVol,
  changeOver,
  maxDrawdown,
  sliceWindow,
  ytdChange,
} from '../shared/analytics.ts';
import type { SeriesPoint } from '../shared/index-engine.ts';
import { ZVR_SPEC, zvr, zvrCategory, type ZvrCategory } from '../shared/zvr.ts';
import {
  DSS_SPEC,
  MACD_SPEC,
  average,
  dss as dssCalc,
  histogramAcceleration,
  macd as macdCalc,
  relativeTimingCore,
  roc as rocCalc,
  rsi as rsiCalc,
  specsFor,
  type HistAcceleration,
} from '../shared/indicators.ts';

export { histogramAcceleration, type HistAcceleration };
import { efvrSeries } from '../shared/efvr.ts';
import { avwapSeries, type AvwapAnchor } from '../shared/avwap.ts';
import { atrPullbackSeries } from '../shared/atr-pullback.ts';
import { KST_SPEC, kstSeries } from '../shared/kst.ts';
import { ttmSqueeze, ttmMomentumColor, type TtmState } from '../shared/ttm-squeeze.ts';
import {
  raviAlertSeries,
  raviIndicator,
  type RaviBar,
} from '../shared/ravi.ts';
import {
  TIMEFRAMES,
  type Bar,
  type IndexDetail,
  type IndexRecord,
  type IndexStats,
  type MaMode,
  type Timeframe,
  type TimeframeWindow,
} from '../shared/types.ts';

export interface Overlay {
  key: string;
  label: string;
  color: string;
  points: Array<{ d: string; v: number }>;
  last: number | null;
}

export function windowFor(tf: Timeframe): TimeframeWindow {
  return TIMEFRAMES.find((t) => t.id === tf)?.bars ?? 'all';
}

export function toPoints(series: Array<[string, number, number, number, number]>): SeriesPoint[] {
  return series.map(([d, v, o, h, l]) => ({ d, v, o, h, l }));
}

/**
 * A record whose series ends at the last session on or before `date`.
 *
 * Returns the original record when `date` is on/after the last bar, and null
 * when it is before the first bar. Past snapshots cannot reconstruct
 * constituent breadth, so it is dropped.
 */
export function recordAsOf<T extends IndexRecord>(
  record: T,
  date: string,
): T | null {
  const cut = record.series.findIndex((point) => point[0] > date);
  const end = cut < 0 ? record.series.length : cut;
  if (end === 0) return null;
  if (end === record.series.length) return record;
  const rsSeries = record.rsSeries?.filter(([d]) => d <= date);
  const volumeSeries = record.volumeSeries?.filter(([d]) => d <= date);
  return {
    ...record,
    series: record.series.slice(0, end),
    volumeSeries,
    rsSeries,
    signalBreadth: undefined,
  };
}

/**
 * An index detail truncated to `date`, with the return/vol/drawdown stats
 * recomputed on the published window up to that session. Breadth is set to
 * null because it is a current-snapshot value.
 */
export function detailAsOf(
  detail: IndexDetail,
  date: string,
): IndexDetail | null {
  const base = recordAsOf(detail, date);
  if (!base) return null;
  if (base === detail) return detail;

  const points = toPoints(base.series)
    .filter((point) => point.d >= base.displayFrom);
  const stats: IndexStats = {
    ...base.stats,
    chg1d: changeOver(points, 1),
    chg1w: changeOver(points, 5),
    chg1m: changeOver(points, 21),
    chg3m: changeOver(points, 63),
    chg6m: changeOver(points, 126),
    ytd: ytdChange(points),
    chg1y: changeOver(points, 252),
    chgSinceBase: changeOver(points, points.length - 1),
    vol1y: annualizedVol(points),
    maxDrawdown: maxDrawdown(points),
    breadth: null,
  };

  return {
    ...base,
    stats,
    lastDate: base.series[base.series.length - 1][0],
  };
}

/** The published 1Y window (everything from the display base). */
export function visiblePoints(record: IndexRecord): SeriesPoint[] {
  const full = toPoints(record.series);
  return record.displayFrom ? full.filter((p) => p.d >= record.displayFrom) : full;
}

/** Visible window for a timeframe plus its period return. */
export function sliceRecord(
  record: IndexRecord,
  tf: Timeframe,
): { points: SeriesPoint[]; change: number | null } {
  const points = sliceWindow(visiblePoints(record), windowFor(tf));
  const change = points.length > 1 ? points[points.length - 1].v / points[0].v - 1 : null;
  return { points, change };
}

export interface AtrPullbackPoint {
  d: string;
  v: number;
}

export type AtrPullbackEventKind = 'crawl' | 'almostCrawl' | 'pullback';

export interface AtrPullbackEvent {
  d: string;
  kind: AtrPullbackEventKind;
}

export interface AtrPullbackData {
  atr: AtrPullbackPoint[];
  average: AtrPullbackPoint[];
  upper: AtrPullbackPoint[];
  lower: AtrPullbackPoint[];
  crawlThreshold: AtrPullbackPoint[];
  almostCrawlThreshold: AtrPullbackPoint[];
  events: AtrPullbackEvent[];
  last: {
    atr: number | null;
    average: number | null;
    crawl: boolean;
    almostCrawl: boolean;
    pullback: boolean;
    any: boolean;
  };
}

export interface KstPoint {
  d: string;
  v: number;
}

export interface KstHistPoint extends KstPoint {
  accel: HistAcceleration;
}

export interface KstPivot {
  d: string;
  v: number;
  /** Index of the actual pivot bar in the source series. */
  pivotIndex: number;
}

export interface KstData {
  kst: KstPoint[];
  signal: KstPoint[];
  hist: KstHistPoint[];
  pivotHigh: KstPivot[];
  pivotLow: KstPivot[];
  last: {
    kst: number | null;
    signal: number | null;
    hist: number | null;
  };
}

export interface MacdPoint {
  d: string;
  v: number;
}

export interface TtmPoint extends TtmState {
  d: string;
  color: string | null;
}

export interface TtmData {
  points: TtmPoint[];
  last: TtmState;
}

/** TTM uses full history, including the preceding histogram color at the boundary. */
export function buildTtm(record: IndexRecord, tf: Timeframe): TtmData | null {
  const visible = sliceWindow(visiblePoints(record), windowFor(tf));
  return buildTtmData(toPoints(record.series), visible);
}

/** Stock OHLC must stay on one basis: raw close with raw high/low, not adjClose. */
export function buildTtmBars(bars: Bar[], tf: Timeframe): TtmData | null {
  const full = bars.map((bar) => ({ d: bar.d, v: bar.c, o: bar.o, h: bar.h, l: bar.l }));
  return buildTtmData(full, sliceWindow(full, windowFor(tf)));
}

function buildTtmData(full: SeriesPoint[], visible: SeriesPoint[]): TtmData | null {
  if (!visible.length) return null;
  const states = ttmSqueeze(full.map((p) => p.v), full.map((p) => p.h), full.map((p) => p.l));
  const points = full.map((point, i) => ({
    d: point.d, ...states[i],
    color: states[i].momentum === null ? null
      : ttmMomentumColor(i ? states[i - 1].momentum : null, states[i].momentum!),
  })).filter((p) => p.d >= visible[0].d && p.d <= visible.at(-1)!.d);
  if (!points.some((p) => p.squeeze !== null || p.momentum !== null)) return null;
  return { points, last: states.at(-1)! };
}

export interface RaviPoint {
  d: string;
  v: number | null;
  color: string;
  posState: number;
  alert: boolean;
}

export interface RaviData {
  points: RaviPoint[];
  basis: Array<{ d: string; v: number }>;
  upper: Array<{ d: string; v: number }>;
  lower: Array<{ d: string; v: number }>;
  hma: Array<{ d: string; v: number }>;
  pivotHigh: Array<{ d: string; v: number }>;
  pivotLow: Array<{ d: string; v: number }>;
  last: RaviBar;
}

/** RAVI on index OHLC, calculated on the full series and clipped to `tf`. */
export function buildRavi(record: IndexRecord, tf: Timeframe): RaviData | null {
  const full = toPoints(record.series);
  return buildRaviData(full, sliceWindow(visiblePoints(record), windowFor(tf)));
}

/** Stock RAVI uses raw close/high/low, matching the chart's price candles. */
export function buildRaviBars(bars: Bar[], tf: Timeframe): RaviData | null {
  const full = bars.map((bar) => ({
    d: bar.d,
    v: bar.c,
    o: bar.o,
    h: bar.h,
    l: bar.l,
  }));
  return buildRaviData(full, sliceWindow(full, windowFor(tf)));
}

function buildRaviData(full: SeriesPoint[], visible: SeriesPoint[]): RaviData | null {
  if (!visible.length) return null;
  const states = raviIndicator(
    full.map((p) => p.v),
    full.map((p) => p.h),
    full.map((p) => p.l),
  );
  const alerts = raviAlertSeries(states);
  const from = visible[0].d;
  const to = visible[visible.length - 1].d;
  const points: RaviPoint[] = [];
  const basis: Array<{ d: string; v: number }> = [];
  const upper: Array<{ d: string; v: number }> = [];
  const lower: Array<{ d: string; v: number }> = [];
  const hma: Array<{ d: string; v: number }> = [];
  const pivotHigh: Array<{ d: string; v: number }> = [];
  const pivotLow: Array<{ d: string; v: number }> = [];
  for (let i = 0; i < full.length; i += 1) {
    const d = full[i].d;
    if (d < from || d > to) continue;
    const state = states[i];
    points.push({
      d,
      v: state.ravi,
      color: state.gradientColor,
      posState: state.posState,
      alert: alerts[i].active,
    });
    if (state.basis !== null) basis.push({ d, v: state.basis });
    if (state.upper !== null) upper.push({ d, v: state.upper });
    if (state.lower !== null) lower.push({ d, v: state.lower });
    if (state.hma !== null) hma.push({ d, v: state.hma });
    if (state.hmaPivotHigh !== null) pivotHigh.push({ d, v: state.hmaPivotHigh });
    if (state.hmaPivotLow !== null) pivotLow.push({ d, v: state.hmaPivotLow });
  }
  if (!points.some((point) => point.v !== null)) return null;
  return {
    points, basis, upper, lower, hma, pivotHigh, pivotLow,
    last: states[states.length - 1],
  };
}

export interface HistPoint extends MacdPoint {
  accel: HistAcceleration;
}

export interface MacdData {
  macd: MacdPoint[];
  signal: MacdPoint[];
  hist: HistPoint[];
  last: { macd: number | null; signal: number | null; hist: number | null };
}

/** MACD on the full series, clipped to the visible timeframe. */
export function buildMacd(record: IndexRecord, tf: Timeframe): MacdData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;

  const full = toPoints(record.series);
  const { macd, signal, hist } = macdCalc(
    full.map((p) => p.v),
    MACD_SPEC.fast,
    MACD_SPEC.slow,
    MACD_SPEC.signal,
  );
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const clip = (values: Array<number | null>): MacdPoint[] => {
    const out: MacdPoint[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const v = values[i];
      if (v === null) continue;
      const d = full[i].d;
      if (d < from) continue;
      if (d > to) break;
      out.push({ d, v });
    }
    return out;
  };

  const m = clip(macd);
  if (!m.length) return null;
  const s = clip(signal);

  const h: HistPoint[] = [];
  for (let i = 0; i < full.length; i += 1) {
    const v = hist[i];
    if (v === null) continue;
    const d = full[i].d;
    if (d < from) continue;
    if (d > to) break;
    const previous = i > 0 ? hist[i - 1] : null;
    h.push({ d, v, accel: histogramAcceleration(previous, v) });
  }

  return {
    macd: m,
    signal: s,
    hist: h,
    last: {
      macd: m.length ? m[m.length - 1].v : null,
      signal: s.length ? s[s.length - 1].v : null,
      hist: h.length ? h[h.length - 1].v : null,
    },
  };
}

export interface DssPoint {
  d: string;
  v: number;
}

export interface DssData {
  dss: DssPoint[];
  trigger: DssPoint[];
}

/** DSS Bressert on the full series, clipped to the visible timeframe. */
export function buildDss(record: IndexRecord, tf: Timeframe): DssData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;

  const full = toPoints(record.series);
  const { dss, trigger } = dssCalc(
    full.map((p) => p.v),
    full.map((p) => p.h),
    full.map((p) => p.l),
    DSS_SPEC.pds,
    DSS_SPEC.emaLength,
    DSS_SPEC.triggerLength,
  );
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const clip = (values: Array<number | null>): DssPoint[] => {
    const out: DssPoint[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const v = values[i];
      if (v === null) continue;
      const d = full[i].d;
      if (d < from) continue;
      if (d > to) break;
      out.push({ d, v });
    }
    return out;
  };

  const dssPoints = clip(dss);
  if (!dssPoints.length) return null;
  return { dss: dssPoints, trigger: clip(trigger) };
}

export interface AvwapData {
  center: Array<{ d: string; v: number }>;
  upper: Array<{ d: string; v: number }>;
  lower: Array<{ d: string; v: number }>;
  anchorDate: string | null;
}

/** Anchored VWAP and ADR bands clipped to the visible timeframe. */
export function buildAvwap(
  record: IndexRecord,
  tf: Timeframe,
  anchor: AvwapAnchor = '1y-high',
): AvwapData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;
  const full = toPoints(record.series);
  const volume = new Map(record.volumeSeries ?? []);
  const bars: Bar[] = full.map((point) => ({
    d: point.d, o: point.o, h: point.h, l: point.l, c: point.v,
    a: point.v, v: volume.get(point.d) ?? 0,
  }));
  const series = avwapSeries(bars, { anchor });
  const from = price[0].d;
  const to = price[price.length - 1].d;
  const clip = (values: Array<number | null>) => {
    const out: Array<{ d: string; v: number }> = [];
    for (let i = 0; i < full.length; i += 1) {
      const value = values[i];
      if (value === null || full[i].d < from) continue;
      if (full[i].d > to) break;
      out.push({ d: full[i].d, v: value });
    }
    return out;
  };
  const center = clip(series.center);
  if (!center.length) return null;
  return {
    center,
    upper: clip(series.upper),
    lower: clip(series.lower),
    anchorDate: series.anchorDate,
  };
}

export interface EfvrPoint {
  d: string;
  v: number;
}

export interface EfvrData {
  score: EfvrPoint[];
  upper: EfvrPoint[];
  lower: EfvrPoint[];
  mid: EfvrPoint[];
  accumulation: Array<{ d: string; value: number }>;
  pocketPivot: Array<{ d: string; value: number }>;
}

/** EFVR score and bands clipped to the visible timeframe. */
export function buildEfvr(
  record: IndexRecord,
  tf: Timeframe,
): EfvrData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;
  const full = toPoints(record.series);
  const volume = new Map(record.volumeSeries ?? []);
  const bars: Bar[] = full.map((point) => ({
    d: point.d,
    o: point.o,
    h: point.h,
    l: point.l,
    c: point.v,
    a: point.v,
    v: volume.get(point.d) ?? 0,
  }));
  const series = efvrSeries(bars);
  const from = price[0].d;
  const to = price[price.length - 1].d;
  const clip = (values: Array<number | null>): EfvrPoint[] => {
    const out: EfvrPoint[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const value = values[i];
      if (value === null) continue;
      if (full[i].d < from) continue;
      if (full[i].d > to) break;
      out.push({ d: full[i].d, v: value });
    }
    return out;
  };
  const score = clip(series.score);
  if (!score.length) return null;
  return {
    score,
    upper: clip(series.upper),
    lower: clip(series.lower),
    mid: clip(series.mid),
    accumulation: full
      .map((point, i) => ({ d: point.d, value: series.accumulation[i] ? 1 : 0 }))
      .filter((point) => point.d >= from && point.d <= to),
    pocketPivot: full
      .map((point, i) => ({ d: point.d, value: series.pocketPivot[i] ? 1 : 0 }))
      .filter((point) => point.d >= from && point.d <= to),
  };
}

export interface SqueezePoint {
  d: string;
  state: number;
}

export interface RsiRocPoint {
  d: string;
  v: number;
}

export interface RsiRocData {
  points: RsiRocPoint[];
  /** Latest RSI(3) of ROC(1) in the visible window. */
  last: number | null;
  /** Latest 1-session ROC in the visible window, in percent. */
  lastRoc: number | null;
}

/** RSI(3) of 1-session ROC (the Linda core), clipped to the visible timeframe. */
export function buildRsiRoc(
  record: IndexRecord,
  tf: Timeframe,
): RsiRocData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;

  const full = toPoints(record.series);
  const closes = full.map((p) => p.v);
  const rocSeries = rocCalc(closes, 1);
  const rsiSeries = rsiCalc(rocSeries, 3);
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const points: RsiRocPoint[] = [];
  let last: number | null = null;
  let lastRoc: number | null = null;
  for (let i = 0; i < full.length; i += 1) {
    const d = full[i].d;
    if (d < from) continue;
    if (d > to) break;
    const value = rsiSeries[i];
    if (value !== null) {
      points.push({ d, v: value });
      last = value;
    }
    const rocValue = rocSeries[i];
    if (rocValue !== null) lastRoc = rocValue;
  }
  if (!points.length) return null;
  return { points, last, lastRoc };
}

export interface RsPoint {
  d: string;
  v: number;
}

/** Index/SPY relative-strength line clipped to the visible timeframe. */
export function buildRs(record: IndexRecord, tf: Timeframe): RsPoint[] | null {
  const raw = record.rsSeries;
  if (!raw?.length) return null;
  const window = windowFor(tf);
  let start = 0;
  if (window === 'ytd') {
    const year = raw[raw.length - 1][0].slice(0, 4);
    const index = raw.findIndex(([d]) => d >= `${year}-01-01`);
    if (index >= 0) start = Math.max(0, index - 1);
  } else if (window !== 'all') {
    start = Math.max(0, raw.length - 1 - window);
  }
  return raw.slice(start).map(([d, v]) => ({ d, v }));
}

export interface ZvrPoint {
  d: string;
  v: number;
  category: ZvrCategory;
}

export interface ZvrData {
  points: ZvrPoint[];
  last: number | null;
  category: ZvrCategory | null;
}

/**
 * ZVR on the full series, clipped to the visible timeframe.
 *
 * Index snapshots carry aggregate constituent volume; symbol charts build the
 * same series from their own OHLCV bars.
 */
export function buildZvr(record: IndexRecord, tf: Timeframe): ZvrData | null {
  const volumeSeries = record.volumeSeries;
  if (!volumeSeries?.length) return null;
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;

  const values = zvr(
    volumeSeries.map(([, value]) => value),
    ZVR_SPEC.lookbackDays,
  );
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const points: ZvrPoint[] = [];
  let last: number | null = null;
  let category: ZvrCategory | null = null;
  for (let i = 0; i < volumeSeries.length; i += 1) {
    const d = volumeSeries[i][0];
    if (d < from) continue;
    if (d > to) break;
    const value = values[i];
    if (value === null) continue;
    const kind = zvrCategory(value);
    if (kind === null) continue;
    points.push({ d, v: value, category: kind });
    last = value;
    category = kind;
  }
  if (!points.length) return null;
  return { points, last, category };
}

export interface RtPoint {
  d: string;
  v: number;
}

export interface RtCoreData {
  /** RT is used only for the per-bar regime tint. */
  rt: RtPoint[];
  short: RtPoint[];
  long: RtPoint[];
  /** Current setup state on the latest visible bar. */
  pullback: boolean;
  extreme: boolean;
  squeeze: SqueezePoint[];
  latestSqueeze: number | null;
}

/** Relative Timing Core on the full series, clipped to the visible timeframe. */
export function buildRtCore(record: IndexRecord, tf: Timeframe): RtCoreData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;

  const full = toPoints(record.series);
  const { rt, short, long, pullback, extreme, squeeze } = relativeTimingCore(
    full.map((p) => p.v),
    full.map((p) => p.h),
    full.map((p) => p.l),
  );
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const rtPoints: RtPoint[] = [];
  const shortPoints: RtPoint[] = [];
  const longPoints: RtPoint[] = [];
  const squeezePoints: SqueezePoint[] = [];
  let latestPullback = false;
  let latestExtreme = false;
  let latestSqueeze: number | null = null;
  for (let i = 0; i < full.length; i += 1) {
    const d = full[i].d;
    if (d < from) continue;
    if (d > to) break;
    if (rt[i] !== null) rtPoints.push({ d, v: rt[i] as number });
    if (short[i] !== null) shortPoints.push({ d, v: short[i] as number });
    if (long[i] !== null) longPoints.push({ d, v: long[i] as number });
    if (pullback[i] !== null) latestPullback = pullback[i] as boolean;
    if (extreme[i] !== null) latestExtreme = extreme[i] as boolean;
    if (squeeze[i] !== null) {
      squeezePoints.push({ d, state: squeeze[i] as number });
      latestSqueeze = squeeze[i] as number;
    }
  }
  if (!rtPoints.length) return null;
  return {
    rt: rtPoints,
    short: shortPoints,
    long: longPoints,
    pullback: latestPullback,
    extreme: latestExtreme,
    squeeze: squeezePoints,
    latestSqueeze,
  };
}

/** ATR Pullback series clipped to the visible timeframe. */
export function buildAtrPullback(
  record: IndexRecord,
  tf: Timeframe,
): AtrPullbackData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;
  const full = toPoints(record.series);
  const volume = new Map(record.volumeSeries ?? []);
  const bars: Bar[] = full.map((point) => ({
    d: point.d,
    o: point.o,
    h: point.h,
    l: point.l,
    c: point.v,
    a: point.v,
    v: volume.get(point.d) ?? 0,
  }));
  const series = atrPullbackSeries(bars);
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const clip = (values: Array<number | null>): AtrPullbackPoint[] => {
    const out: AtrPullbackPoint[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const value = values[i];
      if (value === null) continue;
      const date = full[i].d;
      if (date < from) continue;
      if (date > to) break;
      out.push({ d: date, v: value });
    }
    return out;
  };

  const atr = clip(series.atr);
  if (!atr.length) return null;
  const events: AtrPullbackEvent[] = [];
  for (let i = 0; i < full.length; i += 1) {
    const date = full[i].d;
    if (date < from) continue;
    if (date > to) break;
    if (series.crawl[i]) events.push({ d: date, kind: 'crawl' });
    if (series.almostCrawl[i]) events.push({ d: date, kind: 'almostCrawl' });
    if (series.pullback[i]) events.push({ d: date, kind: 'pullback' });
  }
  const last = full.length - 1;
  return {
    atr,
    average: clip(series.average),
    upper: clip(series.upper),
    lower: clip(series.lower),
    crawlThreshold: clip(series.crawlThreshold),
    almostCrawlThreshold: clip(series.almostCrawlThreshold),
    events,
    last: {
      atr: series.atr[last] ?? null,
      average: series.average[last] ?? null,
      crawl: series.crawl[last] === true,
      almostCrawl: series.almostCrawl[last] === true,
      pullback: series.pullback[last] === true,
      any: series.any[last] === true,
    },
  };
}

/** KST, signal, histogram and confirmed pivots clipped to the visible range. */
export function buildKst(record: IndexRecord, tf: Timeframe): KstData | null {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (price.length < 2) return null;
  const full = toPoints(record.series);
  const bars: Bar[] = full.map((point) => ({
    d: point.d,
    o: point.o,
    h: point.h,
    l: point.l,
    c: point.v,
    a: point.v,
    v: 0,
  }));
  const series = kstSeries(bars);
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const clip = (values: Array<number | null>): KstPoint[] => {
    const out: KstPoint[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const value = values[i];
      if (value === null) continue;
      const date = full[i].d;
      if (date < from) continue;
      if (date > to) break;
      out.push({ d: date, v: value });
    }
    return out;
  };

  const kst = clip(series.kst);
  if (!kst.length) return null;
  const hist: KstHistPoint[] = [];
  for (let i = 0; i < full.length; i += 1) {
    const value = series.hist[i];
    if (value === null) continue;
    const date = full[i].d;
    if (date < from) continue;
    if (date > to) break;
    hist.push({
      d: date,
      v: value,
      accel: histogramAcceleration(i > 0 ? series.hist[i - 1] : null, value),
    });
  }
  const pivotHigh: KstPivot[] = [];
  const pivotLow: KstPivot[] = [];
  for (let i = KST_SPEC.pivotRight; i < full.length; i += 1) {
    const date = full[i].d;
    if (date < from || date > to) continue;
    const high = series.pivotHigh[i];
    const low = series.pivotLow[i];
    const pivotIndex = i - KST_SPEC.pivotRight;
    if (high !== null) pivotHigh.push({ d: date, v: high, pivotIndex });
    if (low !== null) pivotLow.push({ d: date, v: low, pivotIndex });
  }
  const last = full.length - 1;
  return {
    kst,
    signal: clip(series.signal),
    hist,
    pivotHigh,
    pivotLow,
    last: {
      kst: series.kst[last] ?? null,
      signal: series.signal[last] ?? null,
      hist: series.hist[last] ?? null,
    },
  };
}

export function buildChart(
  record: IndexRecord,
  tf: Timeframe,
  mode: MaMode,
): { price: SeriesPoint[]; overlays: Overlay[] } {
  const price = sliceWindow(visiblePoints(record), windowFor(tf));
  if (mode === 'off' || price.length < 2) return { price, overlays: [] };

  const full = toPoints(record.series);
  const values = full.map((p) => p.v);
  const from = price[0].d;
  const to = price[price.length - 1].d;

  const overlays: Overlay[] = specsFor(mode).map((spec) => {
    const series = average(values, spec);
    const points: Array<{ d: string; v: number }> = [];
    for (let i = 0; i < full.length; i += 1) {
      const v = series[i];
      if (v === null || v === undefined) continue;
      const d = full[i].d;
      if (d < from) continue;
      if (d > to) break;
      points.push({ d, v });
    }
    return {
      key: spec.key,
      label: spec.label,
      color: spec.color,
      points,
      last: points.length ? points[points.length - 1].v : null,
    };
  });

  return { price, overlays };
}
