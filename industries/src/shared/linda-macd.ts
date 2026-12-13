/**
 * Linda Raschke SMA MACD (3/10/16) with significant-pivot, divergence and
 * setup states, ported from references/Linda MACD v3.txt.
 *
 * The Pine script exposes its ten conditions through a single `debugAlert`
 * selector used only for a debug background. Here every condition is an
 * independent per-bar state so the screener can mask and count them
 * separately; `any` is their union.
 *
 * Bars are treated as closed (`barstate.isconfirmed`) because the pipeline
 * only ever evaluates completed sessions.
 */
import type { Bar } from './types.ts';
import { rmaNullable, smaNullable, trueRange } from './indicators.ts';

/**
 * Every input from references/Linda MACD v3.txt, at its Pine default except
 * `antiProximity` (0.7 instead of 0.2), `antiHoldBars` (3, not in the script)
 * and `firstCrossScanBars` (5 instead of 3).
 */
export interface LindaMacdOptions {
  fastLength: number;
  slowLength: number;
  signalLength: number;
  signalPivotStrength: number;
  macdPivotStrength: number;
  seqMacdLowCount: number;
  rangeLow: number;
  rangeHigh: number;
  useAdrFilter: boolean;
  adrLength: number;
  adrMinPct: number;
  divergenceRatioThreshold: number;
  divergenceHoldBars: number;
  setupSignalLevel: number;
  setupAtrLength: number;
  setupLongSma: number;
  setupShortSma: number;
  setupMidSma: number;
  antiRiseBars: number;
  antiAtrLength: number;
  antiSeparation: number;
  antiProximity: number;
  antiMaxWait: number;
  antiHoldBars: number;
  firstCrossAtrLength: number;
  firstCrossMinSignalRise: number;
  firstCrossMinMacdImpulse: number;
  firstCrossNearZero: number;
  firstCrossMaxWait: number;
  firstCrossScanBars: number;
}

function asOptions(value: LindaMacdOptions): LindaMacdOptions {
  return value;
}

export const LINDA_MACD_SPEC = asOptions({
  fastLength: 3,
  slowLength: 10,
  signalLength: 16,
  signalPivotStrength: 2,
  macdPivotStrength: 1,
  seqMacdLowCount: 2,
  rangeLow: -0.2,
  rangeHigh: 0.2,
  useAdrFilter: true,
  adrLength: 20,
  adrMinPct: 4,
  divergenceRatioThreshold: 1.5,
  divergenceHoldBars: 3,
  setupSignalLevel: 0.3,
  setupAtrLength: 14,
  setupLongSma: 55,
  setupShortSma: 10,
  setupMidSma: 21,
  antiRiseBars: 3,
  antiAtrLength: 14,
  antiSeparation: 0.3,
  antiProximity: 0.7,
  antiMaxWait: 10,
  antiHoldBars: 3,
  firstCrossAtrLength: 14,
  firstCrossMinSignalRise: 0.03,
  firstCrossMinMacdImpulse: 0.3,
  firstCrossNearZero: 0.2,
  firstCrossMaxWait: 30,
  firstCrossScanBars: 5,
});

export interface LindaMacdSeries {
  smaFast: Array<number | null>;
  smaSlow: Array<number | null>;
  macd: Array<number | null>;
  signal: Array<number | null>;
  hist: Array<number | null>;
  /** Histogram slope turns up after falling: previous delta < 0, current delta > 0. */
  histogramFlippedBullish: boolean[];
  /** Histogram slope turns down after rising: previous delta > 0, current delta < 0. */
  histogramFlippedBearish: boolean[];
  adrPct: Array<number | null>;
  /** Pivot values, populated on the confirmation bar. */
  signalHighPivot: Array<number | null>;
  signalLowPivot: Array<number | null>;
  macdHighPivot: Array<number | null>;
  macdLowPivot: Array<number | null>;
  /** Range/ADR-filtered pivots, matching the script's `valid*` flags. */
  validSignalHigh: boolean[];
  validSignalLow: boolean[];
  validMacdHigh: boolean[];
  validMacdLow: boolean[];
  seqHigherLows: boolean[];
  bearDivergence: boolean[];
  bullDivergence: boolean[];
  setupActive: boolean[];
  antiActive: boolean[];
  firstCrossRecent: boolean[];
  /** Raw MACD/signal crossover events. */
  bullishCross: boolean[];
  bearishCross: boolean[];
  /** Crossovers kept for the current and the following bar. */
  bullishCrossHeld: boolean[];
  bearishCrossHeld: boolean[];
}

