/** Standalone TTM section of references/cammotrader_combined.txt.
 * All input bars are closed/confirmed. No ATR-stop, effort or volume dependencies.
 * This module is also bundled for the native viewer; do not duplicate its math.
 */
import { rmaNullable, sma, smaNullable, trueRange } from './indicators.ts';

export const TTM_SPEC = {
  length: 20,
  bbMultiplier: 2,
  kcHigh: 1,
  kcMid: 1.5,
  kcLow: 2,
  normalizeMomentum: true,
  atrLength: 14,
  minPivotSeparation: 3,
  maxPivotSeparation: 60,
  minDivergencePct: 5,
  momentumLookback: 35,
  strengthLookback: 100,
  redStopTolerance: 0.01,
};

export interface TtmState {
  /** 0=none, 1=low, 2=mid, 3=high; null during BB/KC warm-up. */
  squeeze: number | null;
  momentum: number | null;
  rawMomentum: number | null;
  atrMomentum: number | null;
  strength: number | null;
  started: boolean;
  fired: boolean;
  /** Compression or the firing bar plus the next bar. */
  active: boolean;
  /** Compression only (Bollinger Bands inside the Keltner Channels). */
  sqzActive: boolean;
  startedBarsAgo: number | null;
  firedBarsAgo: number | null;
  bearishDivergence: boolean;
  bullishDivergence: boolean;
  bullishMomentumThenSqueeze: boolean;
  bearishMomentumThenSqueeze: boolean;
  bullishMomentumSqueezeFired: boolean;
  bearishMomentumSqueezeFired: boolean;
  aClassStart: boolean;
  aClass: boolean;
  redToYellow: boolean;
  redStoppedExpanding: boolean;
  pattern: number;
}

/** Pine linreg(source, length, 0): fitted value at the newest sample. */
function linreg(values: Array<number | null>, length: number): Array<number | null> {
  const out: Array<number | null> = values.map(() => null);
  const sx = length * (length - 1) / 2;
  const sxx = length * (length - 1) * (2 * length - 1) / 6;
  for (let i = length - 1; i < values.length; i += 1) {
    let sy = 0;
    let sxy = 0;
    let valid = true;
    for (let j = 0; j < length; j += 1) {
      const value = values[i - length + 1 + j];
      if (value === null) { valid = false; break; }
      sy += value;
      sxy += j * value;
    }
    if (!valid) continue;
    const slope = length === 1 ? 0 : (length * sxy - sx * sy) / (length * sxx - sx * sx);
    out[i] = sy / length + slope * (length - 1) / 2;
  }
  return out;
}

function extrema(values: Array<number | null>, from: number, to: number): [number, number] {
  let high = -Infinity;
  let low = Infinity;
  for (let i = Math.max(0, from); i <= to; i += 1) {
    const value = values[i];
    if (value === null) continue;
    high = Math.max(high, value);
    low = Math.min(low, value);
  }
  return [high, low];
}

