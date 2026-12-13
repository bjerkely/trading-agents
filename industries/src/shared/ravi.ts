/**
 * [blackcat] L2 Range Action Verification Index (RAVI) with 3 SMA.
 *
 * This is a faithful port of `references/RAVI.txt`:
 *   RAVI = (SMA7 - SMA14) / SMA21 * 100
 *   basis = SMA(RAVI, 987)
 *   bands = basis +/- 2 * stdev(RAVI, 987)
 *
 * The Pine script's "rainbow gradient" is RSI(21) of ALMA(21, 0.85, 6),
 * clamped to 0..100. It colors the RAVI stepline; it is *not* the RAVI value
 * itself. The existing `ravi()` helper in indicators.ts is that heat metric,
 * used by the Stocks ranking. This module is the actual indicator.
 */
import {
  alma,
  hull,
  rmaNullable,
  rsi,
  sma,
  smaNullable,
  trueRange,
} from './indicators.ts';

export interface RaviSpec {
  basisLength: number;
  multiplier: number;
  sma1Length: number;
  sma2Length: number;
  sma3Length: number;
  almaLength: number;
  almaOffset: number;
  almaSigma: number;
  rsiLength: number;
  hmaLength: number;
  pivotLeft: number;
  pivotHighRight: number;
  pivotLowRight: number;
  cooldownBars: number;
  atrLength: number;
  slMult: number;
  tpMult: number;
}

/** Source defaults from references/RAVI.txt. */
export const RAVI_SPEC: RaviSpec = {
  basisLength: 987,
  multiplier: 2,
  sma1Length: 7,
  sma2Length: 14,
  sma3Length: 21,
  almaLength: 21,
  almaOffset: 0.85,
  almaSigma: 6,
  rsiLength: 21,
  hmaLength: 9,
  pivotLeft: 3,
  pivotHighRight: 2,
  pivotLowRight: 3,
  cooldownBars: 3,
  atrLength: 14,
  slMult: 2,
  tpMult: 3,
};

/** The Pine script's 101-entry rainbow gradient, index 0..100. */
export const RAVI_GRADIENT: readonly string[] = [
  '#2007da', '#2d0aff', '#0038ff', '#0050ff', '#0062ff', '#0071ff',
  '#007eff', '#0089ff', '#0093ff', '#009dff', '#00a5ff', '#00adff',
  '#00b5ff', '#00bcff', '#00c2ff', '#00c9ff', '#00cfee', '#00d6d9',
  '#00dcc4', '#00e2ae', '#00e898', '#00ed82', '#00f26b', '#00f753',
  '#00fb38', '#0ffe09', '#1bf20a', '#33f203', '#43f300', '#50f300',
  '#5bf400', '#64f400', '#6df500', '#76f500', '#7df500', '#85f600',
  '#8cf600', '#93f700', '#99f700', '#9ff700', '#a5f800', '#abf800',
  '#b1f800', '#b7f800', '#bcf900', '#c2f900', '#c7f900', '#ccf900',
  '#d1fa00', '#d6fa02', '#dbfa09', '#f6ff0d', '#f9f700', '#fbf000',
  '#fde800', '#ffe000', '#ffd900', '#ffd100', '#ffc900', '#ffc100',
  '#ffb900', '#ffb100', '#ffa800', '#ffa000', '#ff9800', '#ff8f00',
  '#ff8600', '#ff7d00', '#ff7400', '#ff6a00', '#ff6000', '#ff5600',
  '#ff4a00', '#ff3e00', '#fc2f00', '#fa1a09', '#ff1e0d', '#ff071b',
  '#ff0025', '#ff002f', '#ff0038', '#ff0041', '#ff0049', '#ff0052',
  '#ff005b', '#ff0064', '#ff006e', '#ff0077', '#ff0081', '#ff008a',
  '#ff0094', '#ff009e', '#ff00a8', '#ff00b2', '#ff00bd', '#ff00c7',
  '#ff00d1', '#ff00dc', '#ff00e6', '#ff00f0', '#f709fa',
];

