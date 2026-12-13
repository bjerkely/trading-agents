/**
 * Historical highlight masks for the Viewer screener charts.
 *
 * The server's signals artifact keeps only the latest alert state, so this
 * module re-evaluates the existing Industries signal logic on bar prefixes.
 * It is bundled into viewer/static/chart-alerts.js by
 * `npm run build:alert-masks` in industries/.
 */
import type { Bar } from './types.ts';
import {
  dss,
  histogramAcceleration,
  macd,
  relativeTimingCore,
  roc,
  rsi,
} from './indicators.ts';
import { zvrAlertState } from './zvr.ts';
import { efvrAlertState } from './efvr.ts';
import { avwapAlertState } from './avwap.ts';
import { guppyAlertState, guppyUpTrendSeries } from './guppy.ts';
import { ttmSqueeze } from './ttm-squeeze.ts';
import { atrPullbackSeries } from './atr-pullback.ts';
import { kstSeries } from './kst.ts';
import { lindaMacdSeries } from './linda-macd.ts';
import { cammotraderSeries } from './cammotrader.ts';
import { raviAlertSeries, raviIndicator } from './ravi.ts';
import {
  macdDivergences,
  MACD_DIV_HOLD_BARS,
} from './macd-divergence.ts';

export interface AlertMaskOptions {
  alerts?: string[];
  minRsiRoc?: number | null;
  maxRsiRoc?: number | null;
  ep9?: { volume: number; move: number; minPrice: number } | null;
}

