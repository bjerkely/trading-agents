/**
 * Constituent participation ("signal breadth") for the Signals dashboard.
 *
 * The index-level scans in `ui/signals.ts` decide whether an *index* has a
 * signal. This module asks the same question of every *constituent* so a tile
 * can show how broad the move is: e.g. for "New RT Buys", how many members
 * also crossed their own RT above 1.0 in the last five sessions.
 *
 * States are computed once per symbol at build time and aggregated per index;
 * missing or short histories count as non-participants.
 */
import type { Bar, BreadthCount, SignalBreadth } from './types.ts';
import {
  dss,
  histogramAcceleration,
  macd,
  obv,
  ravi,
  relativeTimingCore,
  roc,
  rsi,
  sma,
  smaNullable,
  trueRange,
} from './indicators.ts';
import {
  efvrAlertState,
  efvrSeries,
  pocketPivotCounts,
  type EfvrAlertState,
  type PocketCounts,
} from './efvr.ts';
import { avwapAlertState, type AvwapAlertState } from './avwap.ts';
import { zvrAlertState, type ZvrAlertState } from './zvr.ts';
import { guppyAlertState, guppyUpTrend, type GuppyAlertState } from './guppy.ts';
import { atrPullbackAlertState, type AtrPullbackAlertState } from './atr-pullback.ts';
import {
  cammotraderAlertState,
  type CammotraderAlertState,
} from './cammotrader.ts';
import { kstAlertState, type KstAlertState } from './kst.ts';
import { lindaMacdAlertState, type LindaMacdAlertState } from './linda-macd.ts';
import { ttmSqueeze, type TtmState } from './ttm-squeeze.ts';
import { macdDivergenceState } from './macd-divergence.ts';
import {
  raviAlertSeries,
  raviIndicator,
  type RaviAlertState,
} from './ravi.ts';

/** Same "new signal" window as scanRt/scanMacd/scanDss. */
const CROSS_WINDOW = 5;
/** Enough history for every indicator (RT's 60-session ROC + smoothing). */
const MIN_BARS = 90;
/** ROC-tab lookback for recently strong names that have since cooled. */
const RSI_ROC_LOOKBACK = 5;
/** Bumped whenever the state shape changes so cached intraday state is stale. */
export const SIGNAL_STATE_VERSION = 13;

/** EP9 windows mirrored from viewer/screener.py. */
const EP9_WINDOWS = {
  '1M': 21, '3M': 63, '6M': 126, '1Y': 252,
} as const;
const EP9_VOLUME = 9_000_000;
const EP9_MOVE = 4.0;
const EP9_MIN_PRICE = 3.0;

export interface Ep9State {
  bull1M: number; bear1M: number; total1M: number;
  bull3M: number; bear3M: number; total3M: number;
  bull6M: number; bear6M: number; total6M: number;
  bull1Y: number; bear1Y: number; total1Y: number;
  score: number;
}

/** Count EP9 days: $3+ close, 9M+ volume and a ±4% move from the prior close. */
export function ep9Metrics(bars: Bar[]): Ep9State {
  const out: Record<string, number> = {
    bull1M: 0, bear1M: 0, total1M: 0,
    bull3M: 0, bear3M: 0, total3M: 0,
    bull6M: 0, bear6M: 0, total6M: 0,
    bull1Y: 0, bear1Y: 0, total1Y: 0,
  };
  for (const [window, length] of Object.entries(EP9_WINDOWS)) {
    const start = Math.max(1, bars.length - length);
    let bull = 0;
    let bear = 0;
    for (let i = start; i < bars.length; i += 1) {
      const close = bars[i]?.c;
      const previous = bars[i - 1]?.c;
      const volume = bars[i]?.v;
      if (!Number.isFinite(close) || !Number.isFinite(previous)
          || !Number.isFinite(volume)) continue;
      if ((previous as number) <= 0 || (close as number) < EP9_MIN_PRICE) {
        continue;
      }
      if ((volume as number) < EP9_VOLUME) continue;
      const change = ((close as number) / (previous as number) - 1) * 100;
      if (change >= EP9_MOVE) bull += 1;
      else if (change <= -EP9_MOVE) bear += 1;
    }
    out[`bull${window}`] = bull;
    out[`bear${window}`] = bear;
    out[`total${window}`] = bull + bear;
  }
  out.score = out.total1M + out.total3M + out.total6M + out.total1Y;
  return out as unknown as Ep9State;
}