export interface RaviBar {
  /** RAVI = (SMA7 - SMA14) / SMA21 * 100. */
  ravi: number | null;
  /** SMA(RAVI, 987). */
  basis: number | null;
  upper: number | null;
  lower: number | null;
  /** RSI(21) of ALMA(21, 0.85, 6), rounded and clamped to 0..100. */
  gradientRsi: number;
  gradientColor: string;
  /** Hull Moving Average of RAVI(9). */
  hma: number | null;
  /** Confirmed HMA pivot values, reported on the confirmation bar. */
  hmaPivotHigh: number | null;
  hmaPivotLow: number | null;
  /** 1 = long, -1 = short, 0 = flat. */
  posState: number;
  longEntry: boolean;
  shortEntry: boolean;
  longExit: boolean;
  shortExit: boolean;
  entryPrice: number | null;
  tp: number | null;
  sl: number | null;
  atr: number | null;
}

function stdevNullable(
  values: Array<number | null>,
  length: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (length <= 0) return out;
  for (let i = length - 1; i < values.length; i += 1) {
    let sum = 0;
    let sumSq = 0;
    let valid = true;
    for (let j = i - length + 1; j <= i; j += 1) {
      const value = values[j];
      if (value === null || value === undefined) {
        valid = false;
        break;
      }
      sum += value;
      sumSq += value * value;
    }
    if (!valid) continue;
    const mean = sum / length;
    out[i] = Math.sqrt(Math.max(0, sumSq / length - mean * mean));
  }
  return out;
}

function crossover(
  left: Array<number | null>,
  right: Array<number | null>,
  index: number,
): boolean {
  if (index < 1) return false;
  const l0 = left[index - 1];
  const r0 = right[index - 1];
  const l1 = left[index];
  const r1 = right[index];
  return l0 !== null && r0 !== null && l1 !== null && r1 !== null
    && l0 <= r0 && l1 > r1;
}