export function ttmSqueeze(
  closes: number[],
  highs: number[],
  lows: number[],
  options: Partial<typeof TTM_SPEC> = {},
): TtmState[] {
  const spec = { ...TTM_SPEC, ...options };
  for (const key of ['length', 'atrLength', 'momentumLookback', 'strengthLookback'] as const) {
    if (!Number.isInteger(spec[key]) || spec[key] < 1) throw new Error(`Invalid TTM ${key}`);
  }
  if (highs.length !== closes.length || lows.length !== closes.length) {
    throw new Error('TTM OHLC lengths must match');
  }
  const basis = sma(closes, spec.length);
  // Pine ta.tr is missing on the first bar; ta.atr uses high-low there.
  const tr = trueRange(highs, lows, closes);
  const kcRange = smaNullable(tr, spec.length);
  const atrTr = [...tr];
  if (closes.length) atrTr[0] = highs[0] - lows[0];
  const atr = rmaNullable(atrTr, spec.atrLength);
  const source = closes.map((close, i) => {
    if (basis[i] === null) return null;
    const [high] = extrema(highs, i - spec.length + 1, i);
    const [, low] = extrema(lows, i - spec.length + 1, i);
    return close - ((high + low) / 2 + basis[i]!) / 2;
  });
  const raw = linreg(source, spec.length);
  const normalized = raw.map((value, i) => value !== null && atr[i] !== null && atr[i]! > 0
    ? value / atr[i]! : null);
  const momentum = spec.normalizeMomentum ? normalized : raw;
  const absMomentum = momentum.map((value) => value === null ? null : Math.abs(value));
  const out: TtmState[] = [];
  let positivePeak: number | null = null;
  let positiveBar = 0;
  let previousPositive: number | null = null;
  let previousPositiveBar = 0;
  let negativeTrough: number | null = null;
  let negativeBar = 0;
  let previousNegative: number | null = null;
  let previousNegativeBar = 0;
  let bearReported = false;
  let bullReported = false;
  let bias = 0;
  let aClassPeak: number | null = null;
  let aClassLatched = false;
  let startedAt: number | null = null;
  let firedAt: number | null = null;

  for (let i = 0; i < closes.length; i += 1) {
    const mom = momentum[i];
    const prev = i ? momentum[i - 1] : null;
    const previous = out[i - 1];
    let squeeze: number | null = null;
    if (basis[i] !== null && kcRange[i] !== null) {
      // Center the variance to avoid cancellation for flat/high-priced series.
      let variance = 0;
      for (let j = i - spec.length + 1; j <= i; j += 1) variance += (closes[j] - basis[i]!) ** 2;
      const dev = spec.bbMultiplier * Math.sqrt(variance / spec.length);
      const range = kcRange[i]!;
      squeeze = dev <= range * spec.kcHigh ? 3
        : dev <= range * spec.kcMid ? 2 : dev <= range * spec.kcLow ? 1 : 0;
    }
    const started = squeeze !== null && squeeze > 0 && previous?.squeeze === 0;
    const fired = squeeze === 0 && previous?.squeeze != null && previous.squeeze > 0;
    if (started) startedAt = i;
    if (fired) firedAt = i;
    const sqzActive = squeeze !== null && squeeze > 0;
    const active = squeeze !== null && (squeeze > 0 || (firedAt !== null && i - firedAt < 2));
    let bearishDivergence = false;
    let bullishDivergence = false;
    if (mom !== null && mom > 0) {
      if (positivePeak === null || mom > positivePeak) { positivePeak = mom; positiveBar = i; }
      const spacing = positiveBar - previousPositiveBar;
      bearishDivergence = prev !== null && mom < prev && !bearReported
        && previousPositive !== null && previousPositive !== 0
        && spacing >= spec.minPivotSeparation && spacing <= spec.maxPivotSeparation
        && (previousPositive - positivePeak) / Math.abs(previousPositive) * 100 >= spec.minDivergencePct;
      if (bearishDivergence) bearReported = true;
    } else if (prev !== null && prev > 0) {
      previousPositive = positivePeak;
      previousPositiveBar = positiveBar;
      positivePeak = null;
      bearReported = false;
    }
    if (mom !== null && mom < 0) {
      if (negativeTrough === null || mom < negativeTrough) { negativeTrough = mom; negativeBar = i; }
      const spacing = negativeBar - previousNegativeBar;
      bullishDivergence = prev !== null && mom > prev && !bullReported
        && previousNegative !== null && previousNegative !== 0
        && spacing >= spec.minPivotSeparation && spacing <= spec.maxPivotSeparation
        && (negativeTrough - previousNegative) / Math.abs(previousNegative) * 100 >= spec.minDivergencePct;
      if (bullishDivergence) bullReported = true;
    } else if (prev !== null && prev < 0) {
      previousNegative = negativeTrough;
      previousNegativeBar = negativeBar;
      negativeTrough = null;
      bullReported = false;
    }
    const previousBias = bias;
    if (started) {
      const [positive, negative] = extrema(momentum, i - spec.momentumLookback, i - 1);
      const [atrPeak] = extrema(normalized, i - spec.momentumLookback, i - 1);
      bias = positive > 0 && positive >= Math.abs(negative) && atrPeak >= 0.7 ? 1
        : negative < 0 && Math.abs(negative) > positive ? -1 : 0;
    } else if (squeeze === 0) bias = 0;
    const atrMom = normalized[i];
    aClassPeak = atrMom !== null && atrMom > 0 ? Math.max(aClassPeak ?? atrMom, atrMom) : null;
    const aClassStart = started && atrMom !== null && atrMom > 0 && aClassPeak !== null && aClassPeak >= 0.9;
    if (started) aClassLatched = aClassStart;
    else if (squeeze === 0) aClassLatched = false;
    const compressing = squeeze !== null && squeeze > 0;
    const bullishMomentumThenSqueeze = compressing && bias === 1;
    const bearishMomentumThenSqueeze = compressing && bias === -1;
    const [absMax] = extrema(absMomentum, i - spec.strengthLookback + 1, i);
    const strength = mom === null ? null : !Number.isFinite(absMax) || absMax === 0 ? 0
      : Math.sign(mom) * Math.min(Math.abs(mom) / absMax * 100, 100);
    const red = mom !== null && mom < 0 && mom < (prev ?? 0);
    const prevRed = prev !== null && prev < 0 && prev < (i > 1 ? momentum[i - 2] ?? 0 : 0);
    out.push({
      squeeze, momentum: mom, rawMomentum: raw[i], atrMomentum: atrMom, strength,
      started, fired, active, sqzActive,
      startedBarsAgo: startedAt === null ? null : i - startedAt,
      firedBarsAgo: firedAt === null ? null : i - firedAt,
      bearishDivergence, bullishDivergence, bullishMomentumThenSqueeze, bearishMomentumThenSqueeze,
      bullishMomentumSqueezeFired: fired && previousBias === 1,
      bearishMomentumSqueezeFired: fired && previousBias === -1,
      aClassStart, aClass: compressing && aClassLatched,
      redToYellow: mom !== null && mom < 0 && mom >= (prev ?? 0) && prevRed,
      redStoppedExpanding: red && prevRed && Math.abs(mom! - prev!) <= spec.redStopTolerance,
      pattern: bearishDivergence ? 1 : bullishDivergence ? 3 : bearishMomentumThenSqueeze ? 2 : bullishMomentumThenSqueeze ? 4 : 0,
    });
  }
  return out;
}