export interface LindaMacdAlertState {
  macd: number | null;
  signal: number | null;
  hist: number | null;
  adrPct: number | null;
  histogramFlippedBullish: boolean;
  histogramFlippedBearish: boolean;
  signalHighPivot: boolean;
  signalLowPivot: boolean;
  /** Most recent valid signal-line pivot, whichever side it was. */
  lastSignalPivot: "high" | "low" | null;
  lastSignalPivotBarsAgo: number | null;
  /**
   * Most recent signal-line low pivot strictly below zero, tracked
   * independently of any later high pivot. Unlike `signalLowPivot` it ignores
   * the reference's ADR and `rangeLow` gates, so the Stocks tab can rank every
   * below-zero low pivot by recency.
   */
  lastSignalLowPivot: number | null;
  /** Bars since that pivot bar (not its confirmation bar). */
  lastSignalLowPivotBarsAgo: number | null;
  macdHighPivot: boolean;
  macdLowPivot: boolean;
  seqHigherLows: boolean;
  bearDivergence: boolean;
  bullDivergence: boolean;
  setupActive: boolean;
  /** Signal-line pullback distance in ATR(14) units; smallest is tightest. */
  antiGapAtr: number | null;
  antiActive: boolean;
  firstCrossRecent: boolean;
  /** MACD crossed above signal; true on the cross and the next bar. */
  bullishCross: boolean;
  /** MACD crossed below signal; true on the cross and the next bar. */
  bearishCross: boolean;
  any: boolean;
}

/** Pine's ta.pivothigh/ta.pivotlow: strict on both sides, null when unconfirmed. */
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

function crossAbove(values: Array<number | null>, level: number, index: number): boolean {
  if (index < 1) return false;
  const previous = values[index - 1];
  const current = values[index];
  return previous !== null && current !== null
    && previous <= level && current > level;
}

function crossBelow(values: Array<number | null>, level: number, index: number): boolean {
  if (index < 1) return false;
  const previous = values[index - 1];
  const current = values[index];
  return previous !== null && current !== null
    && previous >= level && current < level;
}