export interface ConstituentSignalState {
  rt: {
    buy: boolean;
    sell: boolean;
    buyBarsAgo?: number | null;
    sellBarsAgo?: number | null;
    pullback: boolean;
    extreme: boolean;
  };
  macd: {
    bull: boolean;
    bear: boolean;
    bullBarsAgo?: number | null;
    bearBarsAgo?: number | null;
    accelerating: boolean;
    decelerating: boolean;
    /** Elder-valid histogram divergence (wave mode) confirmed recently. */
    bullDiv?: boolean;
    bearDiv?: boolean;
    bullDivBarsAgo?: number | null;
    bearDivBarsAgo?: number | null;
  };
  dss: {
    bull: boolean;
    bear: boolean;
    bullBarsAgo?: number | null;
    bearBarsAgo?: number | null;
    overbought: boolean;
    oversold: boolean;
  };
  /** Latest RSI(3) of ROC(1), or null during warm-up. */
  rsiRoc: number | null;
  /** Highest RSI(3) of ROC(1) over the last five bars. */
  rsiRoc5Max: number | null;
  /** EP9 Sugar Baby counts (daily bars; null in weekly states). */
  ep9: Ep9State | null;
  /** Completed EFFvR pocket pivots per 10/25/65/100/200-bar lookback. */
  pocketCounts: PocketCounts;
  /** 20-session average daily percentage range (100 × (H − L) / L). */
  adr: number | null;
  /** 20-session average dollar volume (close × volume). */
  dollarVolume: number | null;
  /** Latest RAVI heat state (RSI(21) of ALMA(21, 0.85, 6)). */
  ravi: {
    value: number | null;
    zone: 'COLD' | 'COOL' | 'NEUTRAL' | 'WARM' | 'HOT' | null;
    delta1: number | null;
    delta5: number | null;
    slope5: number | null;
    streak: number;
    crossed50BarsAgo: number | null;
    warming: boolean;
  };
  /** HMA low-to-high pivot alert; fires on the high pivot for 15 bars. */
  raviAlert: RaviAlertState;
  /** Latest OBV-spike RSI: RSI(2) of ROC(1) of RSI(3) of OBV. */
  obvSpikeRsi: number | null;
  /** Cross-sectional relative-strength rating, 1–99 (filled at build time). */
  rsRating: number | null;
  /** 0 = none, 1 = low, 2 = mid, 3 = high. */
  squeeze: number | null;
  ttm?: TtmState;
  /** Guppy v2 alert states (versioned separately from the chart overlay). */
  guppy2: GuppyAlertState;
  /** Base Guppy GMMA alert state (available to every user). */
  guppy: {
    uptrend: boolean;
    trendPct: number | null;
    fanPct: number | null;
  };
  /** Guppy GMMA uptrend: EMA30>35>40>45>50>60 and EMA3>EMA60. */
  guppyUpTrend?: boolean;
  /** EMA3/EMA60 − 1, in percent. */
  guppyTrendPct?: number | null;
  /** EMA30/EMA60 − 1, in percent. */
  guppyFanPct?: number | null;
  /** Latest daily ZVR state and screener alert flags. */
  zvr: ZvrAlertState;
  /** Effort vs Result score, bands and alerts. */
  efvr: EfvrAlertState;
  /** Anchored VWAP band state (default 1Y-high anchor). */
  avwap: AvwapAlertState;
  /** ATR Pullback crawl/almost/pullback states. */
  atr: AtrPullbackAlertState;
  /** KST crosses and histogram pivot states. */
  kst: KstAlertState;
  /** Linda Raschke SMA MACD pivots, divergences and setup states. */
  lmacd: LindaMacdAlertState;
  /** Cammotrader candle colours and ATR trailing-stop signals. */
  cam: CammotraderAlertState;
  /** Full state recomputed on weekly bars (absent for short histories). */
  weekly?: ConstituentSignalState | null;
}

function lastValue<T>(values: Array<T | null>): T | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const value = values[i];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

function raviZone(
  value: number | null,
): 'COLD' | 'COOL' | 'NEUTRAL' | 'WARM' | 'HOT' | null {
  if (value === null) return null;
  if (value < 20) return 'COLD';
  if (value < 40) return 'COOL';
  if (value < 60) return 'NEUTRAL';
  if (value < 80) return 'WARM';
  return 'HOT';
}

