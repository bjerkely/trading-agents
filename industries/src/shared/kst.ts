/**
 * Know Sure Thing (KST), ported from references/My KST.txt with fixed
 * defaults. The histogram is KST minus its signal line.
 */
import type { Bar } from './types.ts';
import { roc, smaNullable } from './indicators.ts';

export const KST_SPEC = {
  rocLengths: [10, 15, 20, 30],
  smaLengths: [10, 10, 10, 15],
  signalLength: 9,
  pivotLeft: 3,
  pivotRight: 2,
} as const;

export interface KstSeries {
  kst: Array<number | null>;
  signal: Array<number | null>;
  hist: Array<number | null>;
  /** Pivot values, populated on the confirmation bar. */
  pivotHigh: Array<number | null>;
  pivotLow: Array<number | null>;
  crossAboveSignal: boolean[];
  crossBelowSignal: boolean[];
  crossAboveZero: boolean[];
  crossBelowZero: boolean[];
  positiveAccelerating: boolean[];
  positiveDecelerating: boolean[];
  negativeAccelerating: boolean[];
  negativeDecelerating: boolean[];
}

export interface KstAlertState {
  kst: number | null;
  signal: number | null;
  hist: number | null;
  crossAboveSignal: boolean;
  crossBelowSignal: boolean;
  crossAboveZero: boolean;
  crossBelowZero: boolean;
  positiveAccelerating: boolean;
  positiveDecelerating: boolean;
  negativeAccelerating: boolean;
  negativeDecelerating: boolean;
  pivotHigh: boolean;
  pivotLow: boolean;
  any: boolean;
}

function pivot(
  values: Array<number | null>,
  index: number,
  left: number,
  right: number,
  kind: 'high' | 'low',
): number | null {
  const center = index - right;
  if (center - left < 0 || center + right >= values.length) return null;
  const value = values[center];
  if (value === null) return null;
  for (let j = center - left; j <= center + right; j += 1) {
    if (j === center) continue;
    const other = values[j];
    if (other === null) return null;
    if (kind === 'high' ? other >= value : other <= value) return null;
  }
  return value;
}

export function kstSeries(bars: Bar[]): KstSeries {
  const closes = bars.map((bar) => bar.c);
  const parts = KST_SPEC.rocLengths.map((rocLength, index) => (
    smaNullable(roc(closes, rocLength), KST_SPEC.smaLengths[index])
  ));
  const kst: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i += 1) {
    let total = 0;
    let valid = true;
    for (let j = 0; j < parts.length; j += 1) {
      const value = parts[j][i];
      if (value === null) {
        valid = false;
        break;
      }
      total += (j + 1) * value;
    }
    if (valid) kst[i] = total;
  }
  const signal = smaNullable(kst, KST_SPEC.signalLength);
  const hist = kst.map((value, i) => (
    value === null || signal[i] === null ? null : value - (signal[i] as number)
  ));
  const pivotHigh: Array<number | null> = new Array(bars.length).fill(null);
  const pivotLow: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i += 1) {
    pivotHigh[i] = pivot(hist, i, KST_SPEC.pivotLeft, KST_SPEC.pivotRight, 'high');
    pivotLow[i] = pivot(hist, i, KST_SPEC.pivotLeft, KST_SPEC.pivotRight, 'low');
  }
  const crossAboveSignal: boolean[] = new Array(bars.length).fill(false);
  const crossBelowSignal: boolean[] = new Array(bars.length).fill(false);
  const crossAboveZero: boolean[] = new Array(bars.length).fill(false);
  const crossBelowZero: boolean[] = new Array(bars.length).fill(false);
  for (let i = 1; i < bars.length; i += 1) {
    const previousKst = kst[i - 1];
    const currentKst = kst[i];
    const previousSignal = signal[i - 1];
    const currentSignal = signal[i];
    if (previousKst !== null && currentKst !== null
        && previousSignal !== null && currentSignal !== null) {
      crossAboveSignal[i] = previousKst <= previousSignal && currentKst > currentSignal;
      crossBelowSignal[i] = previousKst >= previousSignal && currentKst < currentSignal;
    }
    if (previousKst !== null && currentKst !== null) {
      crossAboveZero[i] = previousKst <= 0 && currentKst > 0;
      crossBelowZero[i] = previousKst >= 0 && currentKst < 0;
    }
  }
  const positiveAccelerating = new Array(bars.length).fill(false);
  const positiveDecelerating = new Array(bars.length).fill(false);
  const negativeAccelerating = new Array(bars.length).fill(false);
  const negativeDecelerating = new Array(bars.length).fill(false);
  for (let i = 1; i < bars.length; i += 1) {
    const value = hist[i];
    const previous = hist[i - 1];
    if (value === null || previous === null || value === previous) continue;
    if (value > 0) {
      positiveAccelerating[i] = value > previous;
      positiveDecelerating[i] = value < previous;
    } else if (value < 0) {
      negativeAccelerating[i] = value < previous;
      negativeDecelerating[i] = value > previous;
    }
  }
  return {
    kst, signal, hist, pivotHigh, pivotLow,
    crossAboveSignal, crossBelowSignal, crossAboveZero, crossBelowZero,
    positiveAccelerating, positiveDecelerating,
    negativeAccelerating, negativeDecelerating,
  };
}

export function kstAlertState(bars: Bar[]): KstAlertState {
  const series = kstSeries(bars);
  const last = bars.length - 1;
  const at = (values: Array<number | null>) => (
    last >= 0 ? values[last] : null
  );
  const flags = {
    crossAboveSignal: last >= 0 && series.crossAboveSignal[last],
    crossBelowSignal: last >= 0 && series.crossBelowSignal[last],
    crossAboveZero: last >= 0 && series.crossAboveZero[last],
    crossBelowZero: last >= 0 && series.crossBelowZero[last],
    positiveAccelerating: last >= 0 && series.positiveAccelerating[last],
    positiveDecelerating: last >= 0 && series.positiveDecelerating[last],
    negativeAccelerating: last >= 0 && series.negativeAccelerating[last],
    negativeDecelerating: last >= 0 && series.negativeDecelerating[last],
    pivotHigh: last >= 0 && series.pivotHigh[last] !== null,
    pivotLow: last >= 0 && series.pivotLow[last] !== null,
  };
  return {
    kst: at(series.kst),
    signal: at(series.signal),
    hist: at(series.hist),
    ...flags,
    any: Object.values(flags).some(Boolean),
  };
}
