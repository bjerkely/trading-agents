/**
 * Moving averages used by the charts.
 *
 * The 10/21/55 trio is simple (SMA); the Guppy Multiple Moving Average set is
 * exponential (EMA), which is the conventional GMMA definition.
 *
 * Every function returns an array aligned 1:1 with the input values and `null`
 * for the warm-up prefix, so callers can slice by index/date safely.
 */
import type { MaMode } from './types.ts';

export type AverageKind = 'sma' | 'ema';

export interface AverageSpec {
  key: string;
  label: string;
  period: number;
  kind: AverageKind;
  color: string;
  band?: 'short' | 'long';
}

export function sma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  seed /= period;
  out[period - 1] = seed;
  const k = 2 / (period + 1);
  let prev = seed;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function average(values: number[], spec: Pick<AverageSpec, 'period' | 'kind'>): Array<number | null> {
  return spec.kind === 'ema' ? ema(values, spec.period) : sma(values, spec.period);
}

/** 10/21/55 simple averages. */
export const TRIO_SPECS: AverageSpec[] = [
  { key: 'ma10', label: 'MA10', period: 10, kind: 'sma', color: 'rgba(242,181,68,0.6)' },
  { key: 'ma21', label: 'MA21', period: 21, kind: 'sma', color: 'rgba(91,140,255,0.6)' },
  { key: 'ma55', label: 'MA55', period: 55, kind: 'sma', color: 'rgba(168,85,247,0.6)' },
];

export const GUPPY_SHORT_PERIODS = [3, 5, 8, 10, 12, 15];
export const GUPPY_LONG_PERIODS = [30, 35, 40, 45, 50, 60];

const GUPPY_SHORT_COLORS = ['#22c55e', '#4ade80', '#a3e635', '#facc15', '#fbbf24', '#fb923c'];
const GUPPY_LONG_COLORS = ['#38bdf8', '#60a5fa', '#818cf8', '#a78bfa', '#c084fc', '#e879f9'];

/** The 12-line Guppy Multiple Moving Average set. */
export const GUPPY_SPECS: AverageSpec[] = [
  ...GUPPY_SHORT_PERIODS.map((period, i) => ({
    key: `guppy-${period}`,
    label: `${period} EMA`,
    period,
    kind: 'ema' as const,
    color: GUPPY_SHORT_COLORS[i],
    band: 'short' as const,
  })),
  ...GUPPY_LONG_PERIODS.map((period, i) => ({
    key: `guppy-${period}`,
    label: `${period} EMA`,
    period,
    kind: 'ema' as const,
    color: GUPPY_LONG_COLORS[i],
    band: 'long' as const,
  })),
];

export function specsFor(mode: MaMode): AverageSpec[] {
  if (mode === 'trio') return TRIO_SPECS;
  if (mode === 'guppy') return GUPPY_SPECS;
  return [];
}

/** Standard MACD parameters. */
export const MACD_SPEC = { fast: 12, slow: 26, signal: 9 } as const;

export type HistAcceleration = 'accelerating' | 'decelerating' | 'flat';

/**
 * Histogram acceleration relative to the previous bar.
 *
 * Accelerating means momentum is moving away from zero (positive and rising,
 * or negative and falling); decelerating means it is moving toward zero.
 */
export function histogramAcceleration(
  previous: number | null,
  value: number,
): HistAcceleration {
  if (previous === null || value === previous) return 'flat';
  const away = value >= 0 ? value > previous : value < previous;
  return away ? 'accelerating' : 'decelerating';
}

export interface MacdSeries {
  macd: Array<number | null>;
  signal: Array<number | null>;
  hist: Array<number | null>;
}

/**
 * MACD(fast, slow, signal), aligned 1:1 with `values`.
 *
 * The signal EMA is computed only over the contiguous valid MACD segment, so
 * its warm-up is `slow - 1 + signal - 1` rather than a shifted guess.
 */
