/** Cammotrader bars, ATR trailing stops and buy/sell signals.
 *
 * Ported from references/cammotrader.txt. The chart-timeframe candle colour
 * rules use the 14-bar high/low range and ATR(14); the fast/slow trailing stops
 * use ATR(5)/ATR(10). BUY/SELL fire when the fast trail crosses the slow trail.
 */
import type { Bar } from './types.ts';
import { ema, rmaNullable, sma, trueRange } from './indicators.ts';

export const CAMMOTRADER_SPEC = {
  lookback: 14,
  atrLength: 14,
  atrMultiplier: 2.5,
  fastAtrPeriod: 5,
  fastAtrMultiplier: 0.5,
  slowAtrPeriod: 10,
  slowAtrMultiplier: 3,
  emaLength: 9,
  smaLength: 20,
} as const;

export type CammotraderSpec = typeof CAMMOTRADER_SPEC;
export type CammotraderColor = 'green' | 'red' | 'yellow';

export interface CammotraderSeries {
  greenLevel: Array<number | null>;
  redLevel: Array<number | null>;
  color: CammotraderColor[];
  green: boolean[];
  red: boolean[];
  yellow: boolean[];
  fastTrail: Array<number | null>;
  slowTrail: Array<number | null>;
  buy: boolean[];
  sell: boolean[];
  stickyBuy: boolean[];
  stickySell: boolean[];
  /** Bars since the sticky BUY/SELL state last flipped true. */
  stickyBuyBarsAgo: Array<number | null>;
  stickySellBarsAgo: Array<number | null>;
  /** Trading sessions since the sticky BUY/SELL state last flipped true. */
  stickyBuySessionsAgo: Array<number | null>;
  stickySellSessionsAgo: Array<number | null>;
  /** Sessions since the last BUY/SELL event, even after the sticky side flips. */
  lastBuySessionsAgo: Array<number | null>;
  lastSellSessionsAgo: Array<number | null>;
  buyBarsAgo: Array<number | null>;
  sellBarsAgo: Array<number | null>;
  ema: Array<number | null>;
  sma: Array<number | null>;
}

export type CammotraderTrailSide = 'green' | 'red' | null;

export interface CammotraderAlertState {
  buy: boolean;
  sell: boolean;
  stickyBuy: boolean;
  stickySell: boolean;
  stickyBuyBarsAgo: number | null;
  stickySellBarsAgo: number | null;
  stickyBuySessionsAgo: number | null;
  stickySellSessionsAgo: number | null;
  lastBuySessionsAgo: number | null;
  lastSellSessionsAgo: number | null;
  buyBarsAgo: number | null;
  sellBarsAgo: number | null;
  green: boolean;
  red: boolean;
  yellow: boolean;
  greenLevel: number | null;
  redLevel: number | null;
  fastTrail: number | null;
  slowTrail: number | null;
  ema: number | null;
  sma: number | null;
}

function rollingExtreme(
  values: number[],
  period: number,
  kind: 'high' | 'low',
): Array<number | null> {
  const out = values.map(() => null as number | null);
  const size = Math.max(1, Math.trunc(period));
  for (let index = size - 1; index < values.length; index += 1) {
    let value = kind === 'high' ? -Infinity : Infinity;
    for (let pointer = index - size + 1; pointer <= index; pointer += 1) {
      const item = values[pointer];
      if (!Number.isFinite(item)) {
        value = NaN;
        break;
      }
      value = kind === 'high' ? Math.max(value, item) : Math.min(value, item);
    }
    if (Number.isFinite(value)) out[index] = value;
  }
  return out;
}

function trailSeries(
  source: Array<number | null>,
  atr: Array<number | null>,
  multiplier: number,
): Array<number | null> {
  const out: Array<number | null> = source.map(() => null);
  for (let index = 0; index < source.length; index += 1) {
    const close = source[index];
    const range = atr[index];
    if (close == null || range == null) continue;
    const previous = index > 0 ? (out[index - 1] ?? 0) : 0;
    const previousClose = index > 0 ? source[index - 1] : null;
    const stop = multiplier * range;
    const next = close > previous ? close - stop : close + stop;
    const continuation = close < previous
      && previousClose != null && previousClose < previous
      ? Math.min(previous, close + stop)
      : next;
    out[index] = close > previous
      && previousClose != null && previousClose > previous
      ? Math.max(previous, close - stop)
      : continuation;
  }
  return out;
}

function crossings(
  left: Array<number | null>,
  right: Array<number | null>,
  direction: 'over' | 'under',
): boolean[] {
  const out = left.map(() => false);
  for (let index = 1; index < left.length; index += 1) {
    const a0 = left[index - 1];
    const b0 = right[index - 1];
    const a1 = left[index];
    const b1 = right[index];
    if (a0 == null || b0 == null || a1 == null || b1 == null) continue;
    out[index] = direction === 'over'
      ? a0 <= b0 && a1 > b1
      : a0 >= b0 && a1 < b1;
  }
  return out;
}