/** Alert key -> state group/field, mirrored from viewer/screener.py. */
const ALERT_PATHS: Record<string, [string, string]> = {
  'macd.bull': ['macd', 'bull'],
  'macd.bear': ['macd', 'bear'],
  'macd.accel': ['macd', 'accelerating'],
  'macd.decel': ['macd', 'decelerating'],
  'macd.bullDiv': ['macd', 'bullDiv'],
  'macd.bearDiv': ['macd', 'bearDiv'],
  'dss.bull': ['dss', 'bull'],
  'dss.bear': ['dss', 'bear'],
  'dss.overbought': ['dss', 'overbought'],
  'dss.oversold': ['dss', 'oversold'],
  'rt.buy': ['rt', 'buy'],
  'rt.sell': ['rt', 'sell'],
  'rt.pullback': ['rt', 'pullback'],
  'rt.extreme': ['rt', 'extreme'],
  'zvr.dryOut': ['zvr', 'dryOut'],
  'zvr.light': ['zvr', 'light'],
  'zvr.high': ['zvr', 'high'],
  'zvr.extreme': ['zvr', 'extreme'],
  'zvr.highDry': ['zvr', 'highDry'],
  'zvr.highLight': ['zvr', 'highLight'],
  'zvr.highVolumeWindow': ['zvr', 'highVolumeWindow'],
  'zvr.dryOutInARow': ['zvr', 'dryOutInARow'],
  'guppy2.vcpUp': ['guppy2', 'vcpUp'],
  'guppy2.vcpDown': ['guppy2', 'vcpDown'],
  'guppy2.consolidation': ['guppy2', 'consolidation'],
  'guppy2.flag': ['guppy2', 'flag'],
  'guppy2.bullMomentum': ['guppy2', 'bullMomentum'],
  'guppy2.pullback': ['guppy2', 'pullback'],
  'guppy2.allUp': ['guppy2', 'allUp'],
  'guppy.uptrend': ['guppy', 'uptrend'],
  'ttm.high': ['ttm', 'high'],
  'ttm.mid': ['ttm', 'mid'],
  'ttm.low': ['ttm', 'low'],
  'ttm.started': ['ttm', 'started'],
  'ttm.fired': ['ttm', 'fired'],
  'ttm.active': ['ttm', 'active'],
  'ttm.sqzActive': ['ttm', 'sqzActive'],
  'ttm.aClass': ['ttm', 'aClass'],
  'ttm.bullishMomentumThenSqueeze': ['ttm', 'bullishMomentumThenSqueeze'],
  'ttm.bearishMomentumThenSqueeze': ['ttm', 'bearishMomentumThenSqueeze'],
  'ttm.bullishMomentumSqueezeFired': ['ttm', 'bullishMomentumSqueezeFired'],
  'ttm.bearishMomentumSqueezeFired': ['ttm', 'bearishMomentumSqueezeFired'],
  'ttm.bullishDivergence': ['ttm', 'bullishDivergence'],
  'ttm.bearishDivergence': ['ttm', 'bearishDivergence'],
  'efvr.priceRange': ['efvr', 'priceRange'],
  'efvr.narrowRange': ['efvr', 'narrowRange'],
  'efvr.scoreCross': ['efvr', 'scoreCross'],
  'efvr.hold': ['efvr', 'hold'],
  'efvr.accumulation': ['efvr', 'accumulation'],
  'efvr.greatest': ['efvr', 'greatest'],
  'efvr.greenDot': ['efvr', 'greenDot'],
  'efvr.redDot': ['efvr', 'redDot'],
  'efvr.pocketPivot': ['efvr', 'pocketPivot'],
  'efvr.cvLow': ['efvr', 'cvLow'],
  'efvr.scoreSma': ['efvr', 'scoreSma'],
  'avwap.inside': ['avwap', 'insideBand'],
  'avwap.above': ['avwap', 'aboveBand'],
  'avwap.below': ['avwap', 'belowBand'],
  'avwap.gapAtr2': ['avwap', 'gapAtrAlert'],
  'atr.crawl': ['atr', 'crawl'],
  'atr.almostCrawl': ['atr', 'almostCrawl'],
  'atr.pullback': ['atr', 'pullback'],
  'atr.any': ['atr', 'any'],
  'kst.crossAboveSignal': ['kst', 'crossAboveSignal'],
  'kst.crossBelowSignal': ['kst', 'crossBelowSignal'],
  'kst.crossAboveZero': ['kst', 'crossAboveZero'],
  'kst.crossBelowZero': ['kst', 'crossBelowZero'],
  'kst.histPosAccelerating': ['kst', 'positiveAccelerating'],
  'kst.histPosDecelerating': ['kst', 'positiveDecelerating'],
  'kst.histNegAccelerating': ['kst', 'negativeAccelerating'],
  'kst.histNegDecelerating': ['kst', 'negativeDecelerating'],
  'kst.pivotHigh': ['kst', 'pivotHigh'],
  'kst.pivotLow': ['kst', 'pivotLow'],
  'kst.any': ['kst', 'any'],
  'lmacd.histogramFlippedBullish': ['lmacd', 'histogramFlippedBullish'],
  'lmacd.histogramFlippedBearish': ['lmacd', 'histogramFlippedBearish'],
  'lmacd.signalHighPivot': ['lmacd', 'signalHighPivot'],  'lmacd.signalLowPivot': ['lmacd', 'signalLowPivot'],
  'lmacd.macdHighPivot': ['lmacd', 'macdHighPivot'],
  'lmacd.macdLowPivot': ['lmacd', 'macdLowPivot'],
  'lmacd.seqHigherLows': ['lmacd', 'seqHigherLows'],
  'lmacd.bearDivergence': ['lmacd', 'bearDivergence'],
  'lmacd.bullDivergence': ['lmacd', 'bullDivergence'],
  'lmacd.antiActive': ['lmacd', 'antiActive'],
  'lmacd.firstCrossRecent': ['lmacd', 'firstCrossRecent'],
  'lmacd.any': ['lmacd', 'any'],
  'cam.buy': ['cam', 'buy'],
  'cam.sell': ['cam', 'sell'],
  'cam.stickyBuy': ['cam', 'stickyBuy'],
  'cam.stickySell': ['cam', 'stickySell'],
  'ravi.hmaLowHigh': ['raviAlert', 'active'],
};