function crossunder(
  left: Array<number | null>,
  right: Array<number | null>,
  index: number,
): boolean {
  if (index < 1) return false;
  const l0 = left[index - 1];
  const r0 = right[index - 1];
  const l1 = left[index];
  const r1 = right[index];
  return l0 !== null && r0 !== null && l1 !== null && r1 !== null
    && l0 >= r0 && l1 < r1;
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

/**
 * Compute the full RAVI series. `highs`/`lows` are optional; when omitted,
 * ATR/TP/SL are null but the RAVI line, bands, gradient and state machine
 * still run.
 */
export function raviIndicator(
  closes: number[],
  highs: number[] = [],
  lows: number[] = [],
  options: Partial<RaviSpec> = {},
): RaviBar[] {
  const spec = { ...RAVI_SPEC, ...options };
  if (highs.length && highs.length !== closes.length) {
    throw new Error('ravi: highs must align with closes');
  }
  if (lows.length && lows.length !== closes.length) {
    throw new Error('ravi: lows must align with closes');
  }
  if (highs.length !== lows.length) {
    throw new Error('ravi: highs and lows must align');
  }

  const sma1 = sma(closes, spec.sma1Length);
  const sma2 = sma(closes, spec.sma2Length);
  const sma3 = sma(closes, spec.sma3Length);
  const ravi: Array<number | null> = closes.map((_, i) => {
    const a = sma1[i];
    const b = sma2[i];
    const c = sma3[i];
    if (a === null || b === null || c === null || c === 0) return null;
    return ((a - b) / c) * 100;
  });

  const basis = smaNullable(ravi, spec.basisLength);
  const deviation = stdevNullable(ravi, spec.basisLength);
  const upper: Array<number | null> = ravi.map((_, i) => (
    basis[i] === null || deviation[i] === null
      ? null : basis[i]! + spec.multiplier * deviation[i]!
  ));
  const lower: Array<number | null> = ravi.map((_, i) => (
    basis[i] === null || deviation[i] === null
      ? null : basis[i]! - spec.multiplier * deviation[i]!
  ));

  const gradientRaw = rsi(
    alma(closes, spec.almaLength, spec.almaOffset, spec.almaSigma),
    spec.rsiLength,
  );
  const gradientRsi = gradientRaw.map((value) => (
    value === null ? 50 : Math.max(0, Math.min(100, Math.round(value)))
  ));
  const gradientColor = gradientRsi.map((index) => RAVI_GRADIENT[index]);

  const atr = highs.length
    ? rmaNullable(trueRange(highs, lows, closes), spec.atrLength)
    : new Array<number | null>(closes.length).fill(null);

  const hma = hull(ravi, spec.hmaLength);
  const hmaPivotHigh: Array<number | null> = new Array(closes.length).fill(null);
  const hmaPivotLow: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i += 1) {
    hmaPivotHigh[i] = pivot(hma, i, spec.pivotLeft, spec.pivotHighRight, 'high');
    hmaPivotLow[i] = pivot(hma, i, spec.pivotLeft, spec.pivotLowRight, 'low');
  }

  const out: RaviBar[] = [];
  let posState = 0;
  let lastSignalBar: number | null = null;
  let entryPrice: number | null = null;
  let entryDir = 0;

  for (let i = 0; i < closes.length; i += 1) {
    const cooldownOK = lastSignalBar === null
      || i - lastSignalBar > spec.cooldownBars;
    const rawLongEntry = crossunder(ravi, lower, i)
      && posState <= 0 && cooldownOK;
    const rawShortEntry = crossover(ravi, upper, i)
      && posState >= 0 && cooldownOK;
    const rawLongExit = crossover(ravi, basis, i) && posState === 1;
    const rawShortExit = crossunder(ravi, basis, i) && posState === -1;

    const longExit = rawLongExit && !rawLongEntry && !rawShortEntry;
    const shortExit = rawShortExit && !rawLongEntry && !rawShortEntry;
    const longEntry = rawLongEntry && !longExit && !shortExit;
    const shortEntry = rawShortEntry && !longExit && !shortExit;

    if (longEntry) {
      posState = 1;
      lastSignalBar = i;
      entryPrice = closes[i];
      entryDir = 1;
    } else if (shortEntry) {
      posState = -1;
      lastSignalBar = i;
      entryPrice = closes[i];
      entryDir = -1;
    } else if (longExit || shortExit) {
      posState = 0;
      lastSignalBar = i;
      entryPrice = null;
      entryDir = 0;
    }

    const atrValue = atr[i];
    const sl = entryPrice !== null && entryDir !== 0 && atrValue !== null
      ? entryPrice - entryDir * spec.slMult * atrValue
      : null;
    const tp = entryPrice !== null && entryDir !== 0 && atrValue !== null
      ? entryPrice + entryDir * spec.tpMult * atrValue
      : null;

    out.push({
      ravi: ravi[i],
      basis: basis[i],
      upper: upper[i],
      lower: lower[i],
      gradientRsi: gradientRsi[i],
      gradientColor: gradientColor[i],
      hma: hma[i],
      hmaPivotHigh: hmaPivotHigh[i],
      hmaPivotLow: hmaPivotLow[i],
      posState,
      longEntry,
      shortEntry,
      longExit,
      shortExit,
      entryPrice,
      tp,
      sl,
      atr: atrValue,
    });
  }

  return out;
}

export interface RaviAlertSpec {
  /** Maximum bars between the low pivot and the firing high pivot. */
  lowWindow: number;
  /** How many bars the high-pivot alert stays valid. */
  validBars: number;
  /** Confirmation delay for high and low pivots. */
  pivotHighRight: number;
  pivotLowRight: number;
}

export const RAVI_ALERT_SPEC: RaviAlertSpec = {
  lowWindow: 30,
  validBars: 15,
  pivotHighRight: RAVI_SPEC.pivotHighRight,
  pivotLowRight: RAVI_SPEC.pivotLowRight,
};

export interface RaviAlertState {
  active: boolean;
  lowValue: number | null;
  lowBarsAgo: number | null;
  highValue: number | null;
  highBarsAgo: number | null;
  highAboveZero: boolean;
  /** RAVI heat (gradient RSI) at the pivot center bars. */
  heatLow: number | null;
  heatHigh: number | null;
  /** heatHigh - heatLow; greater warmness change ranks higher. */
  heatChange: number | null;
  /** -lowValue; larger means the low pivot was deeper below zero. */
  depth: number | null;
}

interface RaviPivotEvent {
  index: number;
  center: number;
  kind: 'high' | 'low';
  value: number;
}

