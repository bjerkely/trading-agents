/** Anchored VWAP with ADR bands, ported from references/My AVWAP.txt. */
import type { Bar } from './types.ts';
import { smaNullable, trueRange } from './indicators.ts';

export type AvwapAnchor =
  | '1y-high' | '1y-low'
  | '6m-high' | '6m-low'
  | '3m-high' | '3m-low'
  | 'year' | 'manual' | 'gap-up';

export interface AvwapOptions {
  anchor?: AvwapAnchor;
  anchorDate?: string | null;
  adrMultiplier?: number;
}

export interface AvwapSeries {
  center: Array<number | null>;
  upper: Array<number | null>;
  lower: Array<number | null>;
  anchorDate: string | null;
}

export interface AvwapAlertState {
  center: number | null;
  upper: number | null;
  lower: number | null;
  anchorDate: string | null;
  insideBand: boolean;
  aboveBand: boolean;
  belowBand: boolean;
  /** Closes more than 2 ATR below the gap-up AVWAP center. */
  gapAtrBreaches: number;
  gapAtrAlert: boolean;
}

export const AVWAP_SPEC = {
  anchor: '1y-high' as AvwapAnchor,
  adrMultiplier: 0.5,
  adrLength: 20,
};

export const AVWAP_ANCHORS: Array<{ id: AvwapAnchor; label: string }> = [
  { id: '1y-high', label: '1Y high' },
  { id: '1y-low', label: '1Y low' },
  { id: '6m-high', label: '6M high' },
  { id: '6m-low', label: '6M low' },
  { id: '3m-high', label: '3M high' },
  { id: '3m-low', label: '3M low' },
  { id: 'year', label: 'First day of year' },
  { id: 'manual', label: 'Manual date' },
  { id: 'gap-up', label: 'Gap-up date' },
];

function rma(values: Array<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length <= period) return out;
  const seed = values.slice(1, period + 1);
  if (seed.some((value) => value === null)) return out;
  let previous = seed.reduce<number>((sum, value) => sum + (value ?? 0), 0) / period;
  out[period] = previous;
  for (let i = period + 1; i < values.length; i += 1) {
    if (values[i] === null) continue;
    previous = (previous * (period - 1) + (values[i] as number)) / period;
    out[i] = previous;
  }
  return out;
}

function zvrAt(bars: Bar[], index: number, lookback = 30): number | null {
  if (index < lookback || index >= bars.length) return null;
  let sum = 0;
  for (let i = index - lookback; i < index; i += 1) sum += bars[i].v;
  const average = sum / lookback;
  return average > 0 ? (bars[index].v / average) * 100 : null;
}

const WINDOWS: Record<string, number> = {
  '1y-high': 252, '1y-low': 252,
  '6m-high': 126, '6m-low': 126,
  '3m-high': 63, '3m-low': 63,
};

function gapUpAnchorIndex(bars: Bar[]): number {
  let latest = -1;
  for (let i = 1; i < bars.length; i += 1) {
    const gap = bars[i].o / bars[i - 1].h - 1;
    const closeMove = bars[i].c / bars[i - 1].c - 1;
    const zvr = zvrAt(bars, i);
    if (gap >= 0.04 && closeMove >= 0.04 && bars[i].v >= 1_000_000
        && zvr !== null && zvr >= 200) {
      latest = i;
    }
  }
  if (latest >= 0) {
    const gapLow = bars[latest].l;
    for (let i = latest + 1; i < bars.length; i += 1) {
      if (bars[i].c <= gapLow) return -1;
    }
  }
  return latest;
}

function anchorIndex(
  bars: Bar[],
  anchor: AvwapAnchor,
  manualDate: string | null | undefined,
): number {
  if (!bars.length) return -1;
  if (anchor === 'manual') {
    if (!manualDate) return -1;
    const index = bars.findIndex((bar) => bar.d >= manualDate);
    return index < 0 ? -1 : index;
  }
  if (anchor === 'gap-up') return gapUpAnchorIndex(bars);
  if (anchor === 'year') {
    const year = bars[bars.length - 1].d.slice(0, 4);
    const index = bars.findIndex((bar) => bar.d.startsWith(year));
    return index < 0 ? 0 : index;
  }
  const window = WINDOWS[anchor] ?? 252;
  const start = Math.max(0, bars.length - window);
  const useLow = anchor.endsWith('low');
  let best = start;
  for (let i = start + 1; i < bars.length; i += 1) {
    if (useLow ? bars[i].l < bars[best].l : bars[i].h > bars[best].h) best = i;
  }
  return best;
}

export function avwapSeries(
  bars: Bar[],
  options: AvwapOptions = {},
): AvwapSeries {
  const anchor = options.anchor ?? AVWAP_SPEC.anchor;
  const multiplier = options.adrMultiplier ?? AVWAP_SPEC.adrMultiplier;
  const center: Array<number | null> = new Array(bars.length).fill(null);
  const upper: Array<number | null> = new Array(bars.length).fill(null);
  const lower: Array<number | null> = new Array(bars.length).fill(null);
  const start = anchorIndex(bars, anchor, options.anchorDate);
  if (start < 0) return { center, upper, lower, anchorDate: null };

  const ranges = bars.map((bar) => bar.h - bar.l);
  const adr = smaNullable(ranges, AVWAP_SPEC.adrLength);
  let pv = 0;
  let volume = 0;
  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    const price = (bar.h + bar.l + bar.c) / 3;
    pv += price * bar.v;
    volume += bar.v;
    if (volume <= 0) continue;
    const value = pv / volume;
    center[i] = value;
    const previous = i > 0 ? adr[i - 1] : null;
    if (previous === null) continue;
    const width = value * (previous / 100) * multiplier;
    upper[i] = value + width;
    lower[i] = value - width;
  }
  return { center, upper, lower, anchorDate: bars[start].d };
}

export function avwapAlertState(
  bars: Bar[],
  options: AvwapOptions = {},
): AvwapAlertState {
  if (!bars.length) {
    return {
      center: null, upper: null, lower: null, anchorDate: null,
      insideBand: false, aboveBand: false, belowBand: false,
      gapAtrBreaches: 0, gapAtrAlert: false,
    };
  }
  const series = avwapSeries(bars, options);
  const last = bars.length - 1;
  const value = series.center[last];
  const highBand = series.upper[last];
  const lowBand = series.lower[last];
  const valid = value !== null && highBand !== null && lowBand !== null;
  const gapIndex = gapUpAnchorIndex(bars);
  let gapAtrBreaches = 0;
  if (gapIndex >= 0) {
    const atr = rma(
      trueRange(
        bars.map((bar) => bar.h),
        bars.map((bar) => bar.l),
        bars.map((bar) => bar.c),
      ),
      14,
    );
    let pv = 0;
    let volume = 0;
    for (let i = gapIndex; i < bars.length; i += 1) {
      const bar = bars[i];
      pv += ((bar.h + bar.l + bar.c) / 3) * bar.v;
      volume += bar.v;
      if (volume <= 0 || atr[i] === null) continue;
      if (bar.c < pv / volume - 2 * (atr[i] as number)) gapAtrBreaches += 1;
    }
  }
  return {
    center: value,
    upper: highBand,
    lower: lowBand,
    anchorDate: series.anchorDate,
    insideBand: valid && bars[last].h >= (lowBand as number)
      && bars[last].l <= (highBand as number),
    aboveBand: valid && bars[last].c > (highBand as number),
    belowBand: valid && bars[last].c < (lowBand as number),
    gapAtrBreaches,
    gapAtrAlert: gapIndex >= 0 && gapAtrBreaches >= 2,
  };
}