/** Alert keys that fire on a specific cross/event bar. */
const CROSS_FIELDS: Record<string, [string, string]> = {
  'macd.bull': ['macd', 'bullBarsAgo'],
  'macd.bear': ['macd', 'bearBarsAgo'],
  'dss.bull': ['dss', 'bullBarsAgo'],
  'dss.bear': ['dss', 'bearBarsAgo'],
  'rt.buy': ['rt', 'buyBarsAgo'],
  'rt.sell': ['rt', 'sellBarsAgo'],
  'guppy2.vcpUp': ['guppy2', 'vcpUpBarsAgo'],
  'guppy2.vcpDown': ['guppy2', 'vcpDownBarsAgo'],
  'guppy2.flag': ['guppy2', 'flagBarsAgo'],
  'guppy2.bullMomentum': ['guppy2', 'bullMomentumBarsAgo'],
  'guppy2.pullback': ['guppy2', 'pullbackBarsAgo'],
};

/** Groups whose per-bar event state is cheap to derive from their series. */
const DIRECT_GROUPS = new Set([
  'macd', 'dss', 'rt', 'atr', 'kst', 'lmacd', 'guppy', 'ttm', 'cam',
]);

function stateValue(state: unknown, group: string, field: string): unknown {
  if (!state || typeof state !== 'object') return undefined;
  const section = (state as Record<string, unknown>)[group];
  if (!section || typeof section !== 'object') return undefined;
  return (section as Record<string, unknown>)[field];
}

