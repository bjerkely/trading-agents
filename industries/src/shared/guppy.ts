/**
 * Guppy v2 alert pack.
 *
 * Ported from the Pine "Guppy SQZ" alert conditions. These alerts use only the
 * GMMA EMAs (no squeeze/colour logic): VCP UP/down, consolidation, flag, bull
 * momentum, UP pullback and the combined ALL UP state.
 *
 * The Pine defaults are kept in one place so later UI work can expose them
 * without re-deriving the conditions. Trigger ages are measured in bars back
 * so the screener's existing lookback rule can be reused.
 */
import { ema } from './indicators.ts';

export const GUPPY_ALERT_SPEC = {
  fastRangePct: 4.4,
  ema30Above60Pct: 10,
  consolidationRangePct: 0.2,
  consolidationHoldBars: 3,
  flagEma3Ema5Pct: 0.5,
  flagEma15Above30Pct: 2,
  bullMomentumEma3Above15Pct: 8,
  bullMomentumGraceBars: 5,
  pullbackExpansionLookback: 10,
  pullbackExpansionMinPct: 4,
  pullbackSlowTrendMinPct: 1,
  pullbackPriorBars: 2,
  pullbackFastRangeMaxPct: 5,
  pullbackRequireAbove60: true,
} as const;

export const GUPPY_PERIODS = {
  short: [3, 5, 8, 10, 12, 15],
  long: [30, 35, 40, 45, 50, 60],
} as const;

export interface GuppyEmas {
  s3: Array<number | null>;
  s5: Array<number | null>;
  s8: Array<number | null>;
  s10: Array<number | null>;
  s12: Array<number | null>;
  s15: Array<number | null>;
  l30: Array<number | null>;
  l35: Array<number | null>;
  l40: Array<number | null>;
  l45: Array<number | null>;
  l50: Array<number | null>;
  l60: Array<number | null>;
}

export interface GuppyAlertSeries {
  vcpUp: boolean[];
  vcpDown: boolean[];
  consolidation: boolean[];
  flag: boolean[];
  bullMomentum: boolean[];
  pullback: boolean[];
  allUp: boolean[];
}

export interface GuppyAlertState {
  vcpUp: boolean;
  vcpUpBarsAgo: number | null;
  vcpDown: boolean;
  vcpDownBarsAgo: number | null;
  consolidation: boolean;
  flag: boolean;
  flagBarsAgo: number | null;
  bullMomentum: boolean;
  bullMomentumBarsAgo: number | null;
  pullback: boolean;
  pullbackBarsAgo: number | null;
  allUp: boolean;
}

const num = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const pct = (top: number | null, bottom: number | null): number | null => {
  if (top === null || bottom === null || bottom === 0) return null;
  return ((top - bottom) / bottom) * 100;
};

const EPSILON = 1e-9;
const gt = (left: number | null, right: number | null): boolean => left !== null
  && right !== null
  && left - right > EPSILON * Math.max(1, Math.abs(left), Math.abs(right));
const lt = (left: number | null, right: number | null): boolean => left !== null
  && right !== null
  && right - left > EPSILON * Math.max(1, Math.abs(left), Math.abs(right));

const rangePct = (values: Array<number | null>): number | null => {
  const clean = values.filter((value): value is number => value !== null);
  if (clean.length !== values.length || !clean.length) return null;
  const min = Math.min(...clean);
  if (min === 0) return null;
  return ((Math.max(...clean) - min) / min) * 100;
};

const cross = (
  left: number | null,
  right: number | null,
  previousLeft: number | null,
  previousRight: number | null,
): boolean => {
  if (left === null || right === null || previousLeft === null || previousRight === null) {
    return false;
  }
  return (previousLeft <= previousRight && left > right)
    || (previousLeft >= previousRight && left < right);
};

const rollingHighest = (
  values: Array<number | null>,
  window: number,
): Array<number | null> => values.map((_, index) => {
  const start = Math.max(0, index - window + 1);
  let best: number | null = null;
  for (let i = start; i <= index; i += 1) {
    const value = values[i];
    if (value === null) continue;
    best = best === null || value > best ? value : best;
  }
  return best;
});