function raviState(closes: number[]): ConstituentSignalState['ravi'] {
  const series = ravi(closes);
  const last = series.length - 1;
  const value = last >= 0 ? series[last] : null;
  const at = (offset: number) => {
    const index = last - offset;
    return index >= 0 ? series[index] : null;
  };
  const prev1 = at(1);
  const prev5 = at(5);
  const delta1 = value !== null && prev1 !== null ? value - prev1 : null;
  const delta5 = value !== null && prev5 !== null ? value - prev5 : null;
  let streak = 0;
  for (let i = last; i > 0; i -= 1) {
    const current = series[i];
    const previous = series[i - 1];
    if (current === null || previous === null || current <= previous) break;
    streak += 1;
  }
  return {
    value,
    zone: raviZone(value),
    delta1,
    delta5,
    slope5: delta5 === null ? null : delta5 / 5,
    streak,
    crossed50BarsAgo: crossedBarsAgo(series, 'up', 50, 20),
    warming: delta5 !== null && delta5 > 0,
  };
}

function crossedBarsAgo(
  values: Array<number | null>,
  direction: 'up' | 'down',
  threshold: number,
  window: number,
): number | null {
  const last = values.length - 1;
  const from = Math.max(1, values.length - window);
  for (let i = last; i >= from; i -= 1) {
    const previous = values[i - 1];
    const current = values[i];
    if (previous === null || current === null) continue;
    if (direction === 'up'
      ? previous <= threshold && current > threshold
      : previous >= threshold && current < threshold) {
      return last - i;
    }
  }
  return null;
}

function crossedPairBarsAgo(
  left: Array<number | null>,
  right: Array<number | null>,
  direction: 'up' | 'down',
  window: number,
): number | null {
  const last = left.length - 1;
  const from = Math.max(1, left.length - window);
  for (let i = last; i >= from; i -= 1) {
    const leftPrev = left[i - 1];
    const rightPrev = right[i - 1];
    const leftNow = left[i];
    const rightNow = right[i];
    if (leftPrev === null || rightPrev === null
      || leftNow === null || rightNow === null) continue;
    if (direction === 'up'
      ? leftPrev <= rightPrev && leftNow > rightNow
      : leftPrev >= rightPrev && leftNow < rightNow) {
      return last - i;
    }
  }
  return null;
}

function wilder(
  values: Array<number | null>,
  period: number,
): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length <= period) return out;
  const seed = values.slice(1, period + 1);
  if (seed.some((value) => value === null)) return out;
  let previous = seed.reduce<number>((sum, value) => sum + (value ?? 0), 0) / period;
  out[period] = previous;
  for (let i = period + 1; i < values.length; i += 1) {
    const value = values[i];
    if (value === null) {
      out[i] = null;
      continue;
    }
    previous = (previous * (period - 1) + value) / period;
    out[i] = previous;
  }
  return out;
}

/** Average daily percentage range over the last `period` sessions. */
export const ADR_PERIOD = 20;

export function averageDailyRange(bars: Bar[], period = ADR_PERIOD): number | null {
  const ranges = bars.map((bar) => (
    Number.isFinite(bar.h) && Number.isFinite(bar.l) && bar.l > 0 && bar.h >= bar.l
      ? 100 * (bar.h - bar.l) / bar.l
      : null));
  const values = smaNullable(ranges, period);
  const last = values[values.length - 1];
  return last === undefined || last === null ? null : last;
}

/** Average daily dollar volume (close × volume) over `period` sessions. */
export function averageDollarVolume(bars: Bar[], period = ADR_PERIOD): number | null {
  const dollars = bars.map((bar) => (
    Number.isFinite(bar.c) && Number.isFinite(bar.v)
      ? bar.c * bar.v
      : null));
  const values = smaNullable(dollars, period);
  const last = values[values.length - 1];
  return last === undefined || last === null ? null : last;
}