export function macd(
  values: number[],
  fast: number = MACD_SPEC.fast,
  slow: number = MACD_SPEC.slow,
  signal: number = MACD_SPEC.signal,
): MacdSeries {
  const n = values.length;
  const macdOut: Array<number | null> = new Array(n).fill(null);
  const signalOut: Array<number | null> = new Array(n).fill(null);
  const histOut: Array<number | null> = new Array(n).fill(null);
  if (fast <= 0 || slow <= 0 || signal <= 0 || n === 0) {
    return { macd: macdOut, signal: signalOut, hist: histOut };
  }

  const fastLine = ema(values, fast);
  const slowLine = ema(values, slow);
  for (let i = 0; i < n; i += 1) {
    const f = fastLine[i];
    const s = slowLine[i];
    if (f !== null && s !== null) macdOut[i] = f - s;
  }

  const start = macdOut.findIndex((v) => v !== null);
  if (start < 0) return { macd: macdOut, signal: signalOut, hist: histOut };

  const segment = macdOut.slice(start).map((v) => v as number);
  const signalLine = ema(segment, signal);
  for (let j = 0; j < signalLine.length; j += 1) {
    const s = signalLine[j];
    if (s === null) continue;
    const idx = start + j;
    signalOut[idx] = s;
    histOut[idx] = (macdOut[idx] as number) - s;
  }
  return { macd: macdOut, signal: signalOut, hist: histOut };
}

/** DSS Bressert parameters (Pine: 10 / 9 / 5, 80 / 20). */
export const DSS_SPEC = {
  pds: 10,
  emaLength: 9,
  triggerLength: 5,
  overbought: 80,
  oversold: 20,
} as const;

/** Null-aware EMA: seeds on the first `period` valid values and carries through gaps. */
export function emaNullable(
  values: Array<number | null>,
  period: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let seedSum = 0;
  let seedCount = 0;

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (prev === null) {
      if (v === null) continue;
      seedSum += v;
      seedCount += 1;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
      continue;
    }
    if (v === null) {
      out[i] = prev;
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Stochastic %K over a window, clamped to 0–100; null for gaps/zero range. */
export function stochastic(
  source: Array<number | null>,
  high: Array<number | null>,
  low: Array<number | null>,
  length: number,
): Array<number | null> {
  const n = source.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (length <= 0) return out;

  for (let i = length - 1; i < n; i += 1) {
    const value = source[i];
    if (value === null) continue;
    let highest = -Infinity;
    let lowest = Infinity;
    let valid = true;
    for (let j = i - length + 1; j <= i; j += 1) {
      const h = high[j];
      const l = low[j];
      if (h === null || l === null) {
        valid = false;
        break;
      }
      if (h > highest) highest = h;
      if (l < lowest) lowest = l;
    }
    if (!valid) continue;
    const range = highest - lowest;
    if (range <= 0) continue;
    out[i] = Math.max(0, Math.min(100, (100 * (value - lowest)) / range));
  }
  return out;
}

export interface DssSeries {
  dss: Array<number | null>;
  trigger: Array<number | null>;
}

/**
 * DSS Bressert — double-smoothed stochastic on daily OHLC.
 *
 * The reference Pine script pulls 60-minute bars via security(); this port uses
 * the daily series because the industry snapshot is EOD.
 */
export function dss(
  closes: number[],
  highs: number[],
  lows: number[],
  pds: number = DSS_SPEC.pds,
  emaLength: number = DSS_SPEC.emaLength,
  triggerLength: number = DSS_SPEC.triggerLength,
): DssSeries {
  const pre = emaNullable(
    stochastic(closes, highs, lows, pds),
    emaLength,
  );
  const smooth = emaNullable(
    stochastic(pre, pre, pre, pds),
    emaLength,
  );
  return {
    dss: smooth,
    trigger: emaNullable(smooth, triggerLength),
  };
}

/** Rate of change in percent. Null entries propagate to the output. */
export function roc(
  values: Array<number | null>,
  length: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (length <= 0) return out;
  for (let i = length; i < values.length; i += 1) {
    const current = values[i];
    const previous = values[i - length];
    if (current === null || current === undefined
      || previous === null || previous === undefined) continue;
    if (previous <= 0) continue;
    out[i] = (current / previous - 1) * 100;
  }
  return out;
}

/**
 * On-balance volume: add the bar's volume on an up close, subtract it on a
 * down close, leave it unchanged when the close is flat.
 */
export function obv(closes: number[], volumes: number[]): number[] {
  const out: number[] = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i += 1) {
    const previous = out[i - 1];
    const volume = volumes[i] ?? 0;
    if (closes[i] > closes[i - 1]) out[i] = previous + volume;
    else if (closes[i] < closes[i - 1]) out[i] = previous - volume;
    else out[i] = previous;
  }
  return out;
}

/**
 * Wilder's smoothing (RMA) over a nullable series.
 *
 * Seeds with the SMA of the first `period` non-null values, then applies
 * `prev + (value - prev) / period`. A null resets the run, matching the
 * warm-up behaviour of Pine's `ta.rma`.
 */
export function rmaNullable(
  values: Array<number | null>,
  period: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  let count = 0;
  let previous: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value === null || value === undefined) {
      sum = 0;
      count = 0;
      previous = null;
      continue;
    }
    if (previous === null) {
      sum += value;
      count += 1;
      if (count === period) {
        previous = sum / period;
        out[i] = previous;
      }
    } else {
      previous += (value - previous) / period;
      out[i] = previous;
    }
  }
  return out;
}