export function guppyAlertSeriesFromEmas(emas: GuppyEmas): GuppyAlertSeries {
  const length = emas.s3.length;
  const vcpUpCondition: boolean[] = new Array(length).fill(false);
  const vcpDownCondition: boolean[] = new Array(length).fill(false);
  const consolidationCondition: boolean[] = new Array(length).fill(false);
  const consolidation: boolean[] = new Array(length).fill(false);
  const flagCondition: boolean[] = new Array(length).fill(false);
  const bullMomentum: boolean[] = new Array(length).fill(false);
  const pullbackCondition: boolean[] = new Array(length).fill(false);

  const ema15Above30: Array<number | null> = new Array(length).fill(null);
  const ema3Ema5Range: Array<number | null> = new Array(length).fill(null);
  const fastRange: Array<number | null> = new Array(length).fill(null);

  let consolidationCountdown = 0;
  let bandDirection = 0;
  let bullMomentumArmed = false;
  let bullMomentumGraceLeft = 0;
  let previousFastAbove = false;
  let previousBullMomentumCore = false;
  let previousGraceLeft = 0;

  for (let i = 0; i < length; i += 1) {
    const s3 = num(emas.s3[i]);
    const s5 = num(emas.s5[i]);
    const s8 = num(emas.s8[i]);
    const s10 = num(emas.s10[i]);
    const s12 = num(emas.s12[i]);
    const s15 = num(emas.s15[i]);
    const l30 = num(emas.l30[i]);
    const l35 = num(emas.l35[i]);
    const l40 = num(emas.l40[i]);
    const l45 = num(emas.l45[i]);
    const l50 = num(emas.l50[i]);
    const l60 = num(emas.l60[i]);
    const fast = [s3, s5, s8, s10, s12, s15];
    const slow = [l30, l35, l40, l45, l50, l60];
    const ready = fast.every((value) => value !== null)
      && slow.every((value) => value !== null);

    const fastR = ready ? rangePct(fast) : null;
    const ema30Above60Pct = ready ? pct(l30, l60) : null;
    const consolidationRange = ready ? rangePct([s3, s5, s8]) : null;
    const ema3Ema5 = ready
      ? (Math.abs((s3 as number) - (s5 as number)) / (s5 as number)) * 100
      : null;
    const ema15Above30Pct = ready ? pct(s15, l30) : null;

    fastRange[i] = fastR;
    ema15Above30[i] = ema15Above30Pct;
    ema3Ema5Range[i] = ema3Ema5;

    if (ready) {
      vcpUpCondition[i] = fastR !== null
        && fastR <= GUPPY_ALERT_SPEC.fastRangePct
        && ema30Above60Pct !== null
        && ema30Above60Pct >= GUPPY_ALERT_SPEC.ema30Above60Pct;

      const slowBearishStack = lt(l30, l35)
        && lt(l35, l40)
        && lt(l40, l45)
        && lt(l45, l50)
        && lt(l50, l60);
      vcpDownCondition[i] = slowBearishStack
        && fastR !== null
        && fastR <= GUPPY_ALERT_SPEC.fastRangePct;

      consolidationCondition[i] = consolidationRange !== null
        && consolidationRange <= GUPPY_ALERT_SPEC.consolidationRangePct
        && gt(l30, l60);

      const withinFlagRange = ema3Ema5 !== null
        && ema3Ema5 <= GUPPY_ALERT_SPEC.flagEma3Ema5Pct;
      const previousWithinFlagRange = i > 0
        && ema3Ema5Range[i - 1] !== null
        && (ema3Ema5Range[i - 1] as number) <= GUPPY_ALERT_SPEC.flagEma3Ema5Pct;
      const fastLeaderBullish = gt(s5, s8) && gt(s5, s10) && gt(s5, s12) && gt(s5, s15);
      const slowBullishStack = gt(l30, l35)
        && gt(l35, l40)
        && gt(l40, l45)
        && gt(l45, l50)
        && gt(l50, l60);
      flagCondition[i] = withinFlagRange
        && previousWithinFlagRange
        && fastLeaderBullish
        && slowBullishStack
        && ema15Above30Pct !== null
        && ema15Above30Pct >= GUPPY_ALERT_SPEC.flagEma15Above30Pct;

      const fastTop = Math.max(...(fast as number[]));
      const fastBottom = Math.min(...(fast as number[]));
      const slowTop = Math.max(...(slow as number[]));
      const slowBottom = Math.min(...(slow as number[]));
      const fastFullyAbove = gt(fastBottom, slowTop);
      const fastFullyBelow = lt(fastTop, slowBottom);
      if (fastFullyAbove) bandDirection = 1;
      else if (fastFullyBelow) bandDirection = -1;
      else if (gt(s3, s15)) bandDirection = 1;
      else if (lt(s3, s15)) bandDirection = -1;

      const bullishCrossover = fastFullyAbove && !previousFastAbove;
      const bullishOverlap = !fastFullyAbove && !fastFullyBelow && gt(s3, s15);
      const bullishActivation = bullishCrossover || bullishOverlap;

      const pairs: Array<[number, number]> = [
        [0, 1], [0, 2], [0, 3], [0, 4], [0, 5],
        [1, 2], [1, 3], [1, 4], [1, 5],
        [2, 3], [2, 4], [2, 5],
        [3, 4], [3, 5],
        [4, 5],
      ];
      const previousFast = [
        num(emas.s3[i - 1]), num(emas.s5[i - 1]), num(emas.s8[i - 1]),
        num(emas.s10[i - 1]), num(emas.s12[i - 1]), num(emas.s15[i - 1]),
      ];
      const anyFastCrossover = pairs.some(([leftIndex, rightIndex]) => cross(
        fast[leftIndex],
        fast[rightIndex],
        previousFast[leftIndex],
        previousFast[rightIndex],
      ));

      if (anyFastCrossover) bullMomentumArmed = false;
      else if (bullishActivation) bullMomentumArmed = true;

      const ema3Above15Pct = pct(s3, s15);
      const core = bullMomentumArmed
        && bandDirection === 1
        && gt(s3, s15)
        && ema3Above15Pct !== null
        && ema3Above15Pct >= GUPPY_ALERT_SPEC.bullMomentumEma3Above15Pct;

      const wasValid = previousBullMomentumCore || previousGraceLeft > 0;
      if (anyFastCrossover && wasValid) {
        bullMomentumGraceLeft = GUPPY_ALERT_SPEC.bullMomentumGraceBars + 1;
      } else if (core) {
        bullMomentumGraceLeft = 0;
      } else {
        bullMomentumGraceLeft = Math.max(bullMomentumGraceLeft - 1, 0);
      }
      bullMomentum[i] = core || bullMomentumGraceLeft > 0;
      previousBullMomentumCore = core;
      previousGraceLeft = bullMomentumGraceLeft;
      previousFastAbove = fastFullyAbove;
    } else {
      previousFastAbove = false;
      previousBullMomentumCore = false;
    }

    if (consolidationCondition[i]) consolidationCountdown = GUPPY_ALERT_SPEC.consolidationHoldBars;
    else consolidationCountdown = Math.max(consolidationCountdown - 1, 0);
    consolidation[i] = consolidationCountdown > 0;
  }

  const expansionHigh = rollingHighest(ema15Above30, GUPPY_ALERT_SPEC.pullbackExpansionLookback);
  const below = emas.s3.map((value, index) => {
    const s3 = num(value);
    const s15 = num(emas.s15[index]);
    return lt(s3, s15) ? 1 : 0;
  });
  const priorBelowWindow = GUPPY_ALERT_SPEC.pullbackPriorBars;
  const belowSum = below.map((_, index) => {
    const start = Math.max(0, index - priorBelowWindow + 1);
    let total = 0;
    for (let i = start; i <= index; i += 1) total += below[i];
    return total;
  });

  for (let i = 0; i < length; i += 1) {
    const s3 = num(emas.s3[i]);
    const s15 = num(emas.s15[i]);
    const l30 = num(emas.l30[i]);
    const l60 = num(emas.l60[i]);
    const expansion = expansionHigh[i];
    const slowTrend = pct(l30, l60);
    const priorBarsBelow = i >= 1
      && num(emas.s15[i - GUPPY_ALERT_SPEC.pullbackPriorBars]) !== null
      && belowSum[i - 1] === GUPPY_ALERT_SPEC.pullbackPriorBars;
    const fastR = fastRange[i];
    pullbackCondition[i] = expansion !== null
      && expansion >= GUPPY_ALERT_SPEC.pullbackExpansionMinPct
      && slowTrend !== null
      && slowTrend >= GUPPY_ALERT_SPEC.pullbackSlowTrendMinPct
      && priorBarsBelow
      && fastR !== null
      && fastR <= GUPPY_ALERT_SPEC.pullbackFastRangeMaxPct
      && (!GUPPY_ALERT_SPEC.pullbackRequireAbove60
        || gt(s3, l60));
  }

  const trigger = (values: boolean[]): boolean[] => values.map(
    (value, index) => value && (index === 0 || !values[index - 1]),
  );

  const vcpUp = trigger(vcpUpCondition);
  const vcpDown = trigger(vcpDownCondition);
  const flag = trigger(flagCondition);
  const bullMomentumTrigger = trigger(bullMomentum);
  const pullback = trigger(pullbackCondition);
  const allUp = vcpUp.map((value, index) => value
    || flag[index]
    || consolidation[index]
    || pullback[index]);

  return { vcpUp, vcpDown, consolidation, flag, bullMomentum: bullMomentumTrigger, pullback, allUp };
}