/** Pine palette, with the histogram at 75% opacity for better contrast. */
export function ttmMomentumColor(previous: number | null, value: number): string {
  return value > 0 ? value > (previous ?? 0) ? 'rgba(0,188,212,0.75)' : 'rgba(41,98,255,0.75)'
    : value < (previous ?? 0) ? 'rgba(242,54,69,0.75)' : 'rgba(253,216,53,0.75)';
}

export function ttmSqueezeColor(state: number, theme: 'dark' | 'light' = 'light'): string {
  // Pine v6 color.black is #363A45; it needs a lighter neutral on dark backgrounds.
  return state === 3 ? '#ff9800' : state === 2 ? '#f23645'
    : state === 1 ? theme === 'dark' ? '#94a3b8' : '#363A45' : '#00e676';
}

/** Keep adjacent zero-line dots distinct when a year is squeezed into a tile. */
export function ttmDotRadius(barSpacing: number, mini = false): number {
  return Math.max(0.65, Math.min(mini ? 1.25 : 1.9, barSpacing * 0.3));
}

export const TTM_GROUPS = [
  { key: 'high', label: 'High squeeze' },
  { key: 'mid', label: 'Mid squeeze' },
  { key: 'low', label: 'Low squeeze' },
  { key: 'started', label: 'Squeeze started' },
  { key: 'fired', label: 'Squeeze fired' },
  { key: 'active', label: 'SQZ active · compression / fire bar + next bar' },
  { key: 'aClass', label: 'A-class bullish squeeze' },
  { key: 'bullishMomentumThenSqueeze', label: 'Bullish momentum → squeeze' },
  { key: 'bearishMomentumThenSqueeze', label: 'Bearish momentum → squeeze' },
  { key: 'bullishMomentumSqueezeFired', label: 'Bullish-pattern squeeze fired' },
  { key: 'bearishMomentumSqueezeFired', label: 'Bearish-pattern squeeze fired' },
  { key: 'bullishDivergence', label: 'TTM bullish divergence' },
  { key: 'bearishDivergence', label: 'TTM bearish divergence' },
] as const;

export function ttmMatches(state: TtmState | null | undefined, key: typeof TTM_GROUPS[number]['key']): boolean {
  if (!state) return false;
  if (key === 'high') return state.squeeze === 3;
  if (key === 'mid') return state.squeeze === 2;
  if (key === 'low') return state.squeeze === 1;
  return state[key] === true;
}