export function constituentSignalState(
  bars: Bar[],
  crossWindow: number = CROSS_WINDOW,
  weeklyBars: Bar[] | null = null,
  withEp9: boolean = true,
): ConstituentSignalState | null {
  if (bars.length < MIN_BARS) return null;
  const weekly = weeklyBars && weeklyBars.length >= MIN_BARS
    ? constituentSignalState(weeklyBars, crossWindow, null, false)
    : null;

  const ep9 = withEp9 ? ep9Metrics(bars) : null;
  const closes = bars.map((bar) => bar.a);
  const highs = bars.map((bar) => bar.h);
  const lows = bars.map((bar) => bar.l);

  const rt = relativeTimingCore(closes, highs, lows);
  const macdSeries = macd(closes);
  const macdDiv = macdDivergenceState(bars, { stateWindow: crossWindow });
  const dssSeries = dss(closes, highs, lows);

  // Match buildMacd: acceleration of the latest histogram bar against the
  // previous one. A null previous bar is treated as flat.
  let lastHistIndex = macdSeries.hist.length - 1;
  while (lastHistIndex >= 0 && macdSeries.hist[lastHistIndex] === null) {
    lastHistIndex -= 1;
  }
  const lastHist = lastHistIndex >= 0 ? macdSeries.hist[lastHistIndex] : null;
  const previousHist = lastHistIndex > 0 ? macdSeries.hist[lastHistIndex - 1] : null;
  const accel = lastHist === null ? 'flat' : histogramAcceleration(previousHist, lastHist);

  const lastDss = lastValue(dssSeries.dss);
  const ttm = ttmSqueeze(bars.map((bar) => bar.c), highs, lows).at(-1)!;
  const squeeze = ttm.squeeze;
  const rsiRocSeries = rsi(roc(closes, 1), 3);
  const rsiRoc = lastValue(rsiRocSeries);
  const rsiRocWindow = rsiRocSeries
    .slice(-RSI_ROC_LOOKBACK)
    .filter((value): value is number => (
      typeof value === 'number' && Number.isFinite(value)));
  const rsiRoc5Max = rsiRocWindow.length ? Math.max(...rsiRocWindow) : null;
  const raviHeat = raviState(closes);
  const raviAlert = raviAlertSeries(raviIndicator(
    bars.map((bar) => bar.c),
    bars.map((bar) => bar.h),
    bars.map((bar) => bar.l),
  )).at(-1)!;

  const obvRsi3 = rsi(obv(closes, bars.map((bar) => bar.v)), 3);
  const obvRsiRoc = roc(obvRsi3, 1);
  const guardedObvRoc = obvRsiRoc.map((value, index) => {
    const previous = obvRsi3[index - 1];
    return previous !== null && previous !== undefined && previous !== 0
      ? value
      : null;
  });
  const obvSpikeRsi = lastValue(rsi(guardedObvRoc, 2));
  const volumes = bars.map((bar) => bar.v);
  const zvr = zvrAlertState(volumes);
  const efvrState = efvrAlertState(bars);
  const pocketCounts = pocketPivotCounts(efvrSeries(bars));
  const avwapState = avwapAlertState(bars);
  const guppy2 = guppyAlertState(closes, crossWindow);
  const guppyTrend = guppyUpTrend(closes);
  const rtBuyAgo = crossedBarsAgo(rt.rt, 'up', 1, crossWindow);
  const rtSellAgo = crossedBarsAgo(rt.rt, 'down', 1, crossWindow);
  const macdBullAgo = crossedPairBarsAgo(
    macdSeries.macd, macdSeries.signal, 'up', crossWindow);
  const macdBearAgo = crossedPairBarsAgo(
    macdSeries.macd, macdSeries.signal, 'down', crossWindow);
  const dssBullAgo = crossedPairBarsAgo(
    dssSeries.dss, dssSeries.trigger, 'up', crossWindow);
  const dssBearAgo = crossedPairBarsAgo(
    dssSeries.dss, dssSeries.trigger, 'down', crossWindow);

  return {
    rt: {
      buy: rtBuyAgo !== null,
      sell: rtSellAgo !== null,
      buyBarsAgo: rtBuyAgo,
      sellBarsAgo: rtSellAgo,
      pullback: lastValue(rt.pullback) === true,
      extreme: lastValue(rt.extreme) === true,
    },
    macd: {
      bull: macdBullAgo !== null,
      bear: macdBearAgo !== null,
      bullBarsAgo: macdBullAgo,
      bearBarsAgo: macdBearAgo,
      accelerating: accel === 'accelerating',
      decelerating: accel === 'decelerating',
      bullDiv: macdDiv.bullDiv,
      bearDiv: macdDiv.bearDiv,
      bullDivBarsAgo: macdDiv.bullDivBarsAgo,
      bearDivBarsAgo: macdDiv.bearDivBarsAgo,
    },
    dss: {
      bull: dssBullAgo !== null,
      bear: dssBearAgo !== null,
      bullBarsAgo: dssBullAgo,
      bearBarsAgo: dssBearAgo,
      overbought: lastDss !== null && lastDss > 80,
      oversold: lastDss !== null && lastDss < 20,
    },
    rsiRoc,
    rsiRoc5Max,
    ep9,
    ravi: raviHeat,
    raviAlert,
    obvSpikeRsi,
    rsRating: null,
    squeeze,
    ttm,
    guppy2,
    guppy: {
      uptrend: guppyTrend.active,
      trendPct: guppyTrend.trendPct,
      fanPct: guppyTrend.fanPct,
    },
    guppyUpTrend: guppyTrend.active,
    guppyTrendPct: guppyTrend.trendPct,
    guppyFanPct: guppyTrend.fanPct,
    zvr,
    efvr: efvrState,
    pocketCounts,
    adr: averageDailyRange(bars),
    dollarVolume: averageDollarVolume(bars),
    avwap: avwapState,
    atr: atrPullbackAlertState(bars),
    kst: kstAlertState(bars),
    lmacd: lindaMacdAlertState(bars),
    cam: cammotraderAlertState(bars, crossWindow),
    weekly,
  };
}

