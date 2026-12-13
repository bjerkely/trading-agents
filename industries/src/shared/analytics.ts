import type { SeriesPoint } from './index-engine.ts';

export function lastValue(series: SeriesPoint[]): number | null {
  return series.length ? series[series.length - 1].v : null;
}

/** Return over N trading days (N=1 is daily change). */
export function changeOver(series: SeriesPoint[], n: number): number | null {
  if (series.length < 2) return null;
  const end = series.length - 1;
  const start = Math.max(0, end - n);
  const from = series[start].v;
  const to = series[end].v;
  if (!from || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  return to / from - 1;
}

export function ytdChange(series: SeriesPoint[]): number | null {
  if (series.length < 2) return null;
  const end = series[series.length - 1];
  const year = end.d.slice(0, 4);
  const priorYear = String(Number(year) - 1);
  // Last close of the previous year, or the first point if the series starts this year.
  let baseIdx = -1;
  for (let i = 0; i < series.length; i += 1) {
    if (series[i].d.startsWith(priorYear)) baseIdx = i;
    else if (series[i].d.startsWith(year)) break;
  }
  const from = series[baseIdx >= 0 ? baseIdx : 0].v;
  if (!from) return null;
  return end.v / from - 1;
}

export function dailyReturns(series: SeriesPoint[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < series.length; i += 1) {
    const a = series[i - 1].v;
    const b = series[i].v;
    if (a > 0 && b > 0) out.push(Math.log(b / a));
  }
  return out;
}

export function annualizedVol(series: SeriesPoint[], window = 252): number | null {
  const rets = dailyReturns(series).slice(-window);
  if (rets.length < 10) return null;
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252);
}

/** Max peak-to-trough drawdown over the window, as a negative fraction. */
export function maxDrawdown(series: SeriesPoint[], window = 252): number | null {
  const pts = series.slice(-window);
  if (pts.length < 2) return null;
  let peak = pts[0].v;
  let worst = 0;
  for (const p of pts) {
    if (p.v > peak) peak = p.v;
    const dd = p.v / peak - 1;
    if (dd < worst) worst = dd;
  }
  return worst;
}

export function sliceWindow(series: SeriesPoint[], bars: number | 'ytd' | 'all'): SeriesPoint[] {
  if (bars === 'all') return series;
  if (bars === 'ytd') {
    if (!series.length) return series;
    const year = series[series.length - 1].d.slice(0, 4);
    const startYear = `${year}-01-01`;
    let idx = series.findIndex((p) => p.d >= startYear);
    if (idx < 0) return series;
    idx = Math.max(0, idx - 1); // include one anchor point for continuity
    return series.slice(idx);
  }
  const start = Math.max(0, series.length - 1 - bars);
  return series.slice(start);
}

export function periodChange(points: Array<{ v: number }>): number | null {
  if (points.length < 2) return null;
  const from = points[0].v;
  const to = points[points.length - 1].v;
  if (!from) return null;
  return to / from - 1;
}

export function round(value: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Arithmetic mean of the available values, ignoring nulls and non-finite entries. */
export function averageBeta(values: Array<number | null>): number | null {
  let total = 0;
  let count = 0;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    total += value;
    count += 1;
  }
  return count ? round(total / count, 3) : null;
}