function stickySeries(buy: boolean[], sell: boolean[]): {
  stickyBuy: boolean[];
  stickySell: boolean[];
} {
  const stickyBuy = buy.map(() => false);
  const stickySell = sell.map(() => false);
  let buyState = false;
  let sellState = false;
  for (let index = 0; index < buy.length; index += 1) {
    if (buy[index]) {
      buyState = true;
      sellState = false;
    } else if (sell[index]) {
      buyState = false;
      sellState = true;
    }
    stickyBuy[index] = buyState;
    stickySell[index] = sellState;
  }
  return { stickyBuy, stickySell };
}

function barsSince(events: boolean[]): Array<number | null> {
  let since: number | null = null;
  return events.map((event) => {
    if (event) since = 0;
    else if (since != null) since += 1;
    return since;
  });
}

/** Sessions since the last event; unlike sticky age, it survives flips. */
function eventSessionsAgo(
  bars: Bar[],
  events: boolean[],
): Array<number | null> {
  const out = new Array(events.length).fill(null) as Array<number | null>;
  let count = 0;
  let sessionKey = '';
  for (let index = 0; index < events.length; index += 1) {
    const key = String(bars[index]?.d || '').slice(0, 10) || sessionKey;
    if (events[index]) {
      count = 1;
      sessionKey = key;
      out[index] = 0;
    } else if (count === 0) {
      out[index] = null;
    } else {
      if (key && key !== sessionKey) {
        count += 1;
        sessionKey = key;
      }
      out[index] = count - 1;
    }
  }
  return out;
}

export function cammotraderSeries(
  bars: Bar[],
  options: Partial<CammotraderSpec> = {},
): CammotraderSeries {
  const spec = { ...CAMMOTRADER_SPEC, ...options };
  const n = bars.length;
  const closes = bars.map((bar) => bar.c);
  const highs = bars.map((bar) => bar.h);
  const lows = bars.map((bar) => bar.l);
  const atr = rmaNullable(
    trueRange(highs, lows, closes),
    Math.max(1, Math.trunc(spec.atrLength)),
  );
  const low = rollingExtreme(
    lows, Math.max(1, Math.trunc(spec.lookback)), 'low');
  const high = rollingExtreme(
    highs, Math.max(1, Math.trunc(spec.lookback)), 'high');
  const greenLevel = low.map((value, index) => (
    value == null || atr[index] == null
      ? null : value + spec.atrMultiplier * atr[index]!));
  const redLevel = high.map((value, index) => (
    value == null || atr[index] == null
      ? null : value - spec.atrMultiplier * atr[index]!));
  const color: CammotraderColor[] = closes.map((close, index) => {
    if (greenLevel[index] != null && close > greenLevel[index]!) return 'green';
    if (redLevel[index] != null && close < redLevel[index]!) return 'red';
    return 'yellow';
  });
  const fastAtr = rmaNullable(
    trueRange(highs, lows, closes),
    Math.max(1, Math.trunc(spec.fastAtrPeriod)),
  );
  const slowAtr = rmaNullable(
    trueRange(highs, lows, closes),
    Math.max(1, Math.trunc(spec.slowAtrPeriod)),
  );
  const fastTrail = trailSeries(closes, fastAtr, spec.fastAtrMultiplier);
  const slowTrail = trailSeries(closes, slowAtr, spec.slowAtrMultiplier);
  const buy = crossings(fastTrail, slowTrail, 'over');
  const sell = crossings(fastTrail, slowTrail, 'under');
  const sticky = stickySeries(buy, sell);
  const stickyBuyBarsAgo: Array<number | null> = new Array(n).fill(null);
  const stickySellBarsAgo: Array<number | null> = new Array(n).fill(null);
  let buyAge: number | null = null;
  let sellAge: number | null = null;
  for (let index = 0; index < n; index += 1) {
    if (sticky.stickyBuy[index]) {
      buyAge = buyAge === null ? 0 : buyAge + 1;
    } else {
      buyAge = null;
    }
    if (sticky.stickySell[index]) {
      sellAge = sellAge === null ? 0 : sellAge + 1;
    } else {
      sellAge = null;
    }
    stickyBuyBarsAgo[index] = buyAge;
    stickySellBarsAgo[index] = sellAge;
  }
  // Trading-session ages count distinct bar dates, not bars. This keeps
  // "last N sessions" correct on hourly/half-hour charts where a session
  // spans many bars.
  const sessionKeys = bars.map((bar) => String(bar.d || '').slice(0, 10));
  const stickyBuySessionsAgo: Array<number | null> = new Array(n).fill(null);
  const stickySellSessionsAgo: Array<number | null> = new Array(n).fill(null);
  let buySessionKey = '';
  let buySessionCount = 0;
  let sellSessionKey = '';
  let sellSessionCount = 0;
  for (let index = 0; index < n; index += 1) {
    if (sticky.stickyBuy[index]) {
      const key = sessionKeys[index] || buySessionKey;
      if (buySessionCount === 0) {
        buySessionCount = 1;
        buySessionKey = key;
      } else if (key !== buySessionKey) {
        buySessionCount += 1;
        buySessionKey = key;
      }
      stickyBuySessionsAgo[index] = buySessionCount - 1;
    } else {
      buySessionCount = 0;
      buySessionKey = '';
    }
    if (sticky.stickySell[index]) {
      const key = sessionKeys[index] || sellSessionKey;
      if (sellSessionCount === 0) {
        sellSessionCount = 1;
        sellSessionKey = key;
      } else if (key !== sellSessionKey) {
        sellSessionCount += 1;
        sellSessionKey = key;
      }
      stickySellSessionsAgo[index] = sellSessionCount - 1;
    } else {
      sellSessionCount = 0;
      sellSessionKey = '';
    }
  }
  return {
    greenLevel,
    redLevel,
    color,
    green: color.map((value) => value === 'green'),
    red: color.map((value) => value === 'red'),
    yellow: color.map((value) => value === 'yellow'),
    fastTrail,
    slowTrail,
    buy,
    sell,
    stickyBuy: sticky.stickyBuy,
    stickySell: sticky.stickySell,
    stickyBuyBarsAgo,
    stickySellBarsAgo,
    stickyBuySessionsAgo,
    stickySellSessionsAgo,
    lastBuySessionsAgo: eventSessionsAgo(bars, buy),
    lastSellSessionsAgo: eventSessionsAgo(bars, sell),
    buyBarsAgo: barsSince(buy),
    sellBarsAgo: barsSince(sell),
    ema: ema(closes, Math.max(1, Math.trunc(spec.emaLength))),
    sma: sma(closes, Math.max(1, Math.trunc(spec.smaLength))),
  };
}