export function guppyAlertSeries(closes: number[]): GuppyAlertSeries {
  return guppyAlertSeriesFromEmas({
    s3: ema(closes, 3),
    s5: ema(closes, 5),
    s8: ema(closes, 8),
    s10: ema(closes, 10),
    s12: ema(closes, 12),
    s15: ema(closes, 15),
    l30: ema(closes, 30),
    l35: ema(closes, 35),
    l40: ema(closes, 40),
    l45: ema(closes, 45),
    l50: ema(closes, 50),
    l60: ema(closes, 60),
  });
}

function lastTriggerBarsAgo(values: boolean[], window: number): number | null {
  const last = values.length - 1;
  const from = Math.max(0, values.length - window);
  for (let i = last; i >= from; i -= 1) {
    if (values[i]) return last - i;
  }
  return null;
}

export interface GuppyUpTrend {
  active: boolean;
  /** EMA3/EMA60 - 1, in percent. */
  trendPct: number | null;
  /** EMA30/EMA60 - 1, in percent. */
  fanPct: number | null;
}

export interface GuppyUpTrendSeries {
  active: boolean[];
  trendPct: Array<number | null>;
  fanPct: Array<number | null>;
}

/**
 * Guppy UpTrend condition per bar: the 30→60 EMA fan is fully stacked and the
 * short EMA3 sits above EMA60.
 */
