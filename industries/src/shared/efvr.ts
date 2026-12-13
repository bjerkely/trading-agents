/** Effort vs Result (EFVR) score, bands and the reference alert set. */
import type { Bar } from './types.ts';
import { ema, roc, rsi, smaNullable, trueRange } from './indicators.ts';

export const EFVR_SPEC = {
  volLength: 20,
  atrLength: 14,
  bandLength: 20,
  accLookback: 15,
  accRequired: 10,
  accHold: 21,
  threshold: 1.4,
  holdBars: 3,
  maxLookback: 100,
  scoreSmaThreshold: 0.98,
  rangeLookback: 20,
  rangePct: 20,
  ppLookback: 10,
  ppStreakLookback: 10,
  pinLow: 30,
  pinHigh: 70,
  narrowPct: 1,
  cvLength: 10,
  cvRocLength: 12,
  cvLookback: 10,
  epsilon: 0.01,
} as const;

export type EfvrOptions = Partial<typeof EFVR_SPEC>;

export interface EfvrSeries {
  score: Array<number | null>;
  upper: Array<number | null>;
  lower: Array<number | null>;
  mid: Array<number | null>;
  accumulation: boolean[];
  pocketPivot: boolean[];
  greenDot: boolean[];
  redDot: boolean[];
}

/** Completed pocket pivots per lookback window, newest bar last. */
export interface PocketCounts {
  d10: number;
  d25: number;
  d65: number;
  d100: number;
  d200: number;
}

export const POCKET_LOOKBACKS = [10, 25, 65, 100, 200] as const;

export function pocketPivotCounts(series: EfvrSeries): PocketCounts {
  const total = series.pocketPivot.length;
  const count = (lookback: number): number => {
    let n = 0;
    for (let i = Math.max(0, total - lookback); i < total; i += 1) {
      if (series.pocketPivot[i]) n += 1;
    }
    return n;
  };
  return {
    d10: count(POCKET_LOOKBACKS[0]),
    d25: count(POCKET_LOOKBACKS[1]),
    d65: count(POCKET_LOOKBACKS[2]),
    d100: count(POCKET_LOOKBACKS[3]),
    d200: count(POCKET_LOOKBACKS[4]),
  };
}

export interface EfvrAlertState {
  score: number | null;
  upper: number | null;
  lower: number | null;
  mid: number | null;
  accumulation: boolean;
  accumulationBars: number;
  pocketPivot: boolean;
  pocketStreak: number;
  greenDot: boolean;
  redDot: boolean;
  narrowRange: boolean;
  priceRange: boolean;
  scoreCross: boolean;
  scoreCrossBarsAgo: number | null;
  hold: boolean;
  greatest: boolean;
  scoreSma: boolean;
  cvLow: boolean;
}

function rma(values: Array<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length <= period) return out;
  const seed = values.slice(1, period + 1);
  if (seed.some((value) => value === null)) return out;
  let previous = seed.reduce<number>((sum, value) => sum + (value ?? 0), 0) / period;
  out[period] = previous;
  for (let i = period + 1; i < values.length; i += 1) {
    const value = values[i];
    if (value === null) continue;
    previous = (previous * (period - 1) + value) / period;
    out[i] = previous;
  }
  return out;
}

function rollingExtreme(
  values: Array<number | null>,
  period: number,
  kind: 'high' | 'low',
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let best: number | null = null;
    for (let j = i - period + 1; j <= i; j += 1) {
      const value = values[j];
      if (value === null) continue;
      best = best === null ? value : kind === 'high'
        ? Math.max(best, value) : Math.min(best, value);
    }
    out[i] = best;
  }
  return out;
}

export function efvrSeries(
  bars: Bar[],
  options: EfvrOptions = {},
): EfvrSeries {
  const spec = { ...EFVR_SPEC, ...options };
  const volumes = bars.map((bar) => bar.v);
  const closes = bars.map((bar) => bar.c);
  const volSma = smaNullable(volumes, spec.volLength);
  const tr = trueRange(
    bars.map((bar) => bar.h),
    bars.map((bar) => bar.l),
    closes,
  );
  const atr = rma(tr, spec.atrLength);
  const score = bars.map((_, i) => {
    const base = volSma[i];
    const range = atr[i];
    const trValue = tr[i];
    if (base === null || range === null || trValue === null || base <= 0) return null;
    const volBase = bars[i].v / Math.max(base, 1);
    const rangeBase = trValue / Math.max(range, spec.epsilon);
    return volBase / Math.max(rangeBase, spec.epsilon);
  });
  const upper = rollingExtreme(score, spec.bandLength, 'high');
  const lower = rollingExtreme(score, spec.bandLength, 'low');
  const mid = smaNullable(score, spec.bandLength);
  const accumulation: boolean[] = new Array(bars.length).fill(false);
  const pocketPivot: boolean[] = new Array(bars.length).fill(false);
  const greenDot: boolean[] = new Array(bars.length).fill(false);
  const redDot: boolean[] = new Array(bars.length).fill(false);
  let accHold = 0;
  for (let i = 0; i < bars.length; i += 1) {
    const value = score[i];
    const middle = mid[i];
    let aboveCount = 0;
    if (i >= spec.accLookback - 1) {
      for (let j = i - spec.accLookback + 1; j <= i; j += 1) {
        if (score[j] !== null && mid[j] !== null && (score[j] as number) > (mid[j] as number)) {
          aboveCount += 1;
        }
      }
    }
    accHold = aboveCount >= spec.accRequired ? spec.accHold : Math.max(accHold - 1, 0);
    accumulation[i] = accHold > 0;
    if (i >= 1) {
      let maxDown = 0;
      for (let j = Math.max(1, i - spec.ppLookback); j < i; j += 1) {
        if (bars[j].c < bars[j - 1].c) maxDown = Math.max(maxDown, bars[j].v);
      }
      pocketPivot[i] = bars[i].c > bars[i - 1].c && bars[i].v > maxDown;
    }
    if (value !== null) {
      greenDot[i] = false;
      redDot[i] = false;
    }
  }
  const rsiRoc = rsi(roc(closes, 1), 3);
  for (let i = 0; i < bars.length; i += 1) {
    const value = rsiRoc[i];
    greenDot[i] = value !== null && value > spec.pinHigh;
    redDot[i] = value !== null && value < spec.pinLow;
  }
  return { score, upper, lower, mid, accumulation, pocketPivot, greenDot, redDot };
}