/** Colour for the single slow-trail line: latest sticky state, then slope. */
export function cammotraderTrailSide(
  series: CammotraderSeries,
  index: number = -1,
): CammotraderTrailSide {
  const count = series?.slowTrail?.length ?? 0;
  if (!count) return null;
  const last = index < 0 ? count - 1 : Math.min(index, count - 1);
  if (last < 0) return null;
  if (series.stickyBuy[last]) return 'green';
  if (series.stickySell[last]) return 'red';
  const fast = series.fastTrail[last];
  const slow = series.slowTrail[last];
  if (fast == null || slow == null) return null;
  return fast > slow ? 'green' : 'red';
}

/** One live (forming-bar) Cammo tick: trail side/value and candle colour. */
export function cammotraderLiveTick(
  bars: Bar[],
  options: Partial<CammotraderSpec> = {},
): {
  side: CammotraderTrailSide;
  slowTrail: number | null;
  ema: number | null;
  sma: number | null;
  candleColor: CammotraderColor;
} {
  const series = cammotraderSeries(bars, options);
  const last = bars.length - 1;
  if (last < 0) {
    return {
      side: null,
      slowTrail: null,
      ema: null,
      sma: null,
      candleColor: 'yellow',
    };
  }
  return {
    side: cammotraderTrailSide(series),
    slowTrail: series.slowTrail[last],
    ema: series.ema[last],
    sma: series.sma[last],
    candleColor: series.color[last] ?? 'yellow',
  };
}

export function cammotraderAlertState(
  bars: Bar[],
  _crossWindow: number = 10,
  options: Partial<CammotraderSpec> = {},
): CammotraderAlertState {
  const series = cammotraderSeries(bars, options);
  const last = bars.length - 1;
  if (last < 0) {
    return {
      buy: false, sell: false, stickyBuy: false, stickySell: false,
      stickyBuyBarsAgo: null, stickySellBarsAgo: null,
      stickyBuySessionsAgo: null, stickySellSessionsAgo: null,
      lastBuySessionsAgo: null, lastSellSessionsAgo: null,
      buyBarsAgo: null, sellBarsAgo: null,
      green: false, red: false, yellow: false,
      greenLevel: null, redLevel: null, fastTrail: null, slowTrail: null,
      ema: null, sma: null,
    };
  }
  const color = series.color[last];
  return {
    buy: series.buy[last],
    sell: series.sell[last],
    stickyBuy: series.stickyBuy[last],
    stickySell: series.stickySell[last],
    stickyBuyBarsAgo: series.stickyBuyBarsAgo[last],
    stickySellBarsAgo: series.stickySellBarsAgo[last],
    stickyBuySessionsAgo: series.stickyBuySessionsAgo[last],
    stickySellSessionsAgo: series.stickySellSessionsAgo[last],
    lastBuySessionsAgo: series.lastBuySessionsAgo[last],
    lastSellSessionsAgo: series.lastSellSessionsAgo[last],
    buyBarsAgo: series.buyBarsAgo[last],
    sellBarsAgo: series.sellBarsAgo[last],
    green: color === 'green',
    red: color === 'red',
    yellow: color === 'yellow',
    greenLevel: series.greenLevel[last],
    redLevel: series.redLevel[last],
    fastTrail: series.fastTrail[last],
    slowTrail: series.slowTrail[last],
    ema: series.ema[last],
    sma: series.sma[last],
  };
}