export function guppyUpTrendSeries(closes: number[]): GuppyUpTrendSeries {
  const length = closes.length;
  const active: boolean[] = new Array(length).fill(false);
  const trendPct: Array<number | null> = new Array(length).fill(null);
  const fanPct: Array<number | null> = new Array(length).fill(null);
  if (length < 60) return { active, trendPct, fanPct };
  const e3 = ema(closes, 3);
  const e30 = ema(closes, 30);
  const e35 = ema(closes, 35);
  const e40 = ema(closes, 40);
  const e45 = ema(closes, 45);
  const e50 = ema(closes, 50);
  const e60 = ema(closes, 60);
  const value = (values: Array<number | null>, index: number): number | null => {
    const raw = values[index];
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  };
  for (let i = 0; i < length; i += 1) {
    const s3 = value(e3, i);
    const l30 = value(e30, i);
    const l35 = value(e35, i);
    const l40 = value(e40, i);
    const l45 = value(e45, i);
    const l50 = value(e50, i);
    const l60 = value(e60, i);
    if (s3 === null || l30 === null || l35 === null || l40 === null
      || l45 === null || l50 === null || l60 === null || l60 === 0) {
      continue;
    }
    active[i] = l30 > l35 && l35 > l40 && l40 > l45 && l45 > l50
      && l50 > l60 && s3 > l60;
    trendPct[i] = (s3 / l60 - 1) * 100;
    fanPct[i] = (l30 / l60 - 1) * 100;
  }
  return { active, trendPct, fanPct };
}

/**
 * Guppy UpTrend condition on the latest bar (see `guppyUpTrendSeries`).
 */
export function guppyUpTrend(closes: number[]): GuppyUpTrend {
  const series = guppyUpTrendSeries(closes);
  const last = closes.length - 1;
  if (last < 0) return { active: false, trendPct: null, fanPct: null };
  return {
    active: series.active[last],
    trendPct: series.trendPct[last],
    fanPct: series.fanPct[last],
  };
}

export function guppyAlertState(closes: number[], crossWindow = 5): GuppyAlertState {
  const series = guppyAlertSeries(closes);
  const last = series.vcpUp.length - 1;
  const vcpUpBarsAgo = lastTriggerBarsAgo(series.vcpUp, crossWindow);
  const vcpDownBarsAgo = lastTriggerBarsAgo(series.vcpDown, crossWindow);
  const flagBarsAgo = lastTriggerBarsAgo(series.flag, crossWindow);
  const bullMomentumBarsAgo = lastTriggerBarsAgo(series.bullMomentum, crossWindow);
  const pullbackBarsAgo = lastTriggerBarsAgo(series.pullback, crossWindow);
  return {
    vcpUp: vcpUpBarsAgo !== null,
    vcpUpBarsAgo,
    vcpDown: vcpDownBarsAgo !== null,
    vcpDownBarsAgo,
    consolidation: last >= 0 && series.consolidation[last],
    flag: flagBarsAgo !== null,
    flagBarsAgo,
    bullMomentum: bullMomentumBarsAgo !== null,
    bullMomentumBarsAgo,
    pullback: pullbackBarsAgo !== null,
    pullbackBarsAgo,
    allUp: last >= 0 && series.allUp[last],
  };
}