interface RaviAlertEvent {
  low: RaviPivotEvent;
  high: RaviPivotEvent;
  heatLow: number | null;
  heatHigh: number | null;
  heatChange: number | null;
  nextLow: number | null;
  /** First bar after the high where HMA closes below the low pivot. */
  belowLow: number | null;
}

function betterRaviAlert(a: RaviAlertEvent, b: RaviAlertEvent): boolean {
  if (a.heatChange !== b.heatChange) {
    if (a.heatChange === null) return false;
    if (b.heatChange === null) return true;
    return a.heatChange > b.heatChange;
  }
  if (a.low.value !== b.low.value) return a.low.value < b.low.value;
  const aAbove = a.high.value > 0;
  const bAbove = b.high.value > 0;
  if (aAbove !== bAbove) return aAbove;
  return a.high.index > b.high.index;
}

/**
 * HMA pivot alert state for every bar.
 *
 * An alert fires when a confirmed HMA high pivot is immediately preceded by
 * an HMA low pivot below zero, within `lowWindow` bars. It stays valid for
 * `validBars` bars starting at the high-pivot confirmation bar, and only while
 * no later HMA low pivot has appeared.
 */
export function raviAlertSeries(
  states: RaviBar[],
  options: Partial<RaviAlertSpec> = {},
): RaviAlertState[] {
  const spec = { ...RAVI_ALERT_SPEC, ...options };
  const pivots: RaviPivotEvent[] = [];
  for (let i = 0; i < states.length; i += 1) {
    const high = states[i].hmaPivotHigh;
    const low = states[i].hmaPivotLow;
    if (high !== null) {
      pivots.push({
        index: i, center: i - spec.pivotHighRight, kind: 'high', value: high,
      });
    }
    if (low !== null) {
      pivots.push({
        index: i, center: i - spec.pivotLowRight, kind: 'low', value: low,
      });
    }
  }

  const nextLowAfter: Array<number | null> = new Array(pivots.length).fill(null);
  let nextLow: number | null = null;
  for (let i = pivots.length - 1; i >= 0; i -= 1) {
    nextLowAfter[i] = nextLow;
    if (pivots[i].kind === 'low') nextLow = pivots[i].index;
  }

  const events: RaviAlertEvent[] = [];
  for (let i = 1; i < pivots.length; i += 1) {
    const high = pivots[i];
    if (high.kind !== 'high') continue;
    const low = pivots[i - 1];
    if (low.kind !== 'low' || low.value >= 0) continue;
    if (high.center - low.center > spec.lowWindow) continue;
    const heatLow = states[low.center]?.gradientRsi ?? null;
    const heatHigh = states[high.center]?.gradientRsi ?? null;
    let belowLow: number | null = null;
    for (let j = high.index + 1; j < states.length; j += 1) {
      const hma = states[j].hma;
      if (hma !== null && hma < low.value) {
        belowLow = j;
        break;
      }
    }
    events.push({
      low,
      high,
      heatLow,
      heatHigh,
      heatChange: heatLow === null || heatHigh === null
        ? null : heatHigh - heatLow,
      nextLow: nextLowAfter[i],
      belowLow,
    });
  }

  const empty = (): RaviAlertState => ({
    active: false,
    lowValue: null,
    lowBarsAgo: null,
    highValue: null,
    highBarsAgo: null,
    highAboveZero: false,
    heatLow: null,
    heatHigh: null,
    heatChange: null,
    depth: null,
  });
  const out = states.map(empty);
  for (let t = 0; t < states.length; t += 1) {
    let best: RaviAlertEvent | null = null;
    for (const event of events) {
      if (event.high.index > t) break;
      if (t - event.high.index >= spec.validBars) continue;
      if (event.nextLow !== null && event.nextLow <= t) continue;
      if (event.belowLow !== null && t >= event.belowLow) continue;
      if (!best || betterRaviAlert(event, best)) best = event;
    }
    if (!best) continue;
    out[t] = {
      active: true,
      lowValue: best.low.value,
      lowBarsAgo: t - best.low.index,
      highValue: best.high.value,
      highBarsAgo: t - best.high.index,
      highAboveZero: best.high.value > 0,
      heatLow: best.heatLow,
      heatHigh: best.heatHigh,
      heatChange: best.heatChange,
      depth: -best.low.value,
    };
  }
  return out;
}