/**
 * Arnaud Legoux Moving Average (Pine's `ta.alma`).
 *
 * The Gaussian weights run oldest -> newest across the window.
 */
export function alma(
  values: number[],
  period: number = 21,
  offset: number = 0.85,
  sigma: number = 6,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || sigma <= 0) return out;
  const m = Math.floor(offset * (period - 1));
  const s = period / sigma;
  const weights = new Array<number>(period);
  let norm = 0;
  for (let k = 0; k < period; k += 1) {
    const weight = Math.exp(-((k - m) ** 2) / (2 * s * s));
    weights[k] = weight;
    norm += weight;
  }
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    let valid = true;
    for (let k = 0; k < period; k += 1) {
      const value = values[i - (period - 1 - k)];
      if (value === null || value === undefined) {
        valid = false;
        break;
      }
      sum += weights[k] * value;
    }
    if (valid && norm > 0) out[i] = sum / norm;
  }
  return out;
}

/**
 * Relative Strength Index on a nullable series (Pine's `ta.rsi`).
 *
 * 100 when there are gains and no losses, 0 when there are losses and no
 * gains, and 50 for a perfectly flat run.
 */
export function rsi(
  values: Array<number | null>,
  period: number = 14,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;

  const gains: Array<number | null> = new Array(values.length).fill(null);
  const losses: Array<number | null> = new Array(values.length).fill(null);
  for (let i = 1; i < values.length; i += 1) {
    const current = values[i];
    const previous = values[i - 1];
    if (current === null || current === undefined
      || previous === null || previous === undefined) continue;
    const change = current - previous;
    gains[i] = Math.max(change, 0);
    losses[i] = Math.max(-change, 0);
  }

  const avgGain = rmaNullable(gains, period);
  const avgLoss = rmaNullable(losses, period);
  for (let i = 0; i < values.length; i += 1) {
    const gain = avgGain[i];
    const loss = avgLoss[i];
    if (gain === null || loss === null) continue;
    if (loss === 0) out[i] = gain === 0 ? 50 : 100;
    else if (gain === 0) out[i] = 0;
    else out[i] = 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/**
 * RAVI: RSI(period) of ALMA(source), rounded and clamped to 0..100.
 *
 * This matches the viewer's chart indicator so the Stocks tab and the RAVI
 * color mode agree.
 */
export function ravi(
  values: number[],
  almaPeriod: number = 21,
  offset: number = 0.85,
  sigma: number = 6,
  rsiPeriod: number = 21,
): Array<number | null> {
  return rsi(alma(values, almaPeriod, offset, sigma), rsiPeriod).map(
    (value) => (value === null ? null : Math.max(0, Math.min(100, Math.round(value)))),
  );
}

/** Population standard deviation over a window. */
export function stdev(
  values: number[],
  length: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (length <= 0) return out;
  for (let i = length - 1; i < values.length; i += 1) {
    let sum = 0;
    let sumSq = 0;
    for (let j = i - length + 1; j <= i; j += 1) {
      sum += values[j];
      sumSq += values[j] * values[j];
    }
    const mean = sum / length;
    out[i] = Math.sqrt(Math.max(0, sumSq / length - mean * mean));
  }
  return out;
}

/** True range; the first bar is null (no previous close). */
export function trueRange(
  highs: number[],
  lows: number[],
  closes: number[],
): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = 1; i < closes.length; i += 1) {
    out[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }
  return out;
}

/** SMA that propagates nulls (null if any point in the window is missing). */
export function smaNullable(
  values: Array<number | null>,
  period: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    let valid = true;
    for (let j = i - period + 1; j <= i; j += 1) {
      const value = values[j];
      if (value === null) {
        valid = false;
        break;
      }
      sum += value;
    }
    if (valid) out[i] = sum / period;
  }
  return out;
}