export function lindaMacdSeries(
  bars: Bar[],
  options: Partial<LindaMacdOptions> = {},
): LindaMacdSeries {
  const spec = { ...LINDA_MACD_SPEC, ...options };
  const n = bars.length;
  const closes = bars.map((bar) => bar.c);
  const highs = bars.map((bar) => bar.h);
  const lows = bars.map((bar) => bar.l);

  const smaFast = smaNullable(closes, spec.fastLength);
  const smaSlow = smaNullable(closes, spec.slowLength);
  const macd: Array<number | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const fast = smaFast[i];
    const slow = smaSlow[i];
    if (fast !== null && slow !== null) macd[i] = fast - slow;
  }
  const signal = smaNullable(macd, spec.signalLength);
  const hist: Array<number | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const value = macd[i];
    const smoothed = signal[i];
    if (value !== null && smoothed !== null) hist[i] = value - smoothed;
  }
  // Slope-direction flips: the histogram's delta changes sign. Flat bars do
  // not fire, and the first two histogram bars have no previous slope.
  const histogramFlippedBullish: boolean[] = new Array(n).fill(false);
  const histogramFlippedBearish: boolean[] = new Array(n).fill(false);
  for (let i = 2; i < n; i += 1) {
    const twoBack = hist[i - 2];
    const previous = hist[i - 1];
    const value = hist[i];
    if (twoBack === null || previous === null || value === null) continue;
    const previousDelta = previous - twoBack;
    const delta = value - previous;
    histogramFlippedBullish[i] = previousDelta < 0 && delta > 0;
    histogramFlippedBearish[i] = previousDelta > 0 && delta < 0;
  }

  // Simple MACD/signal crosses. Keep each one alive for the cross bar and the
  // next bar, matching the tab's two-bar alert.
  const bullishCross: boolean[] = new Array(n).fill(false);
  const bearishCross: boolean[] = new Array(n).fill(false);
  for (let i = 1; i < n; i += 1) {
    const previousMacd = macd[i - 1];
    const previousSignal = signal[i - 1];
    const currentMacd = macd[i];
    const currentSignal = signal[i];
    if (previousMacd === null || previousSignal === null
        || currentMacd === null || currentSignal === null) continue;
    bullishCross[i] = previousMacd <= previousSignal
      && currentMacd > currentSignal;
    bearishCross[i] = previousMacd >= previousSignal
      && currentMacd < currentSignal;
  }
  const bullishCrossHeld: boolean[] = new Array(n).fill(false);
  const bearishCrossHeld: boolean[] = new Array(n).fill(false);
  for (let i = 0; i < n; i += 1) {
    bullishCrossHeld[i] = bullishCross[i] || (i > 0 && bullishCross[i - 1]);
    bearishCrossHeld[i] = bearishCross[i] || (i > 0 && bearishCross[i - 1]);
  }

  const dayRange = bars.map((bar) => (
    bar.c > 0 ? ((bar.h - bar.l) / bar.c) * 100 : 0
  ));
  const adrPct = smaNullable(dayRange, spec.adrLength);

  const signalHighPivot: Array<number | null> = new Array(n).fill(null);
  const signalLowPivot: Array<number | null> = new Array(n).fill(null);
  const macdHighPivot: Array<number | null> = new Array(n).fill(null);
  const macdLowPivot: Array<number | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    signalHighPivot[i] = pivot(
      signal, i, spec.signalPivotStrength, spec.signalPivotStrength, 'high');
    signalLowPivot[i] = pivot(
      signal, i, spec.signalPivotStrength, spec.signalPivotStrength, 'low');
    macdHighPivot[i] = pivot(
      macd, i, spec.macdPivotStrength, spec.macdPivotStrength, 'high');
    macdLowPivot[i] = pivot(
      macd, i, spec.macdPivotStrength, spec.macdPivotStrength, 'low');
  }

  const validSignalHigh: boolean[] = new Array(n).fill(false);
  const validSignalLow: boolean[] = new Array(n).fill(false);
  const validMacdHigh: boolean[] = new Array(n).fill(false);
  const validMacdLow: boolean[] = new Array(n).fill(false);
  for (let i = 0; i < n; i += 1) {
    const adr = adrPct[i];
    const adrPass = !spec.useAdrFilter || (adr !== null && adr >= spec.adrMinPct);
    const signalAtPivot = i >= spec.signalPivotStrength
      ? signal[i - spec.signalPivotStrength] : null;
    const macdAtPivot = i >= spec.macdPivotStrength
      ? macd[i - spec.macdPivotStrength] : null;
    validSignalHigh[i] = adrPass && signalHighPivot[i] !== null
      && signalAtPivot !== null && signalAtPivot > spec.rangeHigh;
    validSignalLow[i] = adrPass && signalLowPivot[i] !== null
      && signalAtPivot !== null && signalAtPivot < spec.rangeLow;
    validMacdHigh[i] = adrPass && macdHighPivot[i] !== null
      && macdAtPivot !== null && macdAtPivot > spec.rangeHigh;
    // The script deliberately has no range test on MACD lows.
    validMacdLow[i] = adrPass && macdLowPivot[i] !== null;
  }

  // Sequential progressively higher significant MACD lows.
  const seqHigherLows: boolean[] = new Array(n).fill(false);
  const lowValues: number[] = [];
  let seqActive = false;
  for (let i = 0; i < n; i += 1) {
    if (validMacdLow[i]) {
      lowValues.push(macdLowPivot[i] as number);
      if (lowValues.length > spec.seqMacdLowCount) lowValues.shift();
      let allHigher = lowValues.length >= spec.seqMacdLowCount;
      if (allHigher) {
        for (let j = 1; j < lowValues.length; j += 1) {
          if (lowValues[j] <= lowValues[j - 1]) {
            allHigher = false;
            break;
          }
        }
      }
      seqActive = allHigher;
    } else {
      seqActive = false;
    }
    seqHigherLows[i] = seqActive;
  }

  // Ratio-based pivot divergence with price confirmation, held for N bars.
  const bearDivergence: boolean[] = new Array(n).fill(false);
  const bullDivergence: boolean[] = new Array(n).fill(false);
  let previousHigh: number | null = null;
  let previousHighPrice: number | null = null;
  let previousLow: number | null = null;
  let previousLowPrice: number | null = null;
  let bearHold = 0;
  let bullHold = 0;
  for (let i = 0; i < n; i += 1) {
    let bearRaw = false;
    let bullRaw = false;
    const strength = spec.macdPivotStrength;
    if (validMacdHigh[i]) {
      const latest = macdHighPivot[i] as number;
      const priceHigh = i >= strength + 1
        ? Math.max(highs[i - strength], highs[i - strength - 1]) : null;
      if (previousHigh !== null && previousHighPrice !== null && priceHigh !== null) {
        const ratio = Math.abs(previousHigh) / Math.max(Math.abs(latest), 1e-10);
        bearRaw = ratio > spec.divergenceRatioThreshold && priceHigh > previousHighPrice;
      }
      previousHigh = latest;
      previousHighPrice = priceHigh;
    }
    if (validMacdLow[i]) {
      const latest = macdLowPivot[i] as number;
      const priceLow = i >= strength + 1
        ? Math.min(lows[i - strength], lows[i - strength - 1]) : null;
      if (previousLow !== null && previousLowPrice !== null && priceLow !== null) {
        const ratio = Math.abs(previousLow) / Math.max(Math.abs(latest), 1e-10);
        bullRaw = ratio > spec.divergenceRatioThreshold && priceLow < previousLowPrice;
      }
      previousLow = latest;
      previousLowPrice = priceLow;
    }
    bearHold = bearRaw ? spec.divergenceHoldBars : Math.max(bearHold - 1, 0);
    bullHold = bullRaw ? spec.divergenceHoldBars : Math.max(bullHold - 1, 0);
    bearDivergence[i] = bearHold > 0;
    bullDivergence[i] = bullHold > 0;
  }

  // Setup: Signal > level, MACD <= 0, price and MA-stack guards, armed by the
  // signal crossing zero and held until MACD reaches zero or price breaks down.
  const setupAtr = rmaNullable(
    trueRange(highs, lows, closes), spec.setupAtrLength);
  const longSma = smaNullable(closes, spec.setupLongSma);
  const shortSma = smaNullable(closes, spec.setupShortSma);
  const midSma = smaNullable(closes, spec.setupMidSma);
  const setupActive: boolean[] = new Array(n).fill(false);
  let setupArmed = false;
  let setupFired = false;
  let setupLive = false;
  for (let i = 0; i < n; i += 1) {
    const long = longSma[i];
    const atr = setupAtr[i];
    const floor = long !== null && atr !== null ? long - 2 * atr : null;
    const pricePass = floor !== null && closes[i] >= floor;
    const priceExit = floor !== null && closes[i] <= floor;
    const stack = long !== null && shortSma[i] !== null && midSma[i] !== null
      && shortSma[i]! > long && midSma[i]! > long;
    const currentSignal = signal[i];
    const currentMacd = macd[i];
    const condition = currentSignal !== null && currentMacd !== null
      && currentSignal > spec.setupSignalLevel && currentMacd <= 0
      && pricePass && stack;
    if (crossBelow(signal, 0, i)) setupArmed = false;
    if (crossAbove(signal, 0, i)) {
      setupArmed = true;
      setupFired = false;
    }
    const triggered = condition && !priceExit && setupArmed && !setupFired;
    if (setupLive && (currentMacd === null || currentMacd >= 0 || priceExit)) {
      setupLive = false;
    }
    if (triggered) {
      setupArmed = false;
      setupFired = true;
      setupLive = true;
    }
    setupActive[i] = setupLive;
  }

  // ANTI: signal rising while MACD pulls back into an ATR-normalised band
  // after separating from the signal line.
  const antiAtr = rmaNullable(trueRange(highs, lows, closes), spec.antiAtrLength);
  const antiActive: boolean[] = new Array(n).fill(false);
  let antiArmedBar: number | null = null;
  let antiLive = false;
  let lastAntiEvent: number | null = null;
  const gapAt = (index: number): number | null => {
    const value = macd[index];
    const smoothed = signal[index];
    return value === null || smoothed === null ? null : value - smoothed;
  };
  for (let i = 0; i < n; i += 1) {
    const atr = i > 0 ? antiAtr[i - 1] : null;
    const gap = gapAt(i);
    const previousGap = i > 0 ? gapAt(i - 1) : null;
    let rising = true;
    for (let k = 0; k < spec.antiRiseBars; k += 1) {
      const newer = signal[i - k];
      const older = signal[i - k - 1];
      if (i - k - 1 < 0 || newer === null || older === null || !(newer > older)) {
        rising = false;
        break;
      }
    }
    const ready = atr !== null && atr > 0 && rising;
    const band = atr !== null ? atr * spec.antiProximity : null;
    const insideBand = ready && band !== null && gap !== null
      && Math.abs(gap) <= band;
    const pullingBack = gap !== null && previousGap !== null
      && macd[i] !== null && macd[i - 1] !== null
      && (macd[i] as number) < (macd[i - 1] as number) && gap < previousGap;
    const holdActive = lastAntiEvent !== null
      && i - lastAntiEvent < spec.antiHoldBars;
    if (!ready) {
      antiArmedBar = null;
      antiLive = false;
    } else {
      if (antiLive && !insideBand) antiLive = false;
      if (antiArmedBar !== null && atr !== null && band !== null
          && (i - antiArmedBar > spec.antiMaxWait
            || (gap !== null && gap < -band))) {
        antiArmedBar = null;
      }
      if (!antiLive && !holdActive && antiArmedBar !== null && i > antiArmedBar
          && insideBand && pullingBack) {
        antiLive = true;
        antiArmedBar = null;
        lastAntiEvent = i;
      }
      if (!antiLive && atr !== null && gap !== null
          && gap > atr * Math.max(spec.antiSeparation, spec.antiProximity)) {
        antiArmedBar = i;
      }
    }
    antiActive[i] = lastAntiEvent !== null
      && i - lastAntiEvent < spec.antiHoldBars;
  }

  // First Cross: strong ATR-scaled signal cross, then the first pull back
  // through the near-zero boundary, reported for the scan window.
  const firstCrossAtr = rmaNullable(
    trueRange(highs, lows, closes), spec.firstCrossAtrLength);
  const firstCrossRecent: boolean[] = new Array(n).fill(false);
  let crossArmed = false;
  let crossBar: number | null = null;
  let zeroBoundary: number | null = null;
  let lastEvent: number | null = null;
  for (let i = 0; i < n; i += 1) {
    const atr = i > 0 ? firstCrossAtr[i - 1] : null;
    const crossUp = crossAbove(signal, 0, i);
    const currentSignal = signal[i];
    const previousSignal = i > 0 ? signal[i - 1] : null;
    const currentMacd = macd[i];
    const strong = crossUp && atr !== null && atr > 0
      && currentSignal !== null && previousSignal !== null
      && currentSignal - previousSignal >= atr * spec.firstCrossMinSignalRise
      && currentMacd !== null
      && currentMacd >= atr * spec.firstCrossMinMacdImpulse
      && currentMacd > atr * spec.firstCrossNearZero;
    let event = false;
    if (crossUp) {
      crossArmed = strong;
      crossBar = strong ? i : null;
      zeroBoundary = strong && atr !== null ? atr * spec.firstCrossNearZero : null;
    } else if (crossArmed) {
      if (currentSignal === null || currentSignal <= 0
          || (crossBar !== null && i - crossBar > spec.firstCrossMaxWait)) {
        crossArmed = false;
      } else if (zeroBoundary !== null && macd[i - 1] !== null
          && currentMacd !== null
          && (macd[i - 1] as number) > zeroBoundary
          && currentMacd <= zeroBoundary
          && currentMacd < (macd[i - 1] as number)) {
        event = true;
        crossArmed = false;
      }
    }
    if (event) lastEvent = i;
    firstCrossRecent[i] = lastEvent !== null
      && i - lastEvent < spec.firstCrossScanBars;
  }

  return {
    smaFast, smaSlow, macd, signal, hist, adrPct,
    histogramFlippedBullish, histogramFlippedBearish,
    signalHighPivot, signalLowPivot, macdHighPivot, macdLowPivot,
    validSignalHigh, validSignalLow, validMacdHigh, validMacdLow,
    seqHigherLows, bearDivergence, bullDivergence,
    setupActive, antiActive, firstCrossRecent,
    bullishCross, bearishCross, bullishCrossHeld, bearishCrossHeld,
  };
}