/** Dates where each requested alert key is active. */
export function alertMaskDates(bars: Bar[], keys: string[]): string[] {
  const wanted = [...new Set(keys)].filter((key) => ALERT_PATHS[key]);
  if (!wanted.length || bars.length < 90) return [];
  const groups = new Set(wanted.map((key) => ALERT_PATHS[key][0]));
  const closes = bars.map((bar) => bar.c);
  const highs = bars.map((bar) => bar.h);
  const lows = bars.map((bar) => bar.l);
  const volumes = bars.map((bar) => bar.v);
  const macdSeries = groups.has('macd') ? macd(closes) : null;
  const macdDivWanted = wanted.includes('macd.bullDiv')
    || wanted.includes('macd.bearDiv');
  const macdDivByConfirm = new Map<number, { bull: boolean; bear: boolean }>();
  if (macdSeries && macdDivWanted) {
    for (const event of macdDivergences(bars)) {
      const first = event.confirmIndex;
      const lastActive = Math.min(first + MACD_DIV_HOLD_BARS, bars.length - 1);
      for (let index = first; index <= lastActive; index += 1) {
        const entry = macdDivByConfirm.get(index)
          ?? { bull: false, bear: false };
        if (event.kind === 'bull') entry.bull = true;
        else entry.bear = true;
        macdDivByConfirm.set(index, entry);
      }
    }
  }
  const dssSeries = groups.has('dss') ? dss(closes, highs, lows) : null;
  const rtSeries = groups.has('rt') ? relativeTimingCore(closes, highs, lows) : null;
  const guppyTrendSeries = groups.has('guppy') ? guppyUpTrendSeries(closes) : null;
  const ttmSeries = groups.has('ttm') ? ttmSqueeze(closes, highs, lows) : null;
  const atrSeries = groups.has('atr') ? atrPullbackSeries(bars) : null;
  const kstData = groups.has('kst') ? kstSeries(bars) : null;
  const lmacdData = groups.has('lmacd') ? lindaMacdSeries(bars) : null;
  const camData = groups.has('cam') ? cammotraderSeries(bars) : null;
  const raviAlerts = groups.has('raviAlert')
    ? raviAlertSeries(raviIndicator(closes, highs, lows))
    : null;
  const needsPrefix = groups.has('efvr')
    || groups.has('avwap') || groups.has('guppy2');
  const dates = new Set<string>();

  for (let i = 89; i < bars.length; i += 1) {
    const states: Record<string, unknown> = {};
    if (macdSeries) {
      const previousMacd = i > 0 ? macdSeries.macd[i - 1] : null;
      const previousSignal = i > 0 ? macdSeries.signal[i - 1] : null;
      const currentMacd = macdSeries.macd[i];
      const currentSignal = macdSeries.signal[i];
      const hist = macdSeries.hist[i];
      const acceleration = hist == null ? 'flat'
        : histogramAcceleration(i > 0 ? macdSeries.hist[i - 1] : null, hist);
      states.macd = {
        bull: previousMacd != null && previousSignal != null
          && currentMacd != null && currentSignal != null
          && previousMacd <= previousSignal && currentMacd > currentSignal,
        bear: previousMacd != null && previousSignal != null
          && currentMacd != null && currentSignal != null
          && previousMacd >= previousSignal && currentMacd < currentSignal,
        accelerating: acceleration === 'accelerating',
        decelerating: acceleration === 'decelerating',
        bullDiv: macdDivByConfirm.get(i)?.bull === true,
        bearDiv: macdDivByConfirm.get(i)?.bear === true,
      };
    }
    if (dssSeries) {
      const previousDss = i > 0 ? dssSeries.dss[i - 1] : null;
      const previousTrigger = i > 0 ? dssSeries.trigger[i - 1] : null;
      const currentDss = dssSeries.dss[i];
      const currentTrigger = dssSeries.trigger[i];
      states.dss = {
        bull: previousDss != null && previousTrigger != null
          && currentDss != null && currentTrigger != null
          && previousDss <= previousTrigger && currentDss > currentTrigger,
        bear: previousDss != null && previousTrigger != null
          && currentDss != null && currentTrigger != null
          && previousDss >= previousTrigger && currentDss < currentTrigger,
        overbought: currentDss != null && currentDss > 80,
        oversold: currentDss != null && currentDss < 20,
      };
    }
    if (rtSeries) {
      const previousRt = i > 0 ? rtSeries.rt[i - 1] : null;
      const currentRt = rtSeries.rt[i];
      states.rt = {
        buy: previousRt != null && currentRt != null
          && previousRt <= 1 && currentRt > 1,
        sell: previousRt != null && currentRt != null
          && previousRt >= 1 && currentRt < 1,
        pullback: rtSeries.pullback[i] === true,
        extreme: rtSeries.extreme[i] === true,
      };
    }
    if (guppyTrendSeries) {
      states.guppy = { uptrend: guppyTrendSeries.active[i] === true };
    }
    if (ttmSeries) {
      const item = ttmSeries[i];
      states.ttm = {
        ...item,
        high: item.squeeze === 3,
        mid: item.squeeze === 2,
        low: item.squeeze === 1,
      };
    }
    if (atrSeries) {
      states.atr = {
        crawl: atrSeries.crawl[i] === true,
        almostCrawl: atrSeries.almostCrawl[i] === true,
        pullback: atrSeries.pullback[i] === true,
        any: atrSeries.any[i] === true,
      };
    }
    if (kstData) {
      const kst = {
        crossAboveSignal: kstData.crossAboveSignal[i] === true,
        crossBelowSignal: kstData.crossBelowSignal[i] === true,
        crossAboveZero: kstData.crossAboveZero[i] === true,
        crossBelowZero: kstData.crossBelowZero[i] === true,
        positiveAccelerating: kstData.positiveAccelerating[i] === true,
        positiveDecelerating: kstData.positiveDecelerating[i] === true,
        negativeAccelerating: kstData.negativeAccelerating[i] === true,
        negativeDecelerating: kstData.negativeDecelerating[i] === true,
        pivotHigh: kstData.pivotHigh[i] !== null,
        pivotLow: kstData.pivotLow[i] !== null,
      };
      states.kst = {
        ...kst,
        any: Object.values(kst).some(Boolean),
      };
    }
    if (lmacdData) {
      const lmacd = {
        histogramFlippedBullish: lmacdData.histogramFlippedBullish[i] === true,
        histogramFlippedBearish: lmacdData.histogramFlippedBearish[i] === true,
        signalHighPivot: lmacdData.validSignalHigh[i] === true,
        signalLowPivot: lmacdData.validSignalLow[i] === true,
        macdHighPivot: lmacdData.validMacdHigh[i] === true,
        macdLowPivot: lmacdData.validMacdLow[i] === true,
        seqHigherLows: lmacdData.seqHigherLows[i] === true,
        bearDivergence: lmacdData.bearDivergence[i] === true,
        bullDivergence: lmacdData.bullDivergence[i] === true,
        antiActive: lmacdData.antiActive[i] === true,
        firstCrossRecent: lmacdData.firstCrossRecent[i] === true,
      };
      states.lmacd = {
        ...lmacd,
        any: Object.values(lmacd).some(Boolean),
      };
    }
    if (camData) {
      states.cam = {
        buy: camData.buy[i] === true,
        sell: camData.sell[i] === true,
        stickyBuy: camData.stickyBuy[i] === true,
        stickySell: camData.stickySell[i] === true,
      };
    }
    const prefix = needsPrefix ? bars.slice(0, i + 1) : null;
    if (groups.has('zvr')) states.zvr = zvrAlertState(volumes.slice(0, i + 1));
    if (groups.has('efvr') && prefix) states.efvr = efvrAlertState(prefix);
    if (groups.has('avwap') && prefix) states.avwap = avwapAlertState(prefix);
    if (groups.has('guppy2')) {
      states.guppy2 = guppyAlertState(closes.slice(0, i + 1), 10);
    }
    if (raviAlerts) states.raviAlert = raviAlerts[i];

    for (const key of wanted) {
      const [group, field] = ALERT_PATHS[key];
      const cross = CROSS_FIELDS[key];
      const active = DIRECT_GROUPS.has(group)
        ? Boolean(stateValue(states, group, field))
        : cross
          ? stateValue(states, group, cross[1]) === 0
          : Boolean(stateValue(states, group, field));
      if (active) dates.add(bars[i].d);
    }
  }
  return [...dates];
}

