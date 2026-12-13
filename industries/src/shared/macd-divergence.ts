/**
 * MACD histogram divergence detection using histogram waves.
 *
 * A wave is a run of same-sign histogram bars; it closes on the first bar of
 * the opposite sign. A divergence compares a local trough/peak in the current
 * wave with the extreme of the previous same-polarity wave, requiring Elder's
 * opposite-side wave in between.
 *
 * Confirmation happens at the local trough/peak itself: one bar of lookahead
 * proves that the histogram turned away from the extreme. The event is dated
 * at that extreme (e.g. the second lower low), even though it is only
 * computable once the following bar closes. Each wave reports at most once.
 */
import type { Bar } from './types.ts';
import {
  MACD_SPEC,
  macd,
  rmaNullable,
  trueRange,
} from './indicators.ts';

export type MacdDivergenceKind = 'bull' | 'bear';

/** Bars an alert stays active after the confirmation bar. */
export const MACD_DIV_HOLD_BARS = 1;

export const MACD_DIV_SPEC = {
  minBarsBetween: 5,
  minPriceAtrMult: 0.2,
  atrLength: 14,
  stateWindow: 5,
  countLookback: 100,
};

export interface MacdDivergenceOptions {
  fast?: number;
  slow?: number;
  signal?: number;
  minBarsBetween?: number;
  minPriceAtrMult?: number;
  atrLength?: number;
  stateWindow?: number;
  countLookback?: number;
}

export interface MacdDivergencePoint {
  index: number;
  d: string;
  /** Histogram value at the wave extreme. */
  v: number;
  /** Price low (bullish) or high (bearish) at the same bar. */
  price: number;
}

export interface MacdDivergenceEvent {
  kind: MacdDivergenceKind;
  from: MacdDivergencePoint;
  to: MacdDivergencePoint;
  /** Extreme bar where the divergence is confirmed (one-bar lookahead). */
  confirmIndex: number;
  confirmDate: string;
}

export interface MacdDivergenceState {
  bullDiv: boolean;
  bearDiv: boolean;
  bullDivBarsAgo: number | null;
  bearDivBarsAgo: number | null;
  bullDivCount: number;
  bearDivCount: number;
}

interface HistWave {
  sign: 1 | -1;
  startIndex: number;
  endIndex: number;
  extremeIndex: number;
  extremeValue: number;
  closed: boolean;
}

interface LocalExtreme {
  kind: 'high' | 'low';
  index: number;
  value: number;
}

type Spec = Required<MacdDivergenceOptions>;

function resolveSpec(options: MacdDivergenceOptions): Spec {
  return {
    fast: options.fast ?? MACD_SPEC.fast,
    slow: options.slow ?? MACD_SPEC.slow,
    signal: options.signal ?? MACD_SPEC.signal,
    minBarsBetween: options.minBarsBetween ?? MACD_DIV_SPEC.minBarsBetween,
    minPriceAtrMult: options.minPriceAtrMult ?? MACD_DIV_SPEC.minPriceAtrMult,
    atrLength: options.atrLength ?? MACD_DIV_SPEC.atrLength,
    stateWindow: options.stateWindow ?? MACD_DIV_SPEC.stateWindow,
    countLookback: options.countLookback ?? MACD_DIV_SPEC.countLookback,
  };
}

function prepare(bars: Bar[], spec: Spec) {
  const closes = bars.map((bar) => bar.c);
  const { hist } = macd(closes, spec.fast, spec.slow, spec.signal);
  const atr = rmaNullable(
    trueRange(
      bars.map((bar) => bar.h),
      bars.map((bar) => bar.l),
      closes,
    ),
    spec.atrLength,
  );
  return { hist, atr };
}

/** Wave intervals, including the trailing open wave. */
function findWaves(hist: Array<number | null>): HistWave[] {
  const waves: HistWave[] = [];
  let sign: 1 | -1 | 0 = 0;
  let startIndex = -1;
  let extremeIndex = -1;
  let extremeValue = 0;

  const closeWave = (endIndex: number, closed: boolean) => {
    if (sign === 0 || startIndex < 0) return;
    waves.push({
      sign,
      startIndex,
      endIndex,
      extremeIndex,
      extremeValue,
      closed,
    });
  };

  for (let index = 0; index < hist.length; index += 1) {
    const value = hist[index];
    if (value === null || value === undefined) continue;
    const nextSign: 1 | -1 | 0 = value > 0 ? 1 : value < 0 ? -1 : sign;
    if (nextSign === 0) continue;
    if (sign !== 0 && nextSign !== sign) {
      closeWave(index - 1, true);
      sign = nextSign;
      startIndex = index;
      extremeIndex = index;
      extremeValue = value;
      continue;
    }
    if (sign === 0) {
      sign = nextSign;
      startIndex = index;
      extremeIndex = index;
      extremeValue = value;
      continue;
    }
    if ((sign === 1 && value > extremeValue)
      || (sign === -1 && value < extremeValue)) {
      extremeIndex = index;
      extremeValue = value;
    }
  }
  closeWave(hist.length - 1, false);
  return waves;
}

