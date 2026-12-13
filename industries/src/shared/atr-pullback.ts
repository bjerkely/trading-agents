/**
 * ATR Pullback Detection, ported from the Pine "Average True Range with
 * Pullback Detection" script using its fixed defaults:
 *
 *  - ATR(5) with RMA smoothing
 *  - 50-bar historical ATR average
 *  - crawl below 0.5x average for 5 consecutive bars
 *  - almost-crawl below 0.7x average, but not crawl
 *  - pullback inside a +/-15% band around the average for 3 bars
 *  - pullback must arrive from above the band
 */
import type { Bar } from './types.ts';
import { rmaNullable, smaNullable, trueRange } from './indicators.ts';

export const ATR_PULLBACK_SPEC = {
  atrLength: 5,
  lookback: 50,
  crawlThreshold: 0.5,
  almostCrawlThreshold: 0.7,
  crawlBars: 5,
  bandPct: 15,
  pullbackMinBars: 3,
  requireAboveBand: true,
} as const;

export interface AtrPullbackSeries {
  atr: Array<number | null>;
  average: Array<number | null>;
  upper: Array<number | null>;
  lower: Array<number | null>;
  crawlThreshold: Array<number | null>;
  almostCrawlThreshold: Array<number | null>;
  crawl: boolean[];
  almostCrawl: boolean[];
  pullback: boolean[];
  any: boolean[];
}

export interface AtrPullbackAlertState {
  crawl: boolean;
  almostCrawl: boolean;
  pullback: boolean;
  any: boolean;
  atr: number | null;
  average: number | null;
  upper: number | null;
  lower: number | null;
}

export function atrPullbackSeries(bars: Bar[]): AtrPullbackSeries {
  const spec = ATR_PULLBACK_SPEC;
  const closes = bars.map((bar) => bar.c);
  const highs = bars.map((bar) => bar.h);
  const lows = bars.map((bar) => bar.l);
  const tr = trueRange(highs, lows, closes);
  const atr = rmaNullable(tr, spec.atrLength);
  const average = smaNullable(atr, spec.lookback);
  const upper: Array<number | null> = new Array(bars.length).fill(null);
  const lower: Array<number | null> = new Array(bars.length).fill(null);
  const crawlThreshold: Array<number | null> = new Array(bars.length).fill(null);
  const almostCrawlThreshold: Array<number | null> = new Array(bars.length).fill(null);
  const crawl: boolean[] = new Array(bars.length).fill(false);
  const almostCrawl: boolean[] = new Array(bars.length).fill(false);
  const pullback: boolean[] = new Array(bars.length).fill(false);
  const any: boolean[] = new Array(bars.length).fill(false);

  let crawlCounter = 0;
  let bandCounter = 0;
  let wasAboveBand = false;
  const bandMultiplier = spec.bandPct / 100;

  for (let i = 0; i < bars.length; i += 1) {
    const value = atr[i];
    const mean = average[i];
    if (value === null || mean === null) continue;

    const crawlLine = mean * spec.crawlThreshold;
    const almostLine = mean * spec.almostCrawlThreshold;
    const bandUpper = mean * (1 + bandMultiplier);
    const bandLower = mean * (1 - bandMultiplier);
    crawlThreshold[i] = crawlLine;
    almostCrawlThreshold[i] = almostLine;
    upper[i] = bandUpper;
    lower[i] = bandLower;

    const lowVolatility = value <= crawlLine;
    const almostHit = value <= almostLine && !lowVolatility;
    crawlCounter = lowVolatility ? crawlCounter + 1 : 0;
    crawl[i] = crawlCounter >= spec.crawlBars;
    almostCrawl[i] = almostHit;

    if (value > bandUpper) wasAboveBand = true;
    if (value < bandLower) wasAboveBand = false;
    const inside = value >= bandLower && value <= bandUpper;
    const cooling = !spec.requireAboveBand || (wasAboveBand && inside);
    bandCounter = inside ? bandCounter + 1 : 0;
    pullback[i] = inside
      && bandCounter >= spec.pullbackMinBars
      && cooling;
    any[i] = crawl[i] || almostCrawl[i] || pullback[i];
  }

  return {
    atr, average, upper, lower, crawlThreshold, almostCrawlThreshold,
    crawl, almostCrawl, pullback, any,
  };
}

function lastValue(values: Array<number | null>): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] !== null) return values[i];
  }
  return null;
}

export function atrPullbackAlertState(bars: Bar[]): AtrPullbackAlertState {
  const series = atrPullbackSeries(bars);
  const last = bars.length - 1;
  return {
    crawl: last >= 0 && series.crawl[last] === true,
    almostCrawl: last >= 0 && series.almostCrawl[last] === true,
    pullback: last >= 0 && series.pullback[last] === true,
    any: last >= 0 && series.any[last] === true,
    atr: lastValue(series.atr),
    average: lastValue(series.average),
    upper: lastValue(series.upper),
    lower: lastValue(series.lower),
  };
}