/** Dates where the screen's non-alert signal filters are true. */
export function signalMaskDates(bars: Bar[], options: AlertMaskOptions): string[] {
  const dates = new Set<string>();
  const n = bars.length;
  if (!n) return [];
  const closes = bars.map((bar) => bar.c);
  const volumes = bars.map((bar) => bar.v);

  const min = options.minRsiRoc;
  const max = options.maxRsiRoc;
  if (min != null || max != null) {
    const values = rsi(roc(closes, 1), 3);
    for (let i = 0; i < n; i += 1) {
      const value = values[i];
      if (value == null) continue;
      if (min != null && value < min) continue;
      if (max != null && value > max) continue;
      dates.add(bars[i].d);
    }
  }

  const ep9 = options.ep9;
  if (ep9) {
    for (let i = 1; i < n; i += 1) {
      const close = bars[i].c;
      const previous = bars[i - 1].c;
      if (!(previous > 0) || close < ep9.minPrice || bars[i].v < ep9.volume) {
        continue;
      }
      const change = (close / previous - 1) * 100;
      if (change >= ep9.move || change <= -ep9.move) dates.add(bars[i].d);
    }
  }
  return [...dates];
}

/** Union of alert and signal-filter highlight dates. */
export function highlightDates(
  bars: Bar[],
  options: AlertMaskOptions = {},
): string[] {
  const dates = new Set<string>();
  for (const date of alertMaskDates(bars, options.alerts || [])) dates.add(date);
  for (const date of signalMaskDates(bars, options)) dates.add(date);
  return [...dates];
}