/** Strict local extrema; one bar on each side is required. */
function findLocalExtremes(hist: Array<number | null>): LocalExtreme[] {
  const out: LocalExtreme[] = [];
  for (let index = 1; index + 1 < hist.length; index += 1) {
    const previous = hist[index - 1];
    const value = hist[index];
    const next = hist[index + 1];
    if (previous === null || value === null || next === null
      || previous === undefined || value === undefined || next === undefined) {
      continue;
    }
    if (value < previous && value < next) {
      out.push({ kind: 'low', index, value });
    } else if (value > previous && value > next) {
      out.push({ kind: 'high', index, value });
    }
  }
  return out;
}

function pointOf(
  bars: Bar[],
  index: number,
  value: number,
  kind: MacdDivergenceKind,
): MacdDivergencePoint {
  return {
    index,
    d: bars[index].d,
    v: value,
    price: kind === 'bull' ? bars[index].l : bars[index].h,
  };
}

function priceGap(
  bars: Bar[],
  fromIndex: number,
  toIndex: number,
  kind: MacdDivergenceKind,
  atr: Array<number | null>,
  spec: Spec,
): boolean {
  const atrValue = atr[toIndex];
  const minimum = atrValue === null ? 0 : atrValue * spec.minPriceAtrMult;
  if (kind === 'bull') {
    return bars[fromIndex].l - bars[toIndex].l >= minimum
      && bars[toIndex].l < bars[fromIndex].l;
  }
  return bars[toIndex].h - bars[fromIndex].h >= minimum
    && bars[toIndex].h > bars[fromIndex].h;
}

/** MACD histogram divergences (waves between zero crossings). */
export function macdWaveDivergences(
  bars: Bar[],
  options: MacdDivergenceOptions = {},
): MacdDivergenceEvent[] {
  const spec = resolveSpec(options);
  if (!bars.length) return [];
  const { hist, atr } = prepare(bars, spec);
  const waves = findWaves(hist);
  if (!waves.length) return [];
  const extremes = findLocalExtremes(hist);
  const out: MacdDivergenceEvent[] = [];
  const firedWaves = new Set<number>();
  let wavePointer = 0;

  for (const extreme of extremes) {
    while (wavePointer < waves.length
      && waves[wavePointer].endIndex < extreme.index) {
      wavePointer += 1;
    }
    const wave = waves[wavePointer];
    if (!wave || extreme.index < wave.startIndex
      || extreme.index > wave.endIndex) {
      continue;
    }
    if (firedWaves.has(wavePointer)) continue;

    const isBull = wave.sign === -1 && extreme.kind === 'low';
    const isBear = wave.sign === 1 && extreme.kind === 'high';
    if (!isBull && !isBear) continue;
    // Elder: the previous same-polarity wave extreme, with the intervening
    // opposite wave already complete.
    const reference = wavePointer >= 2 ? waves[wavePointer - 2] : null;
    if (!reference || reference.sign !== wave.sign) continue;
    if (extreme.index - reference.extremeIndex < spec.minBarsBetween) continue;

    if (isBull) {
      if (extreme.value <= reference.extremeValue) continue;
      if (!priceGap(bars, reference.extremeIndex, extreme.index, 'bull', atr, spec)) {
        continue;
      }
      out.push({
        kind: 'bull',
        from: pointOf(bars, reference.extremeIndex, reference.extremeValue, 'bull'),
        to: pointOf(bars, extreme.index, extreme.value, 'bull'),
        confirmIndex: extreme.index,
        confirmDate: bars[extreme.index].d,
      });
      firedWaves.add(wavePointer);
    } else {
      if (extreme.value >= reference.extremeValue) continue;
      if (!priceGap(bars, reference.extremeIndex, extreme.index, 'bear', atr, spec)) {
        continue;
      }
      out.push({
        kind: 'bear',
        from: pointOf(bars, reference.extremeIndex, reference.extremeValue, 'bear'),
        to: pointOf(bars, extreme.index, extreme.value, 'bear'),
        confirmIndex: extreme.index,
        confirmDate: bars[extreme.index].d,
      });
      firedWaves.add(wavePointer);
    }
  }
  return out;
}

/** Divergence events over the supplied bars. */
export function macdDivergences(
  bars: Bar[],
  options: MacdDivergenceOptions = {},
): MacdDivergenceEvent[] {
  return macdWaveDivergences(bars, options);
}

/** Latest confirmed divergence flags for the screener snapshot. */
export function macdDivergenceState(
  bars: Bar[],
  options: MacdDivergenceOptions = {},
): MacdDivergenceState {
  const spec = resolveSpec(options);
  const events = macdDivergences(bars, options);
  const last = bars.length - 1;
  const state: MacdDivergenceState = {
    bullDiv: false,
    bearDiv: false,
    bullDivBarsAgo: null,
    bearDivBarsAgo: null,
    bullDivCount: 0,
    bearDivCount: 0,
  };
  if (last < 0) return state;
  for (const event of events) {
    const barsAgo = last - event.confirmIndex;
    if (barsAgo < 0) continue;
    if (barsAgo <= spec.countLookback) {
      if (event.kind === 'bull') state.bullDivCount += 1;
      else state.bearDivCount += 1;
    }
    if (barsAgo > spec.stateWindow) continue;
    // Events are ordered by confirmation, so the last assignment is the most
    // recent divergence of its kind.
    if (event.kind === 'bull') state.bullDivBarsAgo = barsAgo;
    else state.bearDivBarsAgo = barsAgo;
  }
  state.bullDiv = state.bullDivBarsAgo !== null;
  state.bearDiv = state.bearDivBarsAgo !== null;
  return state;
}