/** Relative Timing Core defaults from the reference Pine script. */
export const RT_SPEC = {
  shortRoc: [5, 10, 15] as const,
  shortSmooth: 5,
  longRoc: [20, 40, 60] as const,
  longSmooth: 13,
  sensitivity: 8,
  squeezeLength: 20,
  bbMult: 2,
  kcMultipliers: [1, 1.5, 2] as const,
  pullbackSlow: 7,
  pullbackShort: 15,
  pullbackLongIncrease: 20,
  pullbackMaxSpread: 12,
  extremeSlow: 15,
  extremeFastRatio: 0.6,
};

export interface RtCoreSeries {
  rt: Array<number | null>;
  short: Array<number | null>;
  long: Array<number | null>;
  /** 0=none, 1=low, 2=mid, 3=high; null during warm-up. */
  squeeze: Array<number | null>;
  pullback: Array<boolean | null>;
  extreme: Array<boolean | null>;
}

export function relativeTimingCore(
  closes: number[],
  highs: number[],
  lows: number[],
): RtCoreSeries {
  const shortRocs = RT_SPEC.shortRoc.map((length) => roc(closes, length));
  const rawShort: Array<number | null> = closes.map((_, i) => {
    const values = shortRocs.map((line) => line[i]);
    if (values.some((v) => v === null)) return null;
    return (values as number[]).reduce((n, v) => n + v, 0) / values.length;
  });
  const shortSmooth = emaNullable(rawShort, RT_SPEC.shortSmooth);
  const rt = shortSmooth.map((value) =>
    value === null
      ? null
      : 2 / (1 + Math.exp(-RT_SPEC.sensitivity * (value / 100))),
  );

  const longRocs = RT_SPEC.longRoc.map((length) => roc(closes, length));
  const rawLong: Array<number | null> = closes.map((_, i) => {
    const values = longRocs.map((line) => line[i]);
    if (values.some((v) => v === null)) return null;
    return (values as number[]).reduce((n, v) => n + v, 0) / values.length;
  });
  const longSmooth = emaNullable(rawLong, RT_SPEC.longSmooth);

  const basis = sma(closes, RT_SPEC.squeezeLength);
  const deviation = stdev(closes, RT_SPEC.squeezeLength);
  const atr = smaNullable(
    trueRange(highs, lows, closes),
    RT_SPEC.squeezeLength,
  );

  const squeeze: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i += 1) {
    const mid = basis[i];
    const dev = deviation[i];
    const avgTr = atr[i];
    if (mid === null || dev === null || avgTr === null) continue;

    const bbUpper = mid + RT_SPEC.bbMult * dev;
    const bbLower = mid - RT_SPEC.bbMult * dev;
    const kcUpperLow = mid + avgTr * RT_SPEC.kcMultipliers[2];
    const kcLowerLow = mid - avgTr * RT_SPEC.kcMultipliers[2];
    const kcUpperMid = mid + avgTr * RT_SPEC.kcMultipliers[1];
    const kcLowerMid = mid - avgTr * RT_SPEC.kcMultipliers[1];
    const kcUpperHigh = mid + avgTr * RT_SPEC.kcMultipliers[0];
    const kcLowerHigh = mid - avgTr * RT_SPEC.kcMultipliers[0];

    const noSqueeze = bbLower < kcLowerLow || bbUpper > kcUpperLow;
    const low = bbLower >= kcLowerLow || bbUpper <= kcUpperLow;
    const medium = bbLower >= kcLowerMid || bbUpper <= kcUpperMid;
    const high = bbLower >= kcLowerHigh || bbUpper <= kcUpperHigh;
    squeeze[i] = noSqueeze ? 0 : high ? 3 : medium ? 2 : low ? 1 : 0;
  }

  const pullback: Array<boolean | null> = new Array(closes.length).fill(null);
  const extreme: Array<boolean | null> = new Array(closes.length).fill(null);
  let longAtGreen: number | null = null;
  let maxShortSinceGreen: number | null = null;

  for (let i = 0; i < closes.length; i += 1) {
    const short = shortSmooth[i];
    const long = longSmooth[i];
    const rtValue = rt[i];
    const sqz = squeeze[i];
    if (short === null || long === null || rtValue === null || sqz === null) {
      continue;
    }

    const previousRt = i > 0 ? rt[i - 1] : null;
    const crossUp = previousRt !== null && previousRt <= 1 && rtValue > 1;
    if (crossUp) {
      longAtGreen = long;
      maxShortSinceGreen = short;
    } else if (rtValue >= 1) {
      maxShortSinceGreen = maxShortSinceGreen === null
        ? short
        : Math.max(maxShortSinceGreen, short);
    } else {
      longAtGreen = null;
      maxShortSinceGreen = null;
    }

    const squeezeActive = sqz > 0;
    const original =
      long > RT_SPEC.pullbackSlow &&
      short < long &&
      short >= -5 &&
      squeezeActive;
    const extended =
      short > long &&
      rtValue >= 1 &&
      maxShortSinceGreen !== null &&
      maxShortSinceGreen >= RT_SPEC.pullbackShort &&
      longAtGreen !== null &&
      long - longAtGreen >= RT_SPEC.pullbackLongIncrease &&
      short - long < RT_SPEC.pullbackMaxSpread;

    pullback[i] = original || extended;
    extreme[i] =
      long > RT_SPEC.extremeSlow &&
      short >= long * RT_SPEC.extremeFastRatio;
  }

  return {
    rt,
    short: shortSmooth,
    long: longSmooth,
    squeeze,
    pullback,
    extreme,
  };
}


export function wma(
  values: Array<number | null>,
  period: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  const denominator = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    let valid = true;
    for (let j = 0; j < period; j += 1) {
      const value = values[i - period + 1 + j];
      if (value === null) { valid = false; break; }
      sum += value * (j + 1);
    }
    out[i] = valid ? sum / denominator : null;
  }
  return out;
}

export function hull(
  values: Array<number | null>,
  length: number,
): Array<number | null> {
  const half = Math.max(1, Math.floor(length / 2));
  const root = Math.max(1, Math.floor(Math.sqrt(length)));
  const short = wma(values, half);
  const long = wma(values, length);
  const mixed = values.map((_, i) => (
    short[i] === null || long[i] === null
      ? null
      : 2 * (short[i] as number) - (long[i] as number)
  ));
  return wma(mixed, root);
}