function count(
  members: string[],
  states: Map<string, ConstituentSignalState>,
  match: (state: ConstituentSignalState) => boolean,
): BreadthCount {
  let n = 0;
  for (const symbol of members) {
    const state = states.get(symbol);
    if (state && match(state)) n += 1;
  }
  return { n, total: members.length };
}

export function aggregateSignalBreadth(
  members: string[],
  states: Map<string, ConstituentSignalState>,
): SignalBreadth {
  const breadth = (match: (state: ConstituentSignalState) => boolean) =>
    count(members, states, match);

  let strongest: { symbol: string; rsiRoc: number } | null = null;
  let weakest: { symbol: string; rsiRoc: number } | null = null;
  let rsSum = 0;
  let rsCount = 0;
  let rsStrongest: { symbol: string; rating: number } | null = null;
  let rsWeakest: { symbol: string; rating: number } | null = null;
  for (const symbol of members) {
    const state = states.get(symbol);
    const value = state?.rsiRoc ?? null;
    if (value !== null) {
      if (strongest === null || value > strongest.rsiRoc) {
        strongest = { symbol, rsiRoc: value };
      }
      if (weakest === null || value < weakest.rsiRoc) {
        weakest = { symbol, rsiRoc: value };
      }
    }
    const rating = state?.rsRating ?? null;
    if (rating === null) continue;
    rsSum += rating;
    rsCount += 1;
    if (rsStrongest === null || rating > rsStrongest.rating) {
      rsStrongest = { symbol, rating };
    }
    if (rsWeakest === null || rating < rsWeakest.rating) {
      rsWeakest = { symbol, rating };
    }
  }

  return {
    rt: {
      buy: breadth((state) => state.rt.buy),
      sell: breadth((state) => state.rt.sell),
      pullback: breadth((state) => state.rt.pullback),
      extreme: breadth((state) => state.rt.extreme),
    },
    macd: {
      bull: breadth((state) => state.macd.bull),
      bear: breadth((state) => state.macd.bear),
      accelerating: breadth((state) => state.macd.accelerating),
      decelerating: breadth((state) => state.macd.decelerating),
    },
    dss: {
      bull: breadth((state) => state.dss.bull),
      bear: breadth((state) => state.dss.bear),
      overbought: breadth((state) => state.dss.overbought),
      oversold: breadth((state) => state.dss.oversold),
    },
    roc: {
      strong: breadth((state) => state.rsiRoc !== null && state.rsiRoc > 70),
      neutral: breadth(
        (state) => state.rsiRoc !== null
          && state.rsiRoc >= 30
          && state.rsiRoc <= 70,
      ),
      weak: breadth((state) => state.rsiRoc !== null && state.rsiRoc < 30),
      strongest,
      weakest,
    },
    rs: {
      strong: breadth((state) => state.rsRating !== null && state.rsRating >= 80),
      mid: breadth(
        (state) => state.rsRating !== null
          && state.rsRating >= 20
          && state.rsRating < 80,
      ),
      weak: breadth((state) => state.rsRating !== null && state.rsRating < 20),
      avg: rsCount ? Math.round((rsSum / rsCount) * 10) / 10 : null,
      strongest: rsStrongest,
      weakest: rsWeakest,
    },
    squeeze: {
      low: breadth((state) => state.squeeze === 1),
      mid: breadth((state) => state.squeeze === 2),
      high: breadth((state) => state.squeeze === 3),
    },
  };
}