export function efvrAlertState(
  bars: Bar[],
  options: EfvrOptions = {},
): EfvrAlertState {
  const spec = { ...EFVR_SPEC, ...options };
  const empty: EfvrAlertState = {
    score: null, upper: null, lower: null, mid: null,
    accumulation: false, accumulationBars: 0,
    pocketPivot: false, pocketStreak: 0, greenDot: false, redDot: false,
    narrowRange: false, priceRange: false,
    scoreCross: false, scoreCrossBarsAgo: null,
    hold: false, greatest: false, scoreSma: false, cvLow: false,
  };
  if (!bars.length) return empty;
  const series = efvrSeries(bars, spec);
  const n = bars.length;
  const last = n - 1;
  let scoreCrossBarsAgo: number | null = null;
  for (let i = n - 1; i >= 1; i -= 1) {
    const previous = series.score[i - 1];
    const current = series.score[i];
    if (previous !== null && current !== null
      && previous <= spec.threshold && current > spec.threshold) {
      scoreCrossBarsAgo = last - i;
      break;
    }
  }
  let greatest = false;
  const score = series.score[last];
  if (score !== null) {
    greatest = true;
    for (let i = Math.max(0, last - spec.maxLookback + 1); i < last; i += 1) {
      const prior = series.score[i];
      if (prior !== null && prior >= score) { greatest = false; break; }
    }
  }
  let pocketStreak = 0;
  let run = 0;
  for (let i = Math.max(0, last - spec.ppStreakLookback + 1); i <= last; i += 1) {
    run = series.pocketPivot[i] ? run + 1 : 0;
    pocketStreak = Math.max(pocketStreak, run);
  }
  const lastClose = bars[last].c;
  const reference = n >= spec.rangeLookback ? bars[last - spec.rangeLookback + 1].c : null;
  let priceRange = false;
  if (reference !== null && reference > 0) {
    let high = -Infinity; let low = Infinity;
    for (let i = last - spec.rangeLookback + 1; i <= last; i += 1) {
      high = Math.max(high, bars[i].h);
      low = Math.min(low, bars[i].l);
    }
    priceRange = high <= reference * (1 + spec.rangePct / 100)
      && low >= reference * (1 - spec.rangePct / 100);
  }
  const narrowRange = bars[last].o !== 0
    && 100 * Math.abs(lastClose - bars[last].o) / bars[last].o < spec.narrowPct;
  const range = bars.map((bar) => bar.h - bar.l);
  const cvBase = ema(range, spec.cvLength);
  const cv = roc(cvBase, spec.cvRocLength);
  let cvLow = false;
  if (cv[last] !== null && last >= spec.cvLookback - 1) {
    cvLow = true;
    for (let i = last - spec.cvLookback + 1; i <= last; i += 1) {
      if (cv[i] !== null && (cv[i] as number) < (cv[last] as number)) { cvLow = false; break; }
    }
  }
  let accumulationBars = 0;
  for (let i = last; i >= 0 && series.accumulation[i]; i -= 1) accumulationBars += 1;
  const mid = series.mid[last];
  return {
    score,
    upper: series.upper[last],
    lower: series.lower[last],
    mid,
    accumulation: series.accumulation[last] ?? false,
    accumulationBars,
    pocketPivot: series.pocketPivot[last] ?? false,
    pocketStreak,
    greenDot: series.greenDot[last] ?? false,
    redDot: series.redDot[last] ?? false,
    narrowRange,
    priceRange,
    scoreCross: scoreCrossBarsAgo !== null && scoreCrossBarsAgo === 0,
    scoreCrossBarsAgo,
    hold: scoreCrossBarsAgo !== null && scoreCrossBarsAgo <= spec.holdBars,
    greatest,
    scoreSma: mid !== null && mid > spec.scoreSmaThreshold,
    cvLow,
  };
}