export function lindaMacdAlertState(
  bars: Bar[],
  options: Partial<LindaMacdOptions> = {},
): LindaMacdAlertState {
  const spec = { ...LINDA_MACD_SPEC, ...options };
  const series = lindaMacdSeries(bars, spec);
  const last = bars.length - 1;
  const at = (values: Array<number | null>) => (last >= 0 ? values[last] : null);
  const flag = (values: boolean[]) => last >= 0 && values[last] === true;
  const flags = {
    histogramFlippedBullish: flag(series.histogramFlippedBullish),
    histogramFlippedBearish: flag(series.histogramFlippedBearish),
    signalHighPivot: flag(series.validSignalHigh),
    signalLowPivot: flag(series.validSignalLow),
    macdHighPivot: flag(series.validMacdHigh),
    macdLowPivot: flag(series.validMacdLow),
    seqHigherLows: flag(series.seqHigherLows),
    bearDivergence: flag(series.bearDivergence),
    bullDivergence: flag(series.bullDivergence),
    setupActive: flag(series.setupActive),
    antiActive: flag(series.antiActive),
    firstCrossRecent: flag(series.firstCrossRecent),
  };
  const crosses = {
    bullishCross: flag(series.bullishCrossHeld),
    bearishCross: flag(series.bearishCrossHeld),
  };
  let lastHigh = -1;
  let lastLow = -1;
  for (let i = 0; i < bars.length; i += 1) {
    if (series.validSignalHigh[i]) lastHigh = i;
    if (series.validSignalLow[i]) lastLow = i;
  }
  const lastSignalPivot = lastLow > lastHigh ? "low"
    : lastHigh > lastLow ? "high" : null;
  const lastSignalPivotBarsAgo = lastSignalPivot === null ? null
    : last - Math.max(lastHigh, lastLow);

  // ANTI ranks its pullbacks by how tight the current signal/MACD spread is,
  // normalised by the same previous-bar ATR the ANTI state uses.
  const antiAtr = rmaNullable(
    trueRange(
      bars.map((bar) => bar.h),
      bars.map((bar) => bar.l),
      bars.map((bar) => bar.c),
    ),
    spec.antiAtrLength,
  );
  const currentAtr = last > 0 ? antiAtr[last - 1] : null;
  const currentMacd = at(series.macd);
  const currentSignal = at(series.signal);
  const antiGapAtr = currentAtr !== null && currentAtr > 0
    && currentMacd !== null && currentSignal !== null
    ? Math.abs(currentMacd - currentSignal) / currentAtr
    : null;

  // Latest below-zero low pivot on its own timeline. `signalLowPivot` is only
  // populated on the confirmation bar, so the pivot bar is `strength` bars
  // earlier; measuring from it keeps the ranking stable when strengths change.
  let lastLowPivotBar = -1;
  let lastLowPivotValue: number | null = null;
  for (let i = 0; i < series.signalLowPivot.length; i += 1) {
    const value = series.signalLowPivot[i];
    if (value === null || value >= 0) continue;
    lastLowPivotBar = i - spec.signalPivotStrength;
    lastLowPivotValue = value;
  }

  return {
    macd: at(series.macd),
    signal: at(series.signal),
    hist: at(series.hist),
    adrPct: at(series.adrPct),
    ...flags,
    ...crosses,
    lastSignalPivot,
    lastSignalPivotBarsAgo,
    lastSignalLowPivot: lastLowPivotValue,
    lastSignalLowPivotBarsAgo: lastLowPivotBar < 0 ? null
      : last - lastLowPivotBar,
    antiGapAtr,
    any: Object.values(flags).some(Boolean),
  };
}
