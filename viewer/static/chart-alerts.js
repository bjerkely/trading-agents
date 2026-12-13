"use strict";
var ChartAlerts = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/shared/alert-masks.ts
  var alert_masks_exports = {};
  __export(alert_masks_exports, {
    alertMaskDates: () => alertMaskDates,
    highlightDates: () => highlightDates,
    signalMaskDates: () => signalMaskDates
  });

  // src/shared/indicators.ts
  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    let sum = 0;
    for (let i = 0; i < values.length; i += 1) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length < period) return out;
    let seed = 0;
    for (let i = 0; i < period; i += 1) seed += values[i];
    seed /= period;
    out[period - 1] = seed;
    const k = 2 / (period + 1);
    let prev = seed;
    for (let i = period; i < values.length; i += 1) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }
  var GUPPY_SHORT_PERIODS = [3, 5, 8, 10, 12, 15];
  var GUPPY_LONG_PERIODS = [30, 35, 40, 45, 50, 60];
  var GUPPY_SHORT_COLORS = ["#22c55e", "#4ade80", "#a3e635", "#facc15", "#fbbf24", "#fb923c"];
  var GUPPY_LONG_COLORS = ["#38bdf8", "#60a5fa", "#818cf8", "#a78bfa", "#c084fc", "#e879f9"];
  var GUPPY_SPECS = [
    ...GUPPY_SHORT_PERIODS.map((period, i) => ({
      key: `guppy-${period}`,
      label: `${period} EMA`,
      period,
      kind: "ema",
      color: GUPPY_SHORT_COLORS[i],
      band: "short"
    })),
    ...GUPPY_LONG_PERIODS.map((period, i) => ({
      key: `guppy-${period}`,
      label: `${period} EMA`,
      period,
      kind: "ema",
      color: GUPPY_LONG_COLORS[i],
      band: "long"
    }))
  ];
  var MACD_SPEC = { fast: 12, slow: 26, signal: 9 };
  function histogramAcceleration(previous, value) {
    if (previous === null || value === previous) return "flat";
    const away = value >= 0 ? value > previous : value < previous;
    return away ? "accelerating" : "decelerating";
  }
  function macd(values, fast = MACD_SPEC.fast, slow = MACD_SPEC.slow, signal = MACD_SPEC.signal) {
    const n = values.length;
    const macdOut = new Array(n).fill(null);
    const signalOut = new Array(n).fill(null);
    const histOut = new Array(n).fill(null);
    if (fast <= 0 || slow <= 0 || signal <= 0 || n === 0) {
      return { macd: macdOut, signal: signalOut, hist: histOut };
    }
    const fastLine = ema(values, fast);
    const slowLine = ema(values, slow);
    for (let i = 0; i < n; i += 1) {
      const f = fastLine[i];
      const s = slowLine[i];
      if (f !== null && s !== null) macdOut[i] = f - s;
    }
    const start = macdOut.findIndex((v) => v !== null);
    if (start < 0) return { macd: macdOut, signal: signalOut, hist: histOut };
    const segment = macdOut.slice(start).map((v) => v);
    const signalLine = ema(segment, signal);
    for (let j = 0; j < signalLine.length; j += 1) {
      const s = signalLine[j];
      if (s === null) continue;
      const idx = start + j;
      signalOut[idx] = s;
      histOut[idx] = macdOut[idx] - s;
    }
    return { macd: macdOut, signal: signalOut, hist: histOut };
  }
  var DSS_SPEC = {
    pds: 10,
    emaLength: 9,
    triggerLength: 5,
    overbought: 80,
    oversold: 20
  };
  function emaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const k = 2 / (period + 1);
    let prev = null;
    let seedSum = 0;
    let seedCount = 0;
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (prev === null) {
        if (v === null) continue;
        seedSum += v;
        seedCount += 1;
        if (seedCount === period) {
          prev = seedSum / period;
          out[i] = prev;
        }
        continue;
      }
      if (v === null) {
        out[i] = prev;
        continue;
      }
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }
  function stochastic(source, high, low, length) {
    const n = source.length;
    const out = new Array(n).fill(null);
    if (length <= 0) return out;
    for (let i = length - 1; i < n; i += 1) {
      const value = source[i];
      if (value === null) continue;
      let highest = -Infinity;
      let lowest = Infinity;
      let valid = true;
      for (let j = i - length + 1; j <= i; j += 1) {
        const h = high[j];
        const l = low[j];
        if (h === null || l === null) {
          valid = false;
          break;
        }
        if (h > highest) highest = h;
        if (l < lowest) lowest = l;
      }
      if (!valid) continue;
      const range = highest - lowest;
      if (range <= 0) continue;
      out[i] = Math.max(0, Math.min(100, 100 * (value - lowest) / range));
    }
    return out;
  }
  function dss(closes, highs, lows, pds = DSS_SPEC.pds, emaLength = DSS_SPEC.emaLength, triggerLength = DSS_SPEC.triggerLength) {
    const pre = emaNullable(
      stochastic(closes, highs, lows, pds),
      emaLength
    );
    const smooth = emaNullable(
      stochastic(pre, pre, pre, pds),
      emaLength
    );
    return {
      dss: smooth,
      trigger: emaNullable(smooth, triggerLength)
    };
  }
  function roc(values, length) {
    const out = new Array(values.length).fill(null);
    if (length <= 0) return out;
    for (let i = length; i < values.length; i += 1) {
      const current = values[i];
      const previous = values[i - length];
      if (current === null || current === void 0 || previous === null || previous === void 0) continue;
      if (previous <= 0) continue;
      out[i] = (current / previous - 1) * 100;
    }
    return out;
  }
  function rmaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    let sum = 0;
    let count = 0;
    let previous = null;
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      if (value === null || value === void 0) {
        sum = 0;
        count = 0;
        previous = null;
        continue;
      }
      if (previous === null) {
        sum += value;
        count += 1;
        if (count === period) {
          previous = sum / period;
          out[i] = previous;
        }
      } else {
        previous += (value - previous) / period;
        out[i] = previous;
      }
    }
    return out;
  }
  function alma(values, period = 21, offset = 0.85, sigma = 6) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || sigma <= 0) return out;
    const m = Math.floor(offset * (period - 1));
    const s = period / sigma;
    const weights = new Array(period);
    let norm = 0;
    for (let k = 0; k < period; k += 1) {
      const weight = Math.exp(-((k - m) ** 2) / (2 * s * s));
      weights[k] = weight;
      norm += weight;
    }
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0;
      let valid = true;
      for (let k = 0; k < period; k += 1) {
        const value = values[i - (period - 1 - k)];
        if (value === null || value === void 0) {
          valid = false;
          break;
        }
        sum += weights[k] * value;
      }
      if (valid && norm > 0) out[i] = sum / norm;
    }
    return out;
  }
  function rsi(values, period = 14) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const gains = new Array(values.length).fill(null);
    const losses = new Array(values.length).fill(null);
    for (let i = 1; i < values.length; i += 1) {
      const current = values[i];
      const previous = values[i - 1];
      if (current === null || current === void 0 || previous === null || previous === void 0) continue;
      const change = current - previous;
      gains[i] = Math.max(change, 0);
      losses[i] = Math.max(-change, 0);
    }
    const avgGain = rmaNullable(gains, period);
    const avgLoss = rmaNullable(losses, period);
    for (let i = 0; i < values.length; i += 1) {
      const gain = avgGain[i];
      const loss = avgLoss[i];
      if (gain === null || loss === null) continue;
      if (loss === 0) out[i] = gain === 0 ? 50 : 100;
      else if (gain === 0) out[i] = 0;
      else out[i] = 100 - 100 / (1 + gain / loss);
    }
    return out;
  }
  function stdev(values, length) {
    const out = new Array(values.length).fill(null);
    if (length <= 0) return out;
    for (let i = length - 1; i < values.length; i += 1) {
      let sum = 0;
      let sumSq = 0;
      for (let j = i - length + 1; j <= i; j += 1) {
        sum += values[j];
        sumSq += values[j] * values[j];
      }
      const mean = sum / length;
      out[i] = Math.sqrt(Math.max(0, sumSq / length - mean * mean));
    }
    return out;
  }
  function trueRange(highs, lows, closes) {
    const out = new Array(closes.length).fill(null);
    for (let i = 1; i < closes.length; i += 1) {
      out[i] = Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - closes[i - 1]),
        Math.abs(lows[i] - closes[i - 1])
      );
    }
    return out;
  }
  function smaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0;
      let valid = true;
      for (let j = i - period + 1; j <= i; j += 1) {
        const value = values[j];
        if (value === null) {
          valid = false;
          break;
        }
        sum += value;
      }
      if (valid) out[i] = sum / period;
    }
    return out;
  }
  var RT_SPEC = {
    shortRoc: [5, 10, 15],
    shortSmooth: 5,
    longRoc: [20, 40, 60],
    longSmooth: 13,
    sensitivity: 8,
    squeezeLength: 20,
    bbMult: 2,
    kcMultipliers: [1, 1.5, 2],
    pullbackSlow: 7,
    pullbackShort: 15,
    pullbackLongIncrease: 20,
    pullbackMaxSpread: 12,
    extremeSlow: 15,
    extremeFastRatio: 0.6
  };
  function relativeTimingCore(closes, highs, lows) {
    const shortRocs = RT_SPEC.shortRoc.map((length) => roc(closes, length));
    const rawShort = closes.map((_, i) => {
      const values = shortRocs.map((line) => line[i]);
      if (values.some((v) => v === null)) return null;
      return values.reduce((n, v) => n + v, 0) / values.length;
    });
    const shortSmooth = emaNullable(rawShort, RT_SPEC.shortSmooth);
    const rt = shortSmooth.map(
      (value) => value === null ? null : 2 / (1 + Math.exp(-RT_SPEC.sensitivity * (value / 100)))
    );
    const longRocs = RT_SPEC.longRoc.map((length) => roc(closes, length));
    const rawLong = closes.map((_, i) => {
      const values = longRocs.map((line) => line[i]);
      if (values.some((v) => v === null)) return null;
      return values.reduce((n, v) => n + v, 0) / values.length;
    });
    const longSmooth = emaNullable(rawLong, RT_SPEC.longSmooth);
    const basis = sma(closes, RT_SPEC.squeezeLength);
    const deviation = stdev(closes, RT_SPEC.squeezeLength);
    const atr = smaNullable(
      trueRange(highs, lows, closes),
      RT_SPEC.squeezeLength
    );
    const squeeze = new Array(closes.length).fill(null);
    for (let i = 0; i < closes.length; i += 1) {
      const mid = basis[i];
      const dev = deviation[i];
      const avgTr = atr[i];
      if (mid === null || dev === null || avgTr === null) continue;
      const bbUpper = mid + RT_SPEC.bbMult * dev;
      const bbLower = mid - RT_SPEC.bbMult * dev;
      const kcUpperLow = mid + avgTr * RT_SPEC.kcMultipliers[2];
      const kcLowerLow = mid - avgTr * RT_SPEC.kcMultipliers[2];
      const kcUpperMid = mid + avgTr * RT_SPEC.kcMultipliers[1];
      const kcLowerMid = mid - avgTr * RT_SPEC.kcMultipliers[1];
      const kcUpperHigh = mid + avgTr * RT_SPEC.kcMultipliers[0];
      const kcLowerHigh = mid - avgTr * RT_SPEC.kcMultipliers[0];
      const noSqueeze = bbLower < kcLowerLow || bbUpper > kcUpperLow;
      const low = bbLower >= kcLowerLow || bbUpper <= kcUpperLow;
      const medium = bbLower >= kcLowerMid || bbUpper <= kcUpperMid;
      const high = bbLower >= kcLowerHigh || bbUpper <= kcUpperHigh;
      squeeze[i] = noSqueeze ? 0 : high ? 3 : medium ? 2 : low ? 1 : 0;
    }
    const pullback = new Array(closes.length).fill(null);
    const extreme = new Array(closes.length).fill(null);
    let longAtGreen = null;
    let maxShortSinceGreen = null;
    for (let i = 0; i < closes.length; i += 1) {
      const short = shortSmooth[i];
      const long = longSmooth[i];
      const rtValue = rt[i];
      const sqz = squeeze[i];
      if (short === null || long === null || rtValue === null || sqz === null) {
        continue;
      }
      const previousRt = i > 0 ? rt[i - 1] : null;
      const crossUp = previousRt !== null && previousRt <= 1 && rtValue > 1;
      if (crossUp) {
        longAtGreen = long;
        maxShortSinceGreen = short;
      } else if (rtValue >= 1) {
        maxShortSinceGreen = maxShortSinceGreen === null ? short : Math.max(maxShortSinceGreen, short);
      } else {
        longAtGreen = null;
        maxShortSinceGreen = null;
      }
      const squeezeActive = sqz > 0;
      const original = long > RT_SPEC.pullbackSlow && short < long && short >= -5 && squeezeActive;
      const extended = short > long && rtValue >= 1 && maxShortSinceGreen !== null && maxShortSinceGreen >= RT_SPEC.pullbackShort && longAtGreen !== null && long - longAtGreen >= RT_SPEC.pullbackLongIncrease && short - long < RT_SPEC.pullbackMaxSpread;
      pullback[i] = original || extended;
      extreme[i] = long > RT_SPEC.extremeSlow && short >= long * RT_SPEC.extremeFastRatio;
    }
    return {
      rt,
      short: shortSmooth,
      long: longSmooth,
      squeeze,
      pullback,
      extreme
    };
  }

  // src/shared/weis.ts
  var WEIS_STICKY_BARS = 60;
  function average(values) {
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }
  function weis(closes, volumes, options = {}) {
    const trendLength = options.trendDetectionLength ?? 2;
    const referenceWaves = options.referenceWaves ?? 10;
    const multiplier = options.largeWaveMultiplier ?? 2;
    const stickyBars = options.stickyBars ?? WEIS_STICKY_BARS;
    const out = [];
    const bullishHistory = [];
    const bearishHistory = [];
    let trend = 0;
    let movPrevious = 0;
    let wave = 0;
    let waveBars = 0;
    let waveVolume = 0;
    let lastCompletedBullish = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < closes.length; i += 1) {
      const volume = volumes[i] ?? 0;
      const mov = i > 0 ? closes[i] > closes[i - 1] ? 1 : closes[i] < closes[i - 1] ? -1 : 0 : 0;
      trend = mov !== 0 && mov !== movPrevious ? mov : trend;
      movPrevious = mov;
      let rising = false;
      let falling = false;
      if (i >= trendLength) {
        rising = true;
        falling = true;
        for (let j = i; j > i - trendLength; j -= 1) {
          if (!(closes[j] > closes[j - 1])) rising = false;
          if (!(closes[j] < closes[j - 1])) falling = false;
        }
      }
      const isTrending = rising || falling;
      const previousWave = wave;
      wave = trend !== previousWave && isTrending ? trend : previousWave;
      const waveChanged = wave !== previousWave;
      const previousVolume = waveVolume;
      const previousBars = waveBars;
      waveVolume = wave === previousWave ? previousVolume + volume : volume;
      waveBars = waveChanged ? 1 : previousBars + 1;
      let completedBullish = false;
      let completedBearish = false;
      let completedValue = null;
      let completedRatio = null;
      if (waveChanged && previousVolume > 0) {
        if (previousWave === 1) {
          const prior = average(bullishHistory);
          completedBullish = prior !== null && prior > 0 && previousVolume >= multiplier * prior;
          completedValue = previousVolume;
          completedRatio = prior !== null && prior > 0 ? previousVolume / prior : null;
          bullishHistory.push(previousVolume);
          while (bullishHistory.length > referenceWaves) bullishHistory.shift();
          if (completedBullish) lastCompletedBullish = i;
        } else if (previousWave === -1) {
          const prior = average(bearishHistory);
          completedBearish = prior !== null && prior > 0 && previousVolume >= multiplier * prior;
          completedValue = previousVolume;
          completedRatio = prior !== null && prior > 0 ? previousVolume / prior : null;
          bearishHistory.push(previousVolume);
          while (bearishHistory.length > referenceWaves) bearishHistory.shift();
        }
      }
      const bullishReference = average(bullishHistory);
      const bearishReference = average(bearishHistory);
      const currentValue = waveVolume;
      const largeBullish = wave === 1 && bullishReference !== null && bullishReference > 0 && currentValue >= multiplier * bullishReference;
      const largeBearish = wave === -1 && bearishReference !== null && bearishReference > 0 && currentValue >= multiplier * bearishReference;
      const stickyBullish = i - lastCompletedBullish < stickyBars;
      out.push({
        wave,
        waveBars,
        waveVolume,
        currentValue,
        bullishReference,
        bearishReference,
        largeBullish,
        largeBearish,
        completedBullish,
        completedBearish,
        completedValue,
        completedRatio,
        stickyBullish
      });
    }
    return out;
  }

  // src/shared/zvr.ts
  var ZVR_SPEC = {
    lookbackDays: 30,
    dryOutPct: 60,
    lightPct: 85,
    highPct: 150,
    extremePct: 200
  };
  var ZVR_ALERT_SPEC = {
    sequenceWindow: 20,
    highVolumeLookback: 30,
    highVolumeThreshold: 10,
    dryOutRows: 2
  };
  function zvrCategory(value, thresholds = ZVR_SPEC) {
    if (value === null || !Number.isFinite(value)) return null;
    if (value >= thresholds.extremePct) return "extreme";
    if (value >= thresholds.highPct) return "high";
    if (value <= thresholds.dryOutPct) return "dry-out";
    if (value <= thresholds.lightPct) return "light";
    return "normal";
  }
  function zvr(volumes, lookbackDays = ZVR_SPEC.lookbackDays) {
    const out = new Array(volumes.length).fill(null);
    if (lookbackDays <= 0) return out;
    for (let i = 0; i < volumes.length; i += 1) {
      const current = volumes[i];
      if (current === null || current === void 0 || !Number.isFinite(current) || current <= 0) continue;
      let sum = 0;
      let count = 0;
      const from = Math.max(0, i - lookbackDays);
      for (let j = from; j < i; j += 1) {
        const prior = volumes[j];
        if (prior === null || prior === void 0 || !Number.isFinite(prior) || prior <= 0) continue;
        sum += prior;
        count += 1;
      }
      if (count === 0 || sum <= 0) continue;
      out[i] = current / (sum / count) * 100;
    }
    return out;
  }
  function isHigh(category) {
    return category === "high" || category === "extreme";
  }
  function isLow(category, allowLight) {
    return category === "dry-out" || allowLight && category === "light";
  }
  function zvrAlertState(volumes, options = {}) {
    const lookbackDays = options.lookbackDays ?? ZVR_SPEC.lookbackDays;
    const thresholds = options.thresholds ?? ZVR_SPEC;
    const sequenceWindow = options.sequenceWindow ?? ZVR_ALERT_SPEC.sequenceWindow;
    const highVolumeLookback = options.highVolumeLookback ?? ZVR_ALERT_SPEC.highVolumeLookback;
    const highVolumeThreshold = options.highVolumeThreshold ?? ZVR_ALERT_SPEC.highVolumeThreshold;
    const dryOutRows = options.dryOutRows ?? ZVR_ALERT_SPEC.dryOutRows;
    const values = zvr(volumes, lookbackDays);
    const categories = values.map((value) => zvrCategory(value, thresholds));
    const last = categories.length - 1;
    const latestCategory = last >= 0 ? categories[last] : null;
    const sequence = (allowLight) => {
      if (last < 0) return false;
      for (let d = last; d >= 1; d -= 1) {
        if (!isLow(categories[d], allowLight) || !isLow(categories[d - 1], allowLight)) continue;
        for (let e = d - 2; e >= 2; e -= 1) {
          if (!isHigh(categories[e]) || !isHigh(categories[e - 1]) || !isHigh(categories[e - 2])) continue;
          const start = e - 2;
          if (last - start < sequenceWindow) return true;
          break;
        }
      }
      return false;
    };
    const highVolumeStart = Math.max(0, last + 1 - highVolumeLookback);
    let highCount = 0;
    for (let i = highVolumeStart; i <= last; i += 1) {
      if (isHigh(categories[i])) highCount += 1;
    }
    let dryStreak = 0;
    for (let i = last; i >= 0; i -= 1) {
      if (categories[i] !== "dry-out") break;
      dryStreak += 1;
    }
    return {
      ratio: last >= 0 ? values[last] : null,
      category: latestCategory,
      dryOut: latestCategory === "dry-out",
      light: latestCategory === "light",
      high: latestCategory === "high",
      extreme: latestCategory === "extreme",
      highDry: sequence(false),
      highLight: sequence(true),
      highVolumeWindow: highCount > highVolumeThreshold,
      dryOutInARow: dryStreak >= dryOutRows
    };
  }

  // src/shared/cmf.ts
  var CMF_SPEC = {
    length: 20,
    hmaLength: 9,
    leftBars: 1,
    rightBars: 1,
    pivotLookback: 1,
    divLookback: 1,
    bullDivCountLookback: 100,
    minRisingPivots: 2,
    minFallingHighPivots: 2,
    risingHoldBars: 3,
    minBullDivsInRow: 2,
    bullDivStreakHoldBars: 5,
    accumLevel: -0.1,
    accumBarsReq: 15,
    flagLookback: 20,
    flagHoldBars: 3,
    divAtrMult: 0.2,
    atrLength: 14
  };
  function wma(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const denominator = period * (period + 1) / 2;
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0;
      let valid = true;
      for (let j = 0; j < period; j += 1) {
        const value = values[i - period + 1 + j];
        if (value === null) {
          valid = false;
          break;
        }
        sum += value * (j + 1);
      }
      if (valid) out[i] = sum / denominator;
    }
    return out;
  }
  function rma(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length <= period) return out;
    const seed = values.slice(1, period + 1);
    if (seed.some((value) => value === null)) return out;
    let previous = seed.reduce((sum, value) => sum + (value ?? 0), 0) / period;
    out[period] = previous;
    for (let i = period + 1; i < values.length; i += 1) {
      const value = values[i];
      if (value === null) continue;
      previous = (previous * (period - 1) + value) / period;
      out[i] = previous;
    }
    return out;
  }
  function cmf(bars, length = CMF_SPEC.length) {
    const out = new Array(bars.length).fill(null);
    if (length <= 0) return out;
    let flowSum = 0;
    let volumeSum = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i];
      const range = bar.h - bar.l;
      const multiplier = range === 0 ? 0 : (bar.c - bar.l - (bar.h - bar.c)) / range;
      flowSum += multiplier * bar.v;
      volumeSum += bar.v;
      if (i >= length) {
        const expired = bars[i - length];
        const expiredRange = expired.h - expired.l;
        const expiredMultiplier = expiredRange === 0 ? 0 : (expired.c - expired.l - (expired.h - expired.c)) / expiredRange;
        flowSum -= expiredMultiplier * expired.v;
        volumeSum -= expired.v;
      }
      if (i >= length - 1) {
        out[i] = volumeSum > 0 ? flowSum / volumeSum : null;
      }
    }
    return out;
  }
  function hull(values, length) {
    const half = Math.max(1, Math.floor(length / 2));
    const root = Math.max(1, Math.floor(Math.sqrt(length)));
    const short = wma(values, half);
    const long = wma(values, length);
    const mixed = values.map((_, i) => short[i] === null || long[i] === null ? null : 2 * short[i] - long[i]);
    return wma(mixed, root);
  }
  function cmfSeries(bars, length = CMF_SPEC.length, hmaLength = CMF_SPEC.hmaLength) {
    const flow = cmf(bars, length);
    return { cmf: flow, hma: hull(flow, hmaLength) };
  }
  function pivot(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value === null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other === null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }
  var EMPTY_STATE = {
    cmf: null,
    hma: null,
    flag: false,
    flagBarsAgo: null,
    preFlag: false,
    preFlagBarsAgo: null,
    rising: false,
    risingBarsAgo: null,
    risingLowStreak: 0,
    fallingHighs: false,
    fallingHighsBarsAgo: null,
    fallingHighStreak: 0,
    accumulation: false,
    accumulationBars: 0,
    bullishDiv: false,
    bullishDivBarsAgo: null,
    bullDivStreak: false,
    bullDivStreakBarsAgo: null,
    bullDivCount: 0
  };
  function cmfAlertState(bars, options = {}) {
    const spec = { ...CMF_SPEC, ...options };
    const n = bars.length;
    if (n < Math.max(spec.length + spec.hmaLength, spec.atrLength + 2)) {
      return { ...EMPTY_STATE };
    }
    const series = cmfSeries(bars, spec.length, spec.hmaLength);
    const hma = series.hma;
    const atr = rma(
      trueRange(
        bars.map((bar) => bar.h),
        bars.map((bar) => bar.l),
        bars.map((bar) => bar.c)
      ),
      spec.atrLength
    );
    let flagBelow = -1;
    let flagBreak = -1;
    let firstPivotHigh = null;
    let firstPivotHighBar = -1;
    let lastFlag = -1;
    let lastPreFlag = -1;
    let lastLowPivot = null;
    let risingLowStreak = 0;
    let lastRisingLowLevel = null;
    let lastRisingSignalBar = -1;
    let lastRisingSignal = -1;
    let lastHighPivot = null;
    let fallingHighStreak = 0;
    let lastFallingHigh = -1;
    let accumBars = 0;
    let lowPivotsAll = [];
    let lowPivotsBelow = [];
    let bullDivStreak = 0;
    let lastBullDiv = -1;
    let lastBullDivStreak = -1;
    const bullDivHistory = [];
    for (let i = 0; i < n; i += 1) {
      const value = hma[i];
      if (value === null) continue;
      const pivotHigh = pivot(hma, i, spec.leftBars, spec.rightBars, "high");
      const pivotLow = pivot(hma, i, spec.leftBars, spec.rightBars, "low");
      const center = i - spec.rightBars;
      if (value < -0.2) {
        flagBelow = i;
        flagBreak = -1;
        firstPivotHigh = null;
        firstPivotHighBar = -1;
      }
      if (flagBelow >= 0 && flagBreak < 0 && value > 0.15 && i > flagBelow && i - flagBelow <= spec.flagLookback) {
        flagBreak = i;
      }
      if (flagBreak >= 0 && firstPivotHigh === null && pivotHigh !== null && center > flagBreak) {
        firstPivotHigh = pivotHigh;
        firstPivotHighBar = center;
      }
      const flagRaw = flagBreak >= 0 && i - flagBreak <= spec.flagLookback && pivotLow !== null && firstPivotHigh !== null && center > firstPivotHighBar && pivotLow < firstPivotHigh;
      if (flagRaw) lastFlag = i;
      const preFlag = flagBreak >= 0 && i - flagBreak <= spec.flagLookback && firstPivotHigh !== null && value < firstPivotHigh && value > 0;
      if (preFlag) lastPreFlag = i;
      if (pivotLow !== null) {
        risingLowStreak = lastLowPivot !== null && pivotLow > lastLowPivot ? risingLowStreak + 1 : 1;
        lastLowPivot = pivotLow;
        if (risingLowStreak >= spec.minRisingPivots) {
          lastRisingLowLevel = pivotLow;
          lastRisingSignalBar = i;
          lastRisingSignal = i;
        }
      }
      const highAfterRising = pivotHigh !== null && lastRisingLowLevel !== null && lastRisingSignalBar >= 0 && i > lastRisingSignalBar && pivotHigh > lastRisingLowLevel;
      if (highAfterRising) lastRisingSignal = i;
      if (pivotHigh !== null) {
        fallingHighStreak = lastHighPivot !== null && pivotHigh < lastHighPivot ? fallingHighStreak + 1 : 1;
        lastHighPivot = pivotHigh;
        if (fallingHighStreak >= spec.minFallingHighPivots) lastFallingHigh = i;
      }
      accumBars = value > spec.accumLevel ? accumBars + 1 : 0;
      let bullishDiv = false;
      if (pivotLow !== null) {
        const current = { value: pivotLow, price: bars[center].l };
        const pool = pivotLow < 0 ? lowPivotsBelow : lowPivotsAll;
        const reference = pool.length >= spec.pivotLookback ? pool[pool.length - spec.pivotLookback] : null;
        if (reference !== null) {
          const atrValue = atr[i];
          bullishDiv = current.value > reference.value && atrValue !== null && reference.price - current.price >= atrValue * spec.divAtrMult;
        }
        lowPivotsAll = [...lowPivotsAll, current];
        if (pivotLow < 0) lowPivotsBelow = [...lowPivotsBelow, current];
        bullDivStreak = bullishDiv ? bullDivStreak + 1 : 0;
        if (bullDivStreak >= spec.minBullDivsInRow) lastBullDivStreak = i;
      }
      if (bullishDiv) lastBullDiv = i;
      bullDivHistory.push(bullishDiv);
      if (bullDivHistory.length > spec.bullDivCountLookback) bullDivHistory.shift();
    }
    const last = n - 1;
    const barsAgo = (index) => index < 0 ? null : last - index;
    const held = (index, windowBars) => index >= 0 && last - index <= windowBars;
    return {
      cmf: series.cmf[last],
      hma: hma[last],
      flag: held(lastFlag, spec.flagHoldBars),
      flagBarsAgo: barsAgo(lastFlag),
      preFlag: lastPreFlag === last,
      preFlagBarsAgo: barsAgo(lastPreFlag),
      rising: held(lastRisingSignal, spec.risingHoldBars),
      risingBarsAgo: barsAgo(lastRisingSignal),
      risingLowStreak,
      fallingHighs: lastFallingHigh === last,
      fallingHighsBarsAgo: barsAgo(lastFallingHigh),
      fallingHighStreak,
      accumulation: accumBars >= spec.accumBarsReq,
      accumulationBars: accumBars,
      bullishDiv: held(lastBullDiv, spec.divLookback),
      bullishDivBarsAgo: barsAgo(lastBullDiv),
      bullDivStreak: held(lastBullDivStreak, spec.bullDivStreakHoldBars),
      bullDivStreakBarsAgo: barsAgo(lastBullDivStreak),
      bullDivCount: bullDivHistory.filter(Boolean).length
    };
  }

  // src/shared/efvr.ts
  var EFVR_SPEC = {
    volLength: 20,
    atrLength: 14,
    bandLength: 20,
    accLookback: 15,
    accRequired: 10,
    accHold: 21,
    threshold: 1.4,
    holdBars: 3,
    maxLookback: 100,
    scoreSmaThreshold: 0.98,
    rangeLookback: 20,
    rangePct: 20,
    ppLookback: 10,
    ppStreakLookback: 10,
    pinLow: 30,
    pinHigh: 70,
    narrowPct: 1,
    cvLength: 10,
    cvRocLength: 12,
    cvLookback: 10,
    epsilon: 0.01
  };
  function rma2(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length <= period) return out;
    const seed = values.slice(1, period + 1);
    if (seed.some((value) => value === null)) return out;
    let previous = seed.reduce((sum, value) => sum + (value ?? 0), 0) / period;
    out[period] = previous;
    for (let i = period + 1; i < values.length; i += 1) {
      const value = values[i];
      if (value === null) continue;
      previous = (previous * (period - 1) + value) / period;
      out[i] = previous;
    }
    return out;
  }
  function rollingExtreme(values, period, kind) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
      let best = null;
      for (let j = i - period + 1; j <= i; j += 1) {
        const value = values[j];
        if (value === null) continue;
        best = best === null ? value : kind === "high" ? Math.max(best, value) : Math.min(best, value);
      }
      out[i] = best;
    }
    return out;
  }
  function efvrSeries(bars, options = {}) {
    const spec = { ...EFVR_SPEC, ...options };
    const volumes = bars.map((bar) => bar.v);
    const closes = bars.map((bar) => bar.c);
    const volSma = smaNullable(volumes, spec.volLength);
    const tr = trueRange(
      bars.map((bar) => bar.h),
      bars.map((bar) => bar.l),
      closes
    );
    const atr = rma2(tr, spec.atrLength);
    const score = bars.map((_, i) => {
      const base = volSma[i];
      const range = atr[i];
      const trValue = tr[i];
      if (base === null || range === null || trValue === null || base <= 0) return null;
      const volBase = bars[i].v / Math.max(base, 1);
      const rangeBase = trValue / Math.max(range, spec.epsilon);
      return volBase / Math.max(rangeBase, spec.epsilon);
    });
    const upper = rollingExtreme(score, spec.bandLength, "high");
    const lower = rollingExtreme(score, spec.bandLength, "low");
    const mid = smaNullable(score, spec.bandLength);
    const accumulation = new Array(bars.length).fill(false);
    const pocketPivot = new Array(bars.length).fill(false);
    const greenDot = new Array(bars.length).fill(false);
    const redDot = new Array(bars.length).fill(false);
    let accHold = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const value = score[i];
      const middle = mid[i];
      let aboveCount = 0;
      if (i >= spec.accLookback - 1) {
        for (let j = i - spec.accLookback + 1; j <= i; j += 1) {
          if (score[j] !== null && mid[j] !== null && score[j] > mid[j]) {
            aboveCount += 1;
          }
        }
      }
      accHold = aboveCount >= spec.accRequired ? spec.accHold : Math.max(accHold - 1, 0);
      accumulation[i] = accHold > 0;
      if (i >= 1) {
        let maxDown = 0;
        for (let j = Math.max(1, i - spec.ppLookback); j < i; j += 1) {
          if (bars[j].c < bars[j - 1].c) maxDown = Math.max(maxDown, bars[j].v);
        }
        pocketPivot[i] = bars[i].c > bars[i - 1].c && bars[i].v > maxDown;
      }
      if (value !== null) {
        greenDot[i] = false;
        redDot[i] = false;
      }
    }
    const rsiRoc = rsi(roc(closes, 1), 3);
    for (let i = 0; i < bars.length; i += 1) {
      const value = rsiRoc[i];
      greenDot[i] = value !== null && value > spec.pinHigh;
      redDot[i] = value !== null && value < spec.pinLow;
    }
    return { score, upper, lower, mid, accumulation, pocketPivot, greenDot, redDot };
  }
  function efvrAlertState(bars, options = {}) {
    const spec = { ...EFVR_SPEC, ...options };
    const empty = {
      score: null,
      upper: null,
      lower: null,
      mid: null,
      accumulation: false,
      accumulationBars: 0,
      pocketPivot: false,
      pocketStreak: 0,
      greenDot: false,
      redDot: false,
      narrowRange: false,
      priceRange: false,
      scoreCross: false,
      scoreCrossBarsAgo: null,
      hold: false,
      greatest: false,
      scoreSma: false,
      cvLow: false
    };
    if (!bars.length) return empty;
    const series = efvrSeries(bars, spec);
    const n = bars.length;
    const last = n - 1;
    let scoreCrossBarsAgo = null;
    for (let i = n - 1; i >= 1; i -= 1) {
      const previous = series.score[i - 1];
      const current = series.score[i];
      if (previous !== null && current !== null && previous <= spec.threshold && current > spec.threshold) {
        scoreCrossBarsAgo = last - i;
        break;
      }
    }
    let greatest = false;
    const score = series.score[last];
    if (score !== null) {
      greatest = true;
      for (let i = Math.max(0, last - spec.maxLookback + 1); i < last; i += 1) {
        const prior = series.score[i];
        if (prior !== null && prior >= score) {
          greatest = false;
          break;
        }
      }
    }
    let pocketStreak = 0;
    let run = 0;
    for (let i = Math.max(0, last - spec.ppStreakLookback + 1); i <= last; i += 1) {
      run = series.pocketPivot[i] ? run + 1 : 0;
      pocketStreak = Math.max(pocketStreak, run);
    }
    const lastClose = bars[last].c;
    const reference = n >= spec.rangeLookback ? bars[last - spec.rangeLookback + 1].c : null;
    let priceRange = false;
    if (reference !== null && reference > 0) {
      let high = -Infinity;
      let low = Infinity;
      for (let i = last - spec.rangeLookback + 1; i <= last; i += 1) {
        high = Math.max(high, bars[i].h);
        low = Math.min(low, bars[i].l);
      }
      priceRange = high <= reference * (1 + spec.rangePct / 100) && low >= reference * (1 - spec.rangePct / 100);
    }
    const narrowRange = bars[last].o !== 0 && 100 * Math.abs(lastClose - bars[last].o) / bars[last].o < spec.narrowPct;
    const range = bars.map((bar) => bar.h - bar.l);
    const cvBase = ema(range, spec.cvLength);
    const cv = roc(cvBase, spec.cvRocLength);
    let cvLow = false;
    if (cv[last] !== null && last >= spec.cvLookback - 1) {
      cvLow = true;
      for (let i = last - spec.cvLookback + 1; i <= last; i += 1) {
        if (cv[i] !== null && cv[i] < cv[last]) {
          cvLow = false;
          break;
        }
      }
    }
    let accumulationBars = 0;
    for (let i = last; i >= 0 && series.accumulation[i]; i -= 1) accumulationBars += 1;
    const mid = series.mid[last];
    return {
      score,
      upper: series.upper[last],
      lower: series.lower[last],
      mid,
      accumulation: series.accumulation[last] ?? false,
      accumulationBars,
      pocketPivot: series.pocketPivot[last] ?? false,
      pocketStreak,
      greenDot: series.greenDot[last] ?? false,
      redDot: series.redDot[last] ?? false,
      narrowRange,
      priceRange,
      scoreCross: scoreCrossBarsAgo !== null && scoreCrossBarsAgo === 0,
      scoreCrossBarsAgo,
      hold: scoreCrossBarsAgo !== null && scoreCrossBarsAgo <= spec.holdBars,
      greatest,
      scoreSma: mid !== null && mid > spec.scoreSmaThreshold,
      cvLow
    };
  }

  // src/shared/avwap.ts
  var AVWAP_SPEC = {
    anchor: "1y-high",
    adrMultiplier: 0.5,
    adrLength: 20
  };
  function rma3(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length <= period) return out;
    const seed = values.slice(1, period + 1);
    if (seed.some((value) => value === null)) return out;
    let previous = seed.reduce((sum, value) => sum + (value ?? 0), 0) / period;
    out[period] = previous;
    for (let i = period + 1; i < values.length; i += 1) {
      if (values[i] === null) continue;
      previous = (previous * (period - 1) + values[i]) / period;
      out[i] = previous;
    }
    return out;
  }
  function zvrAt(bars, index, lookback = 30) {
    if (index < lookback || index >= bars.length) return null;
    let sum = 0;
    for (let i = index - lookback; i < index; i += 1) sum += bars[i].v;
    const average2 = sum / lookback;
    return average2 > 0 ? bars[index].v / average2 * 100 : null;
  }
  var WINDOWS = {
    "1y-high": 252,
    "1y-low": 252,
    "6m-high": 126,
    "6m-low": 126,
    "3m-high": 63,
    "3m-low": 63
  };
  function gapUpAnchorIndex(bars) {
    let latest = -1;
    for (let i = 1; i < bars.length; i += 1) {
      const gap = bars[i].o / bars[i - 1].h - 1;
      const closeMove = bars[i].c / bars[i - 1].c - 1;
      const zvr2 = zvrAt(bars, i);
      if (gap >= 0.04 && closeMove >= 0.04 && bars[i].v >= 1e6 && zvr2 !== null && zvr2 >= 200) {
        latest = i;
      }
    }
    if (latest >= 0) {
      const gapLow = bars[latest].l;
      for (let i = latest + 1; i < bars.length; i += 1) {
        if (bars[i].c <= gapLow) return -1;
      }
    }
    return latest;
  }
  function anchorIndex(bars, anchor, manualDate) {
    if (!bars.length) return -1;
    if (anchor === "manual") {
      if (!manualDate) return -1;
      const index = bars.findIndex((bar) => bar.d >= manualDate);
      return index < 0 ? -1 : index;
    }
    if (anchor === "gap-up") return gapUpAnchorIndex(bars);
    if (anchor === "year") {
      const year = bars[bars.length - 1].d.slice(0, 4);
      const index = bars.findIndex((bar) => bar.d.startsWith(year));
      return index < 0 ? 0 : index;
    }
    const window = WINDOWS[anchor] ?? 252;
    const start = Math.max(0, bars.length - window);
    const useLow = anchor.endsWith("low");
    let best = start;
    for (let i = start + 1; i < bars.length; i += 1) {
      if (useLow ? bars[i].l < bars[best].l : bars[i].h > bars[best].h) best = i;
    }
    return best;
  }
  function avwapSeries(bars, options = {}) {
    const anchor = options.anchor ?? AVWAP_SPEC.anchor;
    const multiplier = options.adrMultiplier ?? AVWAP_SPEC.adrMultiplier;
    const center = new Array(bars.length).fill(null);
    const upper = new Array(bars.length).fill(null);
    const lower = new Array(bars.length).fill(null);
    const start = anchorIndex(bars, anchor, options.anchorDate);
    if (start < 0) return { center, upper, lower, anchorDate: null };
    const ranges = bars.map((bar) => bar.h - bar.l);
    const adr = smaNullable(ranges, AVWAP_SPEC.adrLength);
    let pv = 0;
    let volume = 0;
    for (let i = start; i < bars.length; i += 1) {
      const bar = bars[i];
      const price = (bar.h + bar.l + bar.c) / 3;
      pv += price * bar.v;
      volume += bar.v;
      if (volume <= 0) continue;
      const value = pv / volume;
      center[i] = value;
      const previous = i > 0 ? adr[i - 1] : null;
      if (previous === null) continue;
      const width = value * (previous / 100) * multiplier;
      upper[i] = value + width;
      lower[i] = value - width;
    }
    return { center, upper, lower, anchorDate: bars[start].d };
  }
  function avwapAlertState(bars, options = {}) {
    if (!bars.length) {
      return {
        center: null,
        upper: null,
        lower: null,
        anchorDate: null,
        insideBand: false,
        aboveBand: false,
        belowBand: false,
        gapAtrBreaches: 0,
        gapAtrAlert: false
      };
    }
    const series = avwapSeries(bars, options);
    const last = bars.length - 1;
    const value = series.center[last];
    const highBand = series.upper[last];
    const lowBand = series.lower[last];
    const valid = value !== null && highBand !== null && lowBand !== null;
    const gapIndex = gapUpAnchorIndex(bars);
    let gapAtrBreaches = 0;
    if (gapIndex >= 0) {
      const atr = rma3(
        trueRange(
          bars.map((bar) => bar.h),
          bars.map((bar) => bar.l),
          bars.map((bar) => bar.c)
        ),
        14
      );
      let pv = 0;
      let volume = 0;
      for (let i = gapIndex; i < bars.length; i += 1) {
        const bar = bars[i];
        pv += (bar.h + bar.l + bar.c) / 3 * bar.v;
        volume += bar.v;
        if (volume <= 0 || atr[i] === null) continue;
        if (bar.c < pv / volume - 2 * atr[i]) gapAtrBreaches += 1;
      }
    }
    return {
      center: value,
      upper: highBand,
      lower: lowBand,
      anchorDate: series.anchorDate,
      insideBand: valid && bars[last].h >= lowBand && bars[last].l <= highBand,
      aboveBand: valid && bars[last].c > highBand,
      belowBand: valid && bars[last].c < lowBand,
      gapAtrBreaches,
      gapAtrAlert: gapIndex >= 0 && gapAtrBreaches >= 2
    };
  }

  // src/shared/guppy.ts
  var GUPPY_ALERT_SPEC = {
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
    pullbackRequireAbove60: true
  };
  var num = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
  var pct = (top, bottom) => {
    if (top === null || bottom === null || bottom === 0) return null;
    return (top - bottom) / bottom * 100;
  };
  var EPSILON = 1e-9;
  var gt = (left, right) => left !== null && right !== null && left - right > EPSILON * Math.max(1, Math.abs(left), Math.abs(right));
  var lt = (left, right) => left !== null && right !== null && right - left > EPSILON * Math.max(1, Math.abs(left), Math.abs(right));
  var rangePct = (values) => {
    const clean = values.filter((value) => value !== null);
    if (clean.length !== values.length || !clean.length) return null;
    const min = Math.min(...clean);
    if (min === 0) return null;
    return (Math.max(...clean) - min) / min * 100;
  };
  var cross = (left, right, previousLeft, previousRight) => {
    if (left === null || right === null || previousLeft === null || previousRight === null) {
      return false;
    }
    return previousLeft <= previousRight && left > right || previousLeft >= previousRight && left < right;
  };
  var rollingHighest = (values, window) => values.map((_, index) => {
    const start = Math.max(0, index - window + 1);
    let best = null;
    for (let i = start; i <= index; i += 1) {
      const value = values[i];
      if (value === null) continue;
      best = best === null || value > best ? value : best;
    }
    return best;
  });
  function guppyAlertSeriesFromEmas(emas) {
    const length = emas.s3.length;
    const vcpUpCondition = new Array(length).fill(false);
    const vcpDownCondition = new Array(length).fill(false);
    const consolidationCondition = new Array(length).fill(false);
    const consolidation = new Array(length).fill(false);
    const flagCondition = new Array(length).fill(false);
    const bullMomentum = new Array(length).fill(false);
    const pullbackCondition = new Array(length).fill(false);
    const ema15Above30 = new Array(length).fill(null);
    const ema3Ema5Range = new Array(length).fill(null);
    const fastRange = new Array(length).fill(null);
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
      const ready = fast.every((value) => value !== null) && slow.every((value) => value !== null);
      const fastR = ready ? rangePct(fast) : null;
      const ema30Above60Pct = ready ? pct(l30, l60) : null;
      const consolidationRange = ready ? rangePct([s3, s5, s8]) : null;
      const ema3Ema5 = ready ? Math.abs(s3 - s5) / s5 * 100 : null;
      const ema15Above30Pct = ready ? pct(s15, l30) : null;
      fastRange[i] = fastR;
      ema15Above30[i] = ema15Above30Pct;
      ema3Ema5Range[i] = ema3Ema5;
      if (ready) {
        vcpUpCondition[i] = fastR !== null && fastR <= GUPPY_ALERT_SPEC.fastRangePct && ema30Above60Pct !== null && ema30Above60Pct >= GUPPY_ALERT_SPEC.ema30Above60Pct;
        const slowBearishStack = lt(l30, l35) && lt(l35, l40) && lt(l40, l45) && lt(l45, l50) && lt(l50, l60);
        vcpDownCondition[i] = slowBearishStack && fastR !== null && fastR <= GUPPY_ALERT_SPEC.fastRangePct;
        consolidationCondition[i] = consolidationRange !== null && consolidationRange <= GUPPY_ALERT_SPEC.consolidationRangePct && gt(l30, l60);
        const withinFlagRange = ema3Ema5 !== null && ema3Ema5 <= GUPPY_ALERT_SPEC.flagEma3Ema5Pct;
        const previousWithinFlagRange = i > 0 && ema3Ema5Range[i - 1] !== null && ema3Ema5Range[i - 1] <= GUPPY_ALERT_SPEC.flagEma3Ema5Pct;
        const fastLeaderBullish = gt(s5, s8) && gt(s5, s10) && gt(s5, s12) && gt(s5, s15);
        const slowBullishStack = gt(l30, l35) && gt(l35, l40) && gt(l40, l45) && gt(l45, l50) && gt(l50, l60);
        flagCondition[i] = withinFlagRange && previousWithinFlagRange && fastLeaderBullish && slowBullishStack && ema15Above30Pct !== null && ema15Above30Pct >= GUPPY_ALERT_SPEC.flagEma15Above30Pct;
        const fastTop = Math.max(...fast);
        const fastBottom = Math.min(...fast);
        const slowTop = Math.max(...slow);
        const slowBottom = Math.min(...slow);
        const fastFullyAbove = gt(fastBottom, slowTop);
        const fastFullyBelow = lt(fastTop, slowBottom);
        if (fastFullyAbove) bandDirection = 1;
        else if (fastFullyBelow) bandDirection = -1;
        else if (gt(s3, s15)) bandDirection = 1;
        else if (lt(s3, s15)) bandDirection = -1;
        const bullishCrossover = fastFullyAbove && !previousFastAbove;
        const bullishOverlap = !fastFullyAbove && !fastFullyBelow && gt(s3, s15);
        const bullishActivation = bullishCrossover || bullishOverlap;
        const pairs = [
          [0, 1],
          [0, 2],
          [0, 3],
          [0, 4],
          [0, 5],
          [1, 2],
          [1, 3],
          [1, 4],
          [1, 5],
          [2, 3],
          [2, 4],
          [2, 5],
          [3, 4],
          [3, 5],
          [4, 5]
        ];
        const previousFast = [
          num(emas.s3[i - 1]),
          num(emas.s5[i - 1]),
          num(emas.s8[i - 1]),
          num(emas.s10[i - 1]),
          num(emas.s12[i - 1]),
          num(emas.s15[i - 1])
        ];
        const anyFastCrossover = pairs.some(([leftIndex, rightIndex]) => cross(
          fast[leftIndex],
          fast[rightIndex],
          previousFast[leftIndex],
          previousFast[rightIndex]
        ));
        if (anyFastCrossover) bullMomentumArmed = false;
        else if (bullishActivation) bullMomentumArmed = true;
        const ema3Above15Pct = pct(s3, s15);
        const core = bullMomentumArmed && bandDirection === 1 && gt(s3, s15) && ema3Above15Pct !== null && ema3Above15Pct >= GUPPY_ALERT_SPEC.bullMomentumEma3Above15Pct;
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
      const priorBarsBelow = i >= 1 && num(emas.s15[i - GUPPY_ALERT_SPEC.pullbackPriorBars]) !== null && belowSum[i - 1] === GUPPY_ALERT_SPEC.pullbackPriorBars;
      const fastR = fastRange[i];
      pullbackCondition[i] = expansion !== null && expansion >= GUPPY_ALERT_SPEC.pullbackExpansionMinPct && slowTrend !== null && slowTrend >= GUPPY_ALERT_SPEC.pullbackSlowTrendMinPct && priorBarsBelow && fastR !== null && fastR <= GUPPY_ALERT_SPEC.pullbackFastRangeMaxPct && (!GUPPY_ALERT_SPEC.pullbackRequireAbove60 || gt(s3, l60));
    }
    const trigger = (values) => values.map(
      (value, index) => value && (index === 0 || !values[index - 1])
    );
    const vcpUp = trigger(vcpUpCondition);
    const vcpDown = trigger(vcpDownCondition);
    const flag = trigger(flagCondition);
    const bullMomentumTrigger = trigger(bullMomentum);
    const pullback = trigger(pullbackCondition);
    const allUp = vcpUp.map((value, index) => value || flag[index] || consolidation[index] || pullback[index]);
    return { vcpUp, vcpDown, consolidation, flag, bullMomentum: bullMomentumTrigger, pullback, allUp };
  }
  function guppyAlertSeries(closes) {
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
      l60: ema(closes, 60)
    });
  }
  function lastTriggerBarsAgo(values, window) {
    const last = values.length - 1;
    const from = Math.max(0, values.length - window);
    for (let i = last; i >= from; i -= 1) {
      if (values[i]) return last - i;
    }
    return null;
  }
  function guppyUpTrendSeries(closes) {
    const length = closes.length;
    const active = new Array(length).fill(false);
    const trendPct = new Array(length).fill(null);
    const fanPct = new Array(length).fill(null);
    if (length < 60) return { active, trendPct, fanPct };
    const e3 = ema(closes, 3);
    const e30 = ema(closes, 30);
    const e35 = ema(closes, 35);
    const e40 = ema(closes, 40);
    const e45 = ema(closes, 45);
    const e50 = ema(closes, 50);
    const e60 = ema(closes, 60);
    const value = (values, index) => {
      const raw = values[index];
      return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    };
    for (let i = 0; i < length; i += 1) {
      const s3 = value(e3, i);
      const l30 = value(e30, i);
      const l35 = value(e35, i);
      const l40 = value(e40, i);
      const l45 = value(e45, i);
      const l50 = value(e50, i);
      const l60 = value(e60, i);
      if (s3 === null || l30 === null || l35 === null || l40 === null || l45 === null || l50 === null || l60 === null || l60 === 0) {
        continue;
      }
      active[i] = l30 > l35 && l35 > l40 && l40 > l45 && l45 > l50 && l50 > l60 && s3 > l60;
      trendPct[i] = (s3 / l60 - 1) * 100;
      fanPct[i] = (l30 / l60 - 1) * 100;
    }
    return { active, trendPct, fanPct };
  }
  function guppyAlertState(closes, crossWindow = 5) {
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
      allUp: last >= 0 && series.allUp[last]
    };
  }

  // src/shared/ttm-squeeze.ts
  var TTM_SPEC = {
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
    redStopTolerance: 0.01
  };
  function linreg(values, length) {
    const out = values.map(() => null);
    const sx = length * (length - 1) / 2;
    const sxx = length * (length - 1) * (2 * length - 1) / 6;
    for (let i = length - 1; i < values.length; i += 1) {
      let sy = 0;
      let sxy = 0;
      let valid = true;
      for (let j = 0; j < length; j += 1) {
        const value = values[i - length + 1 + j];
        if (value === null) {
          valid = false;
          break;
        }
        sy += value;
        sxy += j * value;
      }
      if (!valid) continue;
      const slope = length === 1 ? 0 : (length * sxy - sx * sy) / (length * sxx - sx * sx);
      out[i] = sy / length + slope * (length - 1) / 2;
    }
    return out;
  }
  function extrema(values, from, to) {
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
  function ttmSqueeze(closes, highs, lows, options = {}) {
    const spec = { ...TTM_SPEC, ...options };
    for (const key of ["length", "atrLength", "momentumLookback", "strengthLookback"]) {
      if (!Number.isInteger(spec[key]) || spec[key] < 1) throw new Error(`Invalid TTM ${key}`);
    }
    if (highs.length !== closes.length || lows.length !== closes.length) {
      throw new Error("TTM OHLC lengths must match");
    }
    const basis = sma(closes, spec.length);
    const tr = trueRange(highs, lows, closes);
    const kcRange = smaNullable(tr, spec.length);
    const atrTr = [...tr];
    if (closes.length) atrTr[0] = highs[0] - lows[0];
    const atr = rmaNullable(atrTr, spec.atrLength);
    const source = closes.map((close, i) => {
      if (basis[i] === null) return null;
      const [high] = extrema(highs, i - spec.length + 1, i);
      const [, low] = extrema(lows, i - spec.length + 1, i);
      return close - ((high + low) / 2 + basis[i]) / 2;
    });
    const raw = linreg(source, spec.length);
    const normalized = raw.map((value, i) => value !== null && atr[i] !== null && atr[i] > 0 ? value / atr[i] : null);
    const momentum = spec.normalizeMomentum ? normalized : raw;
    const absMomentum = momentum.map((value) => value === null ? null : Math.abs(value));
    const out = [];
    let positivePeak = null;
    let positiveBar = 0;
    let previousPositive = null;
    let previousPositiveBar = 0;
    let negativeTrough = null;
    let negativeBar = 0;
    let previousNegative = null;
    let previousNegativeBar = 0;
    let bearReported = false;
    let bullReported = false;
    let bias = 0;
    let aClassPeak = null;
    let aClassLatched = false;
    let startedAt = null;
    let firedAt = null;
    for (let i = 0; i < closes.length; i += 1) {
      const mom = momentum[i];
      const prev = i ? momentum[i - 1] : null;
      const previous = out[i - 1];
      let squeeze = null;
      if (basis[i] !== null && kcRange[i] !== null) {
        let variance = 0;
        for (let j = i - spec.length + 1; j <= i; j += 1) variance += (closes[j] - basis[i]) ** 2;
        const dev = spec.bbMultiplier * Math.sqrt(variance / spec.length);
        const range = kcRange[i];
        squeeze = dev <= range * spec.kcHigh ? 3 : dev <= range * spec.kcMid ? 2 : dev <= range * spec.kcLow ? 1 : 0;
      }
      const started = squeeze !== null && squeeze > 0 && previous?.squeeze === 0;
      const fired = squeeze === 0 && previous?.squeeze != null && previous.squeeze > 0;
      if (started) startedAt = i;
      if (fired) firedAt = i;
      const sqzActive = squeeze !== null && squeeze > 0;
      const active = squeeze !== null && (squeeze > 0 || firedAt !== null && i - firedAt < 2);
      let bearishDivergence = false;
      let bullishDivergence = false;
      if (mom !== null && mom > 0) {
        if (positivePeak === null || mom > positivePeak) {
          positivePeak = mom;
          positiveBar = i;
        }
        const spacing = positiveBar - previousPositiveBar;
        bearishDivergence = prev !== null && mom < prev && !bearReported && previousPositive !== null && previousPositive !== 0 && spacing >= spec.minPivotSeparation && spacing <= spec.maxPivotSeparation && (previousPositive - positivePeak) / Math.abs(previousPositive) * 100 >= spec.minDivergencePct;
        if (bearishDivergence) bearReported = true;
      } else if (prev !== null && prev > 0) {
        previousPositive = positivePeak;
        previousPositiveBar = positiveBar;
        positivePeak = null;
        bearReported = false;
      }
      if (mom !== null && mom < 0) {
        if (negativeTrough === null || mom < negativeTrough) {
          negativeTrough = mom;
          negativeBar = i;
        }
        const spacing = negativeBar - previousNegativeBar;
        bullishDivergence = prev !== null && mom > prev && !bullReported && previousNegative !== null && previousNegative !== 0 && spacing >= spec.minPivotSeparation && spacing <= spec.maxPivotSeparation && (negativeTrough - previousNegative) / Math.abs(previousNegative) * 100 >= spec.minDivergencePct;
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
        bias = positive > 0 && positive >= Math.abs(negative) && atrPeak >= 0.7 ? 1 : negative < 0 && Math.abs(negative) > positive ? -1 : 0;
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
      const strength = mom === null ? null : !Number.isFinite(absMax) || absMax === 0 ? 0 : Math.sign(mom) * Math.min(Math.abs(mom) / absMax * 100, 100);
      const red = mom !== null && mom < 0 && mom < (prev ?? 0);
      const prevRed = prev !== null && prev < 0 && prev < (i > 1 ? momentum[i - 2] ?? 0 : 0);
      out.push({
        squeeze,
        momentum: mom,
        rawMomentum: raw[i],
        atrMomentum: atrMom,
        strength,
        started,
        fired,
        active,
        sqzActive,
        startedBarsAgo: startedAt === null ? null : i - startedAt,
        firedBarsAgo: firedAt === null ? null : i - firedAt,
        bearishDivergence,
        bullishDivergence,
        bullishMomentumThenSqueeze,
        bearishMomentumThenSqueeze,
        bullishMomentumSqueezeFired: fired && previousBias === 1,
        bearishMomentumSqueezeFired: fired && previousBias === -1,
        aClassStart,
        aClass: compressing && aClassLatched,
        redToYellow: mom !== null && mom < 0 && mom >= (prev ?? 0) && prevRed,
        redStoppedExpanding: red && prevRed && Math.abs(mom - prev) <= spec.redStopTolerance,
        pattern: bearishDivergence ? 1 : bullishDivergence ? 3 : bearishMomentumThenSqueeze ? 2 : bullishMomentumThenSqueeze ? 4 : 0
      });
    }
    return out;
  }

  // src/shared/atr-pullback.ts
  var ATR_PULLBACK_SPEC = {
    atrLength: 5,
    lookback: 50,
    crawlThreshold: 0.5,
    almostCrawlThreshold: 0.7,
    crawlBars: 5,
    bandPct: 15,
    pullbackMinBars: 3,
    requireAboveBand: true
  };
  function atrPullbackSeries(bars) {
    const spec = ATR_PULLBACK_SPEC;
    const closes = bars.map((bar) => bar.c);
    const highs = bars.map((bar) => bar.h);
    const lows = bars.map((bar) => bar.l);
    const tr = trueRange(highs, lows, closes);
    const atr = rmaNullable(tr, spec.atrLength);
    const average2 = smaNullable(atr, spec.lookback);
    const upper = new Array(bars.length).fill(null);
    const lower = new Array(bars.length).fill(null);
    const crawlThreshold = new Array(bars.length).fill(null);
    const almostCrawlThreshold = new Array(bars.length).fill(null);
    const crawl = new Array(bars.length).fill(false);
    const almostCrawl = new Array(bars.length).fill(false);
    const pullback = new Array(bars.length).fill(false);
    const any = new Array(bars.length).fill(false);
    let crawlCounter = 0;
    let bandCounter = 0;
    let wasAboveBand = false;
    const bandMultiplier = spec.bandPct / 100;
    for (let i = 0; i < bars.length; i += 1) {
      const value = atr[i];
      const mean = average2[i];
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
      const cooling = !spec.requireAboveBand || wasAboveBand && inside;
      bandCounter = inside ? bandCounter + 1 : 0;
      pullback[i] = inside && bandCounter >= spec.pullbackMinBars && cooling;
      any[i] = crawl[i] || almostCrawl[i] || pullback[i];
    }
    return {
      atr,
      average: average2,
      upper,
      lower,
      crawlThreshold,
      almostCrawlThreshold,
      crawl,
      almostCrawl,
      pullback,
      any
    };
  }

  // src/shared/kst.ts
  var KST_SPEC = {
    rocLengths: [10, 15, 20, 30],
    smaLengths: [10, 10, 10, 15],
    signalLength: 9,
    pivotLeft: 3,
    pivotRight: 2
  };
  function pivot2(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value === null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other === null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }
  function kstSeries(bars) {
    const closes = bars.map((bar) => bar.c);
    const parts = KST_SPEC.rocLengths.map((rocLength, index) => smaNullable(roc(closes, rocLength), KST_SPEC.smaLengths[index]));
    const kst = new Array(bars.length).fill(null);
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
    const hist = kst.map((value, i) => value === null || signal[i] === null ? null : value - signal[i]);
    const pivotHigh = new Array(bars.length).fill(null);
    const pivotLow = new Array(bars.length).fill(null);
    for (let i = 0; i < bars.length; i += 1) {
      pivotHigh[i] = pivot2(hist, i, KST_SPEC.pivotLeft, KST_SPEC.pivotRight, "high");
      pivotLow[i] = pivot2(hist, i, KST_SPEC.pivotLeft, KST_SPEC.pivotRight, "low");
    }
    const crossAboveSignal = new Array(bars.length).fill(false);
    const crossBelowSignal = new Array(bars.length).fill(false);
    const crossAboveZero = new Array(bars.length).fill(false);
    const crossBelowZero = new Array(bars.length).fill(false);
    for (let i = 1; i < bars.length; i += 1) {
      const previousKst = kst[i - 1];
      const currentKst = kst[i];
      const previousSignal = signal[i - 1];
      const currentSignal = signal[i];
      if (previousKst !== null && currentKst !== null && previousSignal !== null && currentSignal !== null) {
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
      kst,
      signal,
      hist,
      pivotHigh,
      pivotLow,
      crossAboveSignal,
      crossBelowSignal,
      crossAboveZero,
      crossBelowZero,
      positiveAccelerating,
      positiveDecelerating,
      negativeAccelerating,
      negativeDecelerating
    };
  }

  // src/shared/linda-macd.ts
  function asOptions(value) {
    return value;
  }
  var LINDA_MACD_SPEC = asOptions({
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
    firstCrossScanBars: 5
  });
  function pivot3(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value === null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other === null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }
  function crossAbove(values, level, index) {
    if (index < 1) return false;
    const previous = values[index - 1];
    const current = values[index];
    return previous !== null && current !== null && previous <= level && current > level;
  }
  function crossBelow(values, level, index) {
    if (index < 1) return false;
    const previous = values[index - 1];
    const current = values[index];
    return previous !== null && current !== null && previous >= level && current < level;
  }
  function lindaMacdSeries(bars, options = {}) {
    const spec = { ...LINDA_MACD_SPEC, ...options };
    const n = bars.length;
    const closes = bars.map((bar) => bar.c);
    const highs = bars.map((bar) => bar.h);
    const lows = bars.map((bar) => bar.l);
    const smaFast = smaNullable(closes, spec.fastLength);
    const smaSlow = smaNullable(closes, spec.slowLength);
    const macd2 = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
      const fast = smaFast[i];
      const slow = smaSlow[i];
      if (fast !== null && slow !== null) macd2[i] = fast - slow;
    }
    const signal = smaNullable(macd2, spec.signalLength);
    const hist = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
      const value = macd2[i];
      const smoothed = signal[i];
      if (value !== null && smoothed !== null) hist[i] = value - smoothed;
    }
    const histogramFlippedBullish = new Array(n).fill(false);
    const histogramFlippedBearish = new Array(n).fill(false);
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
    const bullishCross = new Array(n).fill(false);
    const bearishCross = new Array(n).fill(false);
    for (let i = 1; i < n; i += 1) {
      const previousMacd = macd2[i - 1];
      const previousSignal = signal[i - 1];
      const currentMacd = macd2[i];
      const currentSignal = signal[i];
      if (previousMacd === null || previousSignal === null || currentMacd === null || currentSignal === null) continue;
      bullishCross[i] = previousMacd <= previousSignal && currentMacd > currentSignal;
      bearishCross[i] = previousMacd >= previousSignal && currentMacd < currentSignal;
    }
    const bullishCrossHeld = new Array(n).fill(false);
    const bearishCrossHeld = new Array(n).fill(false);
    for (let i = 0; i < n; i += 1) {
      bullishCrossHeld[i] = bullishCross[i] || i > 0 && bullishCross[i - 1];
      bearishCrossHeld[i] = bearishCross[i] || i > 0 && bearishCross[i - 1];
    }
    const dayRange = bars.map((bar) => bar.c > 0 ? (bar.h - bar.l) / bar.c * 100 : 0);
    const adrPct = smaNullable(dayRange, spec.adrLength);
    const signalHighPivot = new Array(n).fill(null);
    const signalLowPivot = new Array(n).fill(null);
    const macdHighPivot = new Array(n).fill(null);
    const macdLowPivot = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
      signalHighPivot[i] = pivot3(
        signal,
        i,
        spec.signalPivotStrength,
        spec.signalPivotStrength,
        "high"
      );
      signalLowPivot[i] = pivot3(
        signal,
        i,
        spec.signalPivotStrength,
        spec.signalPivotStrength,
        "low"
      );
      macdHighPivot[i] = pivot3(
        macd2,
        i,
        spec.macdPivotStrength,
        spec.macdPivotStrength,
        "high"
      );
      macdLowPivot[i] = pivot3(
        macd2,
        i,
        spec.macdPivotStrength,
        spec.macdPivotStrength,
        "low"
      );
    }
    const validSignalHigh = new Array(n).fill(false);
    const validSignalLow = new Array(n).fill(false);
    const validMacdHigh = new Array(n).fill(false);
    const validMacdLow = new Array(n).fill(false);
    for (let i = 0; i < n; i += 1) {
      const adr = adrPct[i];
      const adrPass = !spec.useAdrFilter || adr !== null && adr >= spec.adrMinPct;
      const signalAtPivot = i >= spec.signalPivotStrength ? signal[i - spec.signalPivotStrength] : null;
      const macdAtPivot = i >= spec.macdPivotStrength ? macd2[i - spec.macdPivotStrength] : null;
      validSignalHigh[i] = adrPass && signalHighPivot[i] !== null && signalAtPivot !== null && signalAtPivot > spec.rangeHigh;
      validSignalLow[i] = adrPass && signalLowPivot[i] !== null && signalAtPivot !== null && signalAtPivot < spec.rangeLow;
      validMacdHigh[i] = adrPass && macdHighPivot[i] !== null && macdAtPivot !== null && macdAtPivot > spec.rangeHigh;
      validMacdLow[i] = adrPass && macdLowPivot[i] !== null;
    }
    const seqHigherLows = new Array(n).fill(false);
    const lowValues = [];
    let seqActive = false;
    for (let i = 0; i < n; i += 1) {
      if (validMacdLow[i]) {
        lowValues.push(macdLowPivot[i]);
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
    const bearDivergence = new Array(n).fill(false);
    const bullDivergence = new Array(n).fill(false);
    let previousHigh = null;
    let previousHighPrice = null;
    let previousLow = null;
    let previousLowPrice = null;
    let bearHold = 0;
    let bullHold = 0;
    for (let i = 0; i < n; i += 1) {
      let bearRaw = false;
      let bullRaw = false;
      const strength = spec.macdPivotStrength;
      if (validMacdHigh[i]) {
        const latest = macdHighPivot[i];
        const priceHigh = i >= strength + 1 ? Math.max(highs[i - strength], highs[i - strength - 1]) : null;
        if (previousHigh !== null && previousHighPrice !== null && priceHigh !== null) {
          const ratio = Math.abs(previousHigh) / Math.max(Math.abs(latest), 1e-10);
          bearRaw = ratio > spec.divergenceRatioThreshold && priceHigh > previousHighPrice;
        }
        previousHigh = latest;
        previousHighPrice = priceHigh;
      }
      if (validMacdLow[i]) {
        const latest = macdLowPivot[i];
        const priceLow = i >= strength + 1 ? Math.min(lows[i - strength], lows[i - strength - 1]) : null;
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
    const setupAtr = rmaNullable(
      trueRange(highs, lows, closes),
      spec.setupAtrLength
    );
    const longSma = smaNullable(closes, spec.setupLongSma);
    const shortSma = smaNullable(closes, spec.setupShortSma);
    const midSma = smaNullable(closes, spec.setupMidSma);
    const setupActive = new Array(n).fill(false);
    let setupArmed = false;
    let setupFired = false;
    let setupLive = false;
    for (let i = 0; i < n; i += 1) {
      const long = longSma[i];
      const atr = setupAtr[i];
      const floor = long !== null && atr !== null ? long - 2 * atr : null;
      const pricePass = floor !== null && closes[i] >= floor;
      const priceExit = floor !== null && closes[i] <= floor;
      const stack = long !== null && shortSma[i] !== null && midSma[i] !== null && shortSma[i] > long && midSma[i] > long;
      const currentSignal = signal[i];
      const currentMacd = macd2[i];
      const condition = currentSignal !== null && currentMacd !== null && currentSignal > spec.setupSignalLevel && currentMacd <= 0 && pricePass && stack;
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
    const antiAtr = rmaNullable(trueRange(highs, lows, closes), spec.antiAtrLength);
    const antiActive = new Array(n).fill(false);
    let antiArmedBar = null;
    let antiLive = false;
    let lastAntiEvent = null;
    const gapAt = (index) => {
      const value = macd2[index];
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
      const insideBand = ready && band !== null && gap !== null && Math.abs(gap) <= band;
      const pullingBack = gap !== null && previousGap !== null && macd2[i] !== null && macd2[i - 1] !== null && macd2[i] < macd2[i - 1] && gap < previousGap;
      const holdActive = lastAntiEvent !== null && i - lastAntiEvent < spec.antiHoldBars;
      if (!ready) {
        antiArmedBar = null;
        antiLive = false;
      } else {
        if (antiLive && !insideBand) antiLive = false;
        if (antiArmedBar !== null && atr !== null && band !== null && (i - antiArmedBar > spec.antiMaxWait || gap !== null && gap < -band)) {
          antiArmedBar = null;
        }
        if (!antiLive && !holdActive && antiArmedBar !== null && i > antiArmedBar && insideBand && pullingBack) {
          antiLive = true;
          antiArmedBar = null;
          lastAntiEvent = i;
        }
        if (!antiLive && atr !== null && gap !== null && gap > atr * Math.max(spec.antiSeparation, spec.antiProximity)) {
          antiArmedBar = i;
        }
      }
      antiActive[i] = lastAntiEvent !== null && i - lastAntiEvent < spec.antiHoldBars;
    }
    const firstCrossAtr = rmaNullable(
      trueRange(highs, lows, closes),
      spec.firstCrossAtrLength
    );
    const firstCrossRecent = new Array(n).fill(false);
    let crossArmed = false;
    let crossBar = null;
    let zeroBoundary = null;
    let lastEvent = null;
    for (let i = 0; i < n; i += 1) {
      const atr = i > 0 ? firstCrossAtr[i - 1] : null;
      const crossUp = crossAbove(signal, 0, i);
      const currentSignal = signal[i];
      const previousSignal = i > 0 ? signal[i - 1] : null;
      const currentMacd = macd2[i];
      const strong = crossUp && atr !== null && atr > 0 && currentSignal !== null && previousSignal !== null && currentSignal - previousSignal >= atr * spec.firstCrossMinSignalRise && currentMacd !== null && currentMacd >= atr * spec.firstCrossMinMacdImpulse && currentMacd > atr * spec.firstCrossNearZero;
      let event = false;
      if (crossUp) {
        crossArmed = strong;
        crossBar = strong ? i : null;
        zeroBoundary = strong && atr !== null ? atr * spec.firstCrossNearZero : null;
      } else if (crossArmed) {
        if (currentSignal === null || currentSignal <= 0 || crossBar !== null && i - crossBar > spec.firstCrossMaxWait) {
          crossArmed = false;
        } else if (zeroBoundary !== null && macd2[i - 1] !== null && currentMacd !== null && macd2[i - 1] > zeroBoundary && currentMacd <= zeroBoundary && currentMacd < macd2[i - 1]) {
          event = true;
          crossArmed = false;
        }
      }
      if (event) lastEvent = i;
      firstCrossRecent[i] = lastEvent !== null && i - lastEvent < spec.firstCrossScanBars;
    }
    return {
      smaFast,
      smaSlow,
      macd: macd2,
      signal,
      hist,
      adrPct,
      histogramFlippedBullish,
      histogramFlippedBearish,
      signalHighPivot,
      signalLowPivot,
      macdHighPivot,
      macdLowPivot,
      validSignalHigh,
      validSignalLow,
      validMacdHigh,
      validMacdLow,
      seqHigherLows,
      bearDivergence,
      bullDivergence,
      setupActive,
      antiActive,
      firstCrossRecent,
      bullishCross,
      bearishCross,
      bullishCrossHeld,
      bearishCrossHeld
    };
  }

  // src/shared/cammotrader.ts
  var CAMMOTRADER_SPEC = {
    lookback: 14,
    atrLength: 14,
    atrMultiplier: 2.5,
    fastAtrPeriod: 5,
    fastAtrMultiplier: 0.5,
    slowAtrPeriod: 10,
    slowAtrMultiplier: 3,
    emaLength: 9,
    smaLength: 20
  };
  function rollingExtreme2(values, period, kind) {
    const out = values.map(() => null);
    const size = Math.max(1, Math.trunc(period));
    for (let index = size - 1; index < values.length; index += 1) {
      let value = kind === "high" ? -Infinity : Infinity;
      for (let pointer = index - size + 1; pointer <= index; pointer += 1) {
        const item = values[pointer];
        if (!Number.isFinite(item)) {
          value = NaN;
          break;
        }
        value = kind === "high" ? Math.max(value, item) : Math.min(value, item);
      }
      if (Number.isFinite(value)) out[index] = value;
    }
    return out;
  }
  function trailSeries(source, atr, multiplier) {
    const out = source.map(() => null);
    for (let index = 0; index < source.length; index += 1) {
      const close = source[index];
      const range = atr[index];
      if (close == null || range == null) continue;
      const previous = index > 0 ? out[index - 1] ?? 0 : 0;
      const previousClose = index > 0 ? source[index - 1] : null;
      const stop = multiplier * range;
      const next = close > previous ? close - stop : close + stop;
      const continuation = close < previous && previousClose != null && previousClose < previous ? Math.min(previous, close + stop) : next;
      out[index] = close > previous && previousClose != null && previousClose > previous ? Math.max(previous, close - stop) : continuation;
    }
    return out;
  }
  function crossings(left, right, direction) {
    const out = left.map(() => false);
    for (let index = 1; index < left.length; index += 1) {
      const a0 = left[index - 1];
      const b0 = right[index - 1];
      const a1 = left[index];
      const b1 = right[index];
      if (a0 == null || b0 == null || a1 == null || b1 == null) continue;
      out[index] = direction === "over" ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
    }
    return out;
  }
  function stickySeries(buy, sell) {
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
  function barsSince(events) {
    let since = null;
    return events.map((event) => {
      if (event) since = 0;
      else if (since != null) since += 1;
      return since;
    });
  }
  function eventSessionsAgo(bars, events) {
    const out = new Array(events.length).fill(null);
    let count = 0;
    let sessionKey = "";
    for (let index = 0; index < events.length; index += 1) {
      const key = String(bars[index]?.d || "").slice(0, 10) || sessionKey;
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
  function cammotraderSeries(bars, options = {}) {
    const spec = { ...CAMMOTRADER_SPEC, ...options };
    const n = bars.length;
    const closes = bars.map((bar) => bar.c);
    const highs = bars.map((bar) => bar.h);
    const lows = bars.map((bar) => bar.l);
    const atr = rmaNullable(
      trueRange(highs, lows, closes),
      Math.max(1, Math.trunc(spec.atrLength))
    );
    const low = rollingExtreme2(
      lows,
      Math.max(1, Math.trunc(spec.lookback)),
      "low"
    );
    const high = rollingExtreme2(
      highs,
      Math.max(1, Math.trunc(spec.lookback)),
      "high"
    );
    const greenLevel = low.map((value, index) => value == null || atr[index] == null ? null : value + spec.atrMultiplier * atr[index]);
    const redLevel = high.map((value, index) => value == null || atr[index] == null ? null : value - spec.atrMultiplier * atr[index]);
    const color = closes.map((close, index) => {
      if (greenLevel[index] != null && close > greenLevel[index]) return "green";
      if (redLevel[index] != null && close < redLevel[index]) return "red";
      return "yellow";
    });
    const fastAtr = rmaNullable(
      trueRange(highs, lows, closes),
      Math.max(1, Math.trunc(spec.fastAtrPeriod))
    );
    const slowAtr = rmaNullable(
      trueRange(highs, lows, closes),
      Math.max(1, Math.trunc(spec.slowAtrPeriod))
    );
    const fastTrail = trailSeries(closes, fastAtr, spec.fastAtrMultiplier);
    const slowTrail = trailSeries(closes, slowAtr, spec.slowAtrMultiplier);
    const buy = crossings(fastTrail, slowTrail, "over");
    const sell = crossings(fastTrail, slowTrail, "under");
    const sticky = stickySeries(buy, sell);
    const stickyBuyBarsAgo = new Array(n).fill(null);
    const stickySellBarsAgo = new Array(n).fill(null);
    let buyAge = null;
    let sellAge = null;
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
    const sessionKeys = bars.map((bar) => String(bar.d || "").slice(0, 10));
    const stickyBuySessionsAgo = new Array(n).fill(null);
    const stickySellSessionsAgo = new Array(n).fill(null);
    let buySessionKey = "";
    let buySessionCount = 0;
    let sellSessionKey = "";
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
        buySessionKey = "";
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
        sellSessionKey = "";
      }
    }
    return {
      greenLevel,
      redLevel,
      color,
      green: color.map((value) => value === "green"),
      red: color.map((value) => value === "red"),
      yellow: color.map((value) => value === "yellow"),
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
      sma: sma(closes, Math.max(1, Math.trunc(spec.smaLength)))
    };
  }

  // src/shared/ravi.ts
  var RAVI_SPEC = {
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
    tpMult: 3
  };
  var RAVI_GRADIENT = [
    "#2007da",
    "#2d0aff",
    "#0038ff",
    "#0050ff",
    "#0062ff",
    "#0071ff",
    "#007eff",
    "#0089ff",
    "#0093ff",
    "#009dff",
    "#00a5ff",
    "#00adff",
    "#00b5ff",
    "#00bcff",
    "#00c2ff",
    "#00c9ff",
    "#00cfee",
    "#00d6d9",
    "#00dcc4",
    "#00e2ae",
    "#00e898",
    "#00ed82",
    "#00f26b",
    "#00f753",
    "#00fb38",
    "#0ffe09",
    "#1bf20a",
    "#33f203",
    "#43f300",
    "#50f300",
    "#5bf400",
    "#64f400",
    "#6df500",
    "#76f500",
    "#7df500",
    "#85f600",
    "#8cf600",
    "#93f700",
    "#99f700",
    "#9ff700",
    "#a5f800",
    "#abf800",
    "#b1f800",
    "#b7f800",
    "#bcf900",
    "#c2f900",
    "#c7f900",
    "#ccf900",
    "#d1fa00",
    "#d6fa02",
    "#dbfa09",
    "#f6ff0d",
    "#f9f700",
    "#fbf000",
    "#fde800",
    "#ffe000",
    "#ffd900",
    "#ffd100",
    "#ffc900",
    "#ffc100",
    "#ffb900",
    "#ffb100",
    "#ffa800",
    "#ffa000",
    "#ff9800",
    "#ff8f00",
    "#ff8600",
    "#ff7d00",
    "#ff7400",
    "#ff6a00",
    "#ff6000",
    "#ff5600",
    "#ff4a00",
    "#ff3e00",
    "#fc2f00",
    "#fa1a09",
    "#ff1e0d",
    "#ff071b",
    "#ff0025",
    "#ff002f",
    "#ff0038",
    "#ff0041",
    "#ff0049",
    "#ff0052",
    "#ff005b",
    "#ff0064",
    "#ff006e",
    "#ff0077",
    "#ff0081",
    "#ff008a",
    "#ff0094",
    "#ff009e",
    "#ff00a8",
    "#ff00b2",
    "#ff00bd",
    "#ff00c7",
    "#ff00d1",
    "#ff00dc",
    "#ff00e6",
    "#ff00f0",
    "#f709fa"
  ];
  function stdevNullable(values, length) {
    const out = new Array(values.length).fill(null);
    if (length <= 0) return out;
    for (let i = length - 1; i < values.length; i += 1) {
      let sum = 0;
      let sumSq = 0;
      let valid = true;
      for (let j = i - length + 1; j <= i; j += 1) {
        const value = values[j];
        if (value === null || value === void 0) {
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
  function crossover(left, right, index) {
    if (index < 1) return false;
    const l0 = left[index - 1];
    const r0 = right[index - 1];
    const l1 = left[index];
    const r1 = right[index];
    return l0 !== null && r0 !== null && l1 !== null && r1 !== null && l0 <= r0 && l1 > r1;
  }
  function crossunder(left, right, index) {
    if (index < 1) return false;
    const l0 = left[index - 1];
    const r0 = right[index - 1];
    const l1 = left[index];
    const r1 = right[index];
    return l0 !== null && r0 !== null && l1 !== null && r1 !== null && l0 >= r0 && l1 < r1;
  }
  function pivot4(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value === null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other === null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }
  function raviIndicator(closes, highs = [], lows = [], options = {}) {
    const spec = { ...RAVI_SPEC, ...options };
    if (highs.length && highs.length !== closes.length) {
      throw new Error("ravi: highs must align with closes");
    }
    if (lows.length && lows.length !== closes.length) {
      throw new Error("ravi: lows must align with closes");
    }
    if (highs.length !== lows.length) {
      throw new Error("ravi: highs and lows must align");
    }
    const sma1 = sma(closes, spec.sma1Length);
    const sma2 = sma(closes, spec.sma2Length);
    const sma3 = sma(closes, spec.sma3Length);
    const ravi = closes.map((_, i) => {
      const a = sma1[i];
      const b = sma2[i];
      const c = sma3[i];
      if (a === null || b === null || c === null || c === 0) return null;
      return (a - b) / c * 100;
    });
    const basis = smaNullable(ravi, spec.basisLength);
    const deviation = stdevNullable(ravi, spec.basisLength);
    const upper = ravi.map((_, i) => basis[i] === null || deviation[i] === null ? null : basis[i] + spec.multiplier * deviation[i]);
    const lower = ravi.map((_, i) => basis[i] === null || deviation[i] === null ? null : basis[i] - spec.multiplier * deviation[i]);
    const gradientRaw = rsi(
      alma(closes, spec.almaLength, spec.almaOffset, spec.almaSigma),
      spec.rsiLength
    );
    const gradientRsi = gradientRaw.map((value) => value === null ? 50 : Math.max(0, Math.min(100, Math.round(value))));
    const gradientColor = gradientRsi.map((index) => RAVI_GRADIENT[index]);
    const atr = highs.length ? rmaNullable(trueRange(highs, lows, closes), spec.atrLength) : new Array(closes.length).fill(null);
    const hma = hull(ravi, spec.hmaLength);
    const hmaPivotHigh = new Array(closes.length).fill(null);
    const hmaPivotLow = new Array(closes.length).fill(null);
    for (let i = 0; i < closes.length; i += 1) {
      hmaPivotHigh[i] = pivot4(hma, i, spec.pivotLeft, spec.pivotHighRight, "high");
      hmaPivotLow[i] = pivot4(hma, i, spec.pivotLeft, spec.pivotLowRight, "low");
    }
    const out = [];
    let posState = 0;
    let lastSignalBar = null;
    let entryPrice = null;
    let entryDir = 0;
    for (let i = 0; i < closes.length; i += 1) {
      const cooldownOK = lastSignalBar === null || i - lastSignalBar > spec.cooldownBars;
      const rawLongEntry = crossunder(ravi, lower, i) && posState <= 0 && cooldownOK;
      const rawShortEntry = crossover(ravi, upper, i) && posState >= 0 && cooldownOK;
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
      const sl = entryPrice !== null && entryDir !== 0 && atrValue !== null ? entryPrice - entryDir * spec.slMult * atrValue : null;
      const tp = entryPrice !== null && entryDir !== 0 && atrValue !== null ? entryPrice + entryDir * spec.tpMult * atrValue : null;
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
        atr: atrValue
      });
    }
    return out;
  }
  var RAVI_ALERT_SPEC = {
    lowWindow: 30,
    validBars: 15,
    pivotHighRight: RAVI_SPEC.pivotHighRight,
    pivotLowRight: RAVI_SPEC.pivotLowRight
  };
  function betterRaviAlert(a, b) {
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
  function raviAlertSeries(states, options = {}) {
    const spec = { ...RAVI_ALERT_SPEC, ...options };
    const pivots = [];
    for (let i = 0; i < states.length; i += 1) {
      const high = states[i].hmaPivotHigh;
      const low = states[i].hmaPivotLow;
      if (high !== null) {
        pivots.push({
          index: i,
          center: i - spec.pivotHighRight,
          kind: "high",
          value: high
        });
      }
      if (low !== null) {
        pivots.push({
          index: i,
          center: i - spec.pivotLowRight,
          kind: "low",
          value: low
        });
      }
    }
    const nextLowAfter = new Array(pivots.length).fill(null);
    let nextLow = null;
    for (let i = pivots.length - 1; i >= 0; i -= 1) {
      nextLowAfter[i] = nextLow;
      if (pivots[i].kind === "low") nextLow = pivots[i].index;
    }
    const events = [];
    for (let i = 1; i < pivots.length; i += 1) {
      const high = pivots[i];
      if (high.kind !== "high") continue;
      const low = pivots[i - 1];
      if (low.kind !== "low" || low.value >= 0) continue;
      if (high.center - low.center > spec.lowWindow) continue;
      const heatLow = states[low.center]?.gradientRsi ?? null;
      const heatHigh = states[high.center]?.gradientRsi ?? null;
      let belowLow = null;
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
        heatChange: heatLow === null || heatHigh === null ? null : heatHigh - heatLow,
        nextLow: nextLowAfter[i],
        belowLow
      });
    }
    const empty = () => ({
      active: false,
      lowValue: null,
      lowBarsAgo: null,
      highValue: null,
      highBarsAgo: null,
      highAboveZero: false,
      heatLow: null,
      heatHigh: null,
      heatChange: null,
      depth: null
    });
    const out = states.map(empty);
    for (let t = 0; t < states.length; t += 1) {
      let best = null;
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
        depth: -best.low.value
      };
    }
    return out;
  }

  // src/shared/macd-divergence.ts
  var MACD_DIV_HOLD_BARS = 1;
  var MACD_DIV_SPEC = {
    minBarsBetween: 5,
    minPriceAtrMult: 0.2,
    atrLength: 14,
    stateWindow: 5,
    countLookback: 100
  };
  function resolveSpec(options) {
    return {
      fast: options.fast ?? MACD_SPEC.fast,
      slow: options.slow ?? MACD_SPEC.slow,
      signal: options.signal ?? MACD_SPEC.signal,
      minBarsBetween: options.minBarsBetween ?? MACD_DIV_SPEC.minBarsBetween,
      minPriceAtrMult: options.minPriceAtrMult ?? MACD_DIV_SPEC.minPriceAtrMult,
      atrLength: options.atrLength ?? MACD_DIV_SPEC.atrLength,
      stateWindow: options.stateWindow ?? MACD_DIV_SPEC.stateWindow,
      countLookback: options.countLookback ?? MACD_DIV_SPEC.countLookback
    };
  }
  function prepare(bars, spec) {
    const closes = bars.map((bar) => bar.c);
    const { hist } = macd(closes, spec.fast, spec.slow, spec.signal);
    const atr = rmaNullable(
      trueRange(
        bars.map((bar) => bar.h),
        bars.map((bar) => bar.l),
        closes
      ),
      spec.atrLength
    );
    return { hist, atr };
  }
  function findWaves(hist) {
    const waves = [];
    let sign = 0;
    let startIndex = -1;
    let extremeIndex = -1;
    let extremeValue = 0;
    const closeWave = (endIndex, closed) => {
      if (sign === 0 || startIndex < 0) return;
      waves.push({
        sign,
        startIndex,
        endIndex,
        extremeIndex,
        extremeValue,
        closed
      });
    };
    for (let index = 0; index < hist.length; index += 1) {
      const value = hist[index];
      if (value === null || value === void 0) continue;
      const nextSign = value > 0 ? 1 : value < 0 ? -1 : sign;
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
      if (sign === 1 && value > extremeValue || sign === -1 && value < extremeValue) {
        extremeIndex = index;
        extremeValue = value;
      }
    }
    closeWave(hist.length - 1, false);
    return waves;
  }
  function findLocalExtremes(hist) {
    const out = [];
    for (let index = 1; index + 1 < hist.length; index += 1) {
      const previous = hist[index - 1];
      const value = hist[index];
      const next = hist[index + 1];
      if (previous === null || value === null || next === null || previous === void 0 || value === void 0 || next === void 0) {
        continue;
      }
      if (value < previous && value < next) {
        out.push({ kind: "low", index, value });
      } else if (value > previous && value > next) {
        out.push({ kind: "high", index, value });
      }
    }
    return out;
  }
  function pointOf(bars, index, value, kind) {
    return {
      index,
      d: bars[index].d,
      v: value,
      price: kind === "bull" ? bars[index].l : bars[index].h
    };
  }
  function priceGap(bars, fromIndex, toIndex, kind, atr, spec) {
    const atrValue = atr[toIndex];
    const minimum = atrValue === null ? 0 : atrValue * spec.minPriceAtrMult;
    if (kind === "bull") {
      return bars[fromIndex].l - bars[toIndex].l >= minimum && bars[toIndex].l < bars[fromIndex].l;
    }
    return bars[toIndex].h - bars[fromIndex].h >= minimum && bars[toIndex].h > bars[fromIndex].h;
  }
  function macdWaveDivergences(bars, options = {}) {
    const spec = resolveSpec(options);
    if (!bars.length) return [];
    const { hist, atr } = prepare(bars, spec);
    const waves = findWaves(hist);
    if (!waves.length) return [];
    const extremes = findLocalExtremes(hist);
    const out = [];
    const firedWaves = /* @__PURE__ */ new Set();
    let wavePointer = 0;
    for (const extreme of extremes) {
      while (wavePointer < waves.length && waves[wavePointer].endIndex < extreme.index) {
        wavePointer += 1;
      }
      const wave = waves[wavePointer];
      if (!wave || extreme.index < wave.startIndex || extreme.index > wave.endIndex) {
        continue;
      }
      if (firedWaves.has(wavePointer)) continue;
      const isBull = wave.sign === -1 && extreme.kind === "low";
      const isBear = wave.sign === 1 && extreme.kind === "high";
      if (!isBull && !isBear) continue;
      const reference = wavePointer >= 2 ? waves[wavePointer - 2] : null;
      if (!reference || reference.sign !== wave.sign) continue;
      if (extreme.index - reference.extremeIndex < spec.minBarsBetween) continue;
      if (isBull) {
        if (extreme.value <= reference.extremeValue) continue;
        if (!priceGap(bars, reference.extremeIndex, extreme.index, "bull", atr, spec)) {
          continue;
        }
        out.push({
          kind: "bull",
          from: pointOf(bars, reference.extremeIndex, reference.extremeValue, "bull"),
          to: pointOf(bars, extreme.index, extreme.value, "bull"),
          confirmIndex: extreme.index,
          confirmDate: bars[extreme.index].d
        });
        firedWaves.add(wavePointer);
      } else {
        if (extreme.value >= reference.extremeValue) continue;
        if (!priceGap(bars, reference.extremeIndex, extreme.index, "bear", atr, spec)) {
          continue;
        }
        out.push({
          kind: "bear",
          from: pointOf(bars, reference.extremeIndex, reference.extremeValue, "bear"),
          to: pointOf(bars, extreme.index, extreme.value, "bear"),
          confirmIndex: extreme.index,
          confirmDate: bars[extreme.index].d
        });
        firedWaves.add(wavePointer);
      }
    }
    return out;
  }
  function macdDivergences(bars, options = {}) {
    return macdWaveDivergences(bars, options);
  }

  // src/shared/alert-masks.ts
  var ALERT_PATHS = {
    "macd.bull": ["macd", "bull"],
    "macd.bear": ["macd", "bear"],
    "macd.accel": ["macd", "accelerating"],
    "macd.decel": ["macd", "decelerating"],
    "macd.bullDiv": ["macd", "bullDiv"],
    "macd.bearDiv": ["macd", "bearDiv"],
    "dss.bull": ["dss", "bull"],
    "dss.bear": ["dss", "bear"],
    "dss.overbought": ["dss", "overbought"],
    "dss.oversold": ["dss", "oversold"],
    "rt.buy": ["rt", "buy"],
    "rt.sell": ["rt", "sell"],
    "rt.pullback": ["rt", "pullback"],
    "rt.extreme": ["rt", "extreme"],
    "weis.bullish": ["weis", "bullish"],
    "weis.bearish": ["weis", "bearish"],
    "weis.sticky": ["weis", "sticky"],
    "zvr.dryOut": ["zvr", "dryOut"],
    "zvr.light": ["zvr", "light"],
    "zvr.high": ["zvr", "high"],
    "zvr.extreme": ["zvr", "extreme"],
    "zvr.highDry": ["zvr", "highDry"],
    "zvr.highLight": ["zvr", "highLight"],
    "zvr.highVolumeWindow": ["zvr", "highVolumeWindow"],
    "zvr.dryOutInARow": ["zvr", "dryOutInARow"],
    "guppy2.vcpUp": ["guppy2", "vcpUp"],
    "guppy2.vcpDown": ["guppy2", "vcpDown"],
    "guppy2.consolidation": ["guppy2", "consolidation"],
    "guppy2.flag": ["guppy2", "flag"],
    "guppy2.bullMomentum": ["guppy2", "bullMomentum"],
    "guppy2.pullback": ["guppy2", "pullback"],
    "guppy2.allUp": ["guppy2", "allUp"],
    "guppy.uptrend": ["guppy", "uptrend"],
    "ttm.high": ["ttm", "high"],
    "ttm.mid": ["ttm", "mid"],
    "ttm.low": ["ttm", "low"],
    "ttm.started": ["ttm", "started"],
    "ttm.fired": ["ttm", "fired"],
    "ttm.active": ["ttm", "active"],
    "ttm.sqzActive": ["ttm", "sqzActive"],
    "ttm.aClass": ["ttm", "aClass"],
    "ttm.bullishMomentumThenSqueeze": ["ttm", "bullishMomentumThenSqueeze"],
    "ttm.bearishMomentumThenSqueeze": ["ttm", "bearishMomentumThenSqueeze"],
    "ttm.bullishMomentumSqueezeFired": ["ttm", "bullishMomentumSqueezeFired"],
    "ttm.bearishMomentumSqueezeFired": ["ttm", "bearishMomentumSqueezeFired"],
    "ttm.bullishDivergence": ["ttm", "bullishDivergence"],
    "ttm.bearishDivergence": ["ttm", "bearishDivergence"],
    "cmf.flag": ["cmf", "flag"],
    "cmf.preFlag": ["cmf", "preFlag"],
    "cmf.rising": ["cmf", "rising"],
    "cmf.fallingHighs": ["cmf", "fallingHighs"],
    "cmf.accumulation": ["cmf", "accumulation"],
    "cmf.bullDiv": ["cmf", "bullishDiv"],
    "cmf.bullDivStreak": ["cmf", "bullDivStreak"],
    "efvr.priceRange": ["efvr", "priceRange"],
    "efvr.narrowRange": ["efvr", "narrowRange"],
    "efvr.scoreCross": ["efvr", "scoreCross"],
    "efvr.hold": ["efvr", "hold"],
    "efvr.accumulation": ["efvr", "accumulation"],
    "efvr.greatest": ["efvr", "greatest"],
    "efvr.greenDot": ["efvr", "greenDot"],
    "efvr.redDot": ["efvr", "redDot"],
    "efvr.pocketPivot": ["efvr", "pocketPivot"],
    "efvr.cvLow": ["efvr", "cvLow"],
    "efvr.scoreSma": ["efvr", "scoreSma"],
    "avwap.inside": ["avwap", "insideBand"],
    "avwap.above": ["avwap", "aboveBand"],
    "avwap.below": ["avwap", "belowBand"],
    "avwap.gapAtr2": ["avwap", "gapAtrAlert"],
    "atr.crawl": ["atr", "crawl"],
    "atr.almostCrawl": ["atr", "almostCrawl"],
    "atr.pullback": ["atr", "pullback"],
    "atr.any": ["atr", "any"],
    "kst.crossAboveSignal": ["kst", "crossAboveSignal"],
    "kst.crossBelowSignal": ["kst", "crossBelowSignal"],
    "kst.crossAboveZero": ["kst", "crossAboveZero"],
    "kst.crossBelowZero": ["kst", "crossBelowZero"],
    "kst.histPosAccelerating": ["kst", "positiveAccelerating"],
    "kst.histPosDecelerating": ["kst", "positiveDecelerating"],
    "kst.histNegAccelerating": ["kst", "negativeAccelerating"],
    "kst.histNegDecelerating": ["kst", "negativeDecelerating"],
    "kst.pivotHigh": ["kst", "pivotHigh"],
    "kst.pivotLow": ["kst", "pivotLow"],
    "kst.any": ["kst", "any"],
    "lmacd.histogramFlippedBullish": ["lmacd", "histogramFlippedBullish"],
    "lmacd.histogramFlippedBearish": ["lmacd", "histogramFlippedBearish"],
    "lmacd.signalHighPivot": ["lmacd", "signalHighPivot"],
    "lmacd.signalLowPivot": ["lmacd", "signalLowPivot"],
    "lmacd.macdHighPivot": ["lmacd", "macdHighPivot"],
    "lmacd.macdLowPivot": ["lmacd", "macdLowPivot"],
    "lmacd.seqHigherLows": ["lmacd", "seqHigherLows"],
    "lmacd.bearDivergence": ["lmacd", "bearDivergence"],
    "lmacd.bullDivergence": ["lmacd", "bullDivergence"],
    "lmacd.antiActive": ["lmacd", "antiActive"],
    "lmacd.firstCrossRecent": ["lmacd", "firstCrossRecent"],
    "lmacd.any": ["lmacd", "any"],
    "cam.buy": ["cam", "buy"],
    "cam.sell": ["cam", "sell"],
    "cam.stickyBuy": ["cam", "stickyBuy"],
    "cam.stickySell": ["cam", "stickySell"],
    "ravi.hmaLowHigh": ["raviAlert", "active"]
  };
  var CROSS_FIELDS = {
    "macd.bull": ["macd", "bullBarsAgo"],
    "macd.bear": ["macd", "bearBarsAgo"],
    "dss.bull": ["dss", "bullBarsAgo"],
    "dss.bear": ["dss", "bearBarsAgo"],
    "rt.buy": ["rt", "buyBarsAgo"],
    "rt.sell": ["rt", "sellBarsAgo"],
    "guppy2.vcpUp": ["guppy2", "vcpUpBarsAgo"],
    "guppy2.vcpDown": ["guppy2", "vcpDownBarsAgo"],
    "guppy2.flag": ["guppy2", "flagBarsAgo"],
    "guppy2.bullMomentum": ["guppy2", "bullMomentumBarsAgo"],
    "guppy2.pullback": ["guppy2", "pullbackBarsAgo"],
    "cmf.preFlag": ["cmf", "preFlagBarsAgo"],
    "cmf.fallingHighs": ["cmf", "fallingHighsBarsAgo"]
  };
  var DIRECT_GROUPS = /* @__PURE__ */ new Set([
    "macd",
    "dss",
    "rt",
    "weis",
    "atr",
    "kst",
    "lmacd",
    "guppy",
    "ttm",
    "cam"
  ]);
  function stateValue(state, group, field) {
    if (!state || typeof state !== "object") return void 0;
    const section = state[group];
    if (!section || typeof section !== "object") return void 0;
    return section[field];
  }
  function alertMaskDates(bars, keys) {
    const wanted = [...new Set(keys)].filter((key) => ALERT_PATHS[key]);
    if (!wanted.length || bars.length < 90) return [];
    const groups = new Set(wanted.map((key) => ALERT_PATHS[key][0]));
    const closes = bars.map((bar) => bar.c);
    const highs = bars.map((bar) => bar.h);
    const lows = bars.map((bar) => bar.l);
    const volumes = bars.map((bar) => bar.v);
    const macdSeries = groups.has("macd") ? macd(closes) : null;
    const macdDivWanted = wanted.includes("macd.bullDiv") || wanted.includes("macd.bearDiv");
    const macdDivByConfirm = /* @__PURE__ */ new Map();
    if (macdSeries && macdDivWanted) {
      for (const event of macdDivergences(bars)) {
        const first = event.confirmIndex;
        const lastActive = Math.min(first + MACD_DIV_HOLD_BARS, bars.length - 1);
        for (let index = first; index <= lastActive; index += 1) {
          const entry = macdDivByConfirm.get(index) ?? { bull: false, bear: false };
          if (event.kind === "bull") entry.bull = true;
          else entry.bear = true;
          macdDivByConfirm.set(index, entry);
        }
      }
    }
    const dssSeries = groups.has("dss") ? dss(closes, highs, lows) : null;
    const rtSeries = groups.has("rt") ? relativeTimingCore(closes, highs, lows) : null;
    const weisSeries = groups.has("weis") ? weis(closes, volumes) : null;
    const guppyTrendSeries = groups.has("guppy") ? guppyUpTrendSeries(closes) : null;
    const ttmSeries = groups.has("ttm") ? ttmSqueeze(closes, highs, lows) : null;
    const atrSeries = groups.has("atr") ? atrPullbackSeries(bars) : null;
    const kstData = groups.has("kst") ? kstSeries(bars) : null;
    const lmacdData = groups.has("lmacd") ? lindaMacdSeries(bars) : null;
    const camData = groups.has("cam") ? cammotraderSeries(bars) : null;
    const raviAlerts = groups.has("raviAlert") ? raviAlertSeries(raviIndicator(closes, highs, lows)) : null;
    const needsPrefix = groups.has("cmf") || groups.has("efvr") || groups.has("avwap") || groups.has("guppy2");
    const dates = /* @__PURE__ */ new Set();
    for (let i = 89; i < bars.length; i += 1) {
      const states = {};
      if (macdSeries) {
        const previousMacd = i > 0 ? macdSeries.macd[i - 1] : null;
        const previousSignal = i > 0 ? macdSeries.signal[i - 1] : null;
        const currentMacd = macdSeries.macd[i];
        const currentSignal = macdSeries.signal[i];
        const hist = macdSeries.hist[i];
        const acceleration = hist == null ? "flat" : histogramAcceleration(i > 0 ? macdSeries.hist[i - 1] : null, hist);
        states.macd = {
          bull: previousMacd != null && previousSignal != null && currentMacd != null && currentSignal != null && previousMacd <= previousSignal && currentMacd > currentSignal,
          bear: previousMacd != null && previousSignal != null && currentMacd != null && currentSignal != null && previousMacd >= previousSignal && currentMacd < currentSignal,
          accelerating: acceleration === "accelerating",
          decelerating: acceleration === "decelerating",
          bullDiv: macdDivByConfirm.get(i)?.bull === true,
          bearDiv: macdDivByConfirm.get(i)?.bear === true
        };
      }
      if (dssSeries) {
        const previousDss = i > 0 ? dssSeries.dss[i - 1] : null;
        const previousTrigger = i > 0 ? dssSeries.trigger[i - 1] : null;
        const currentDss = dssSeries.dss[i];
        const currentTrigger = dssSeries.trigger[i];
        states.dss = {
          bull: previousDss != null && previousTrigger != null && currentDss != null && currentTrigger != null && previousDss <= previousTrigger && currentDss > currentTrigger,
          bear: previousDss != null && previousTrigger != null && currentDss != null && currentTrigger != null && previousDss >= previousTrigger && currentDss < currentTrigger,
          overbought: currentDss != null && currentDss > 80,
          oversold: currentDss != null && currentDss < 20
        };
      }
      if (rtSeries) {
        const previousRt = i > 0 ? rtSeries.rt[i - 1] : null;
        const currentRt = rtSeries.rt[i];
        states.rt = {
          buy: previousRt != null && currentRt != null && previousRt <= 1 && currentRt > 1,
          sell: previousRt != null && currentRt != null && previousRt >= 1 && currentRt < 1,
          pullback: rtSeries.pullback[i] === true,
          extreme: rtSeries.extreme[i] === true
        };
      }
      if (weisSeries) {
        const item = weisSeries[i];
        states.weis = {
          bullish: item.largeBullish,
          bearish: item.largeBearish,
          sticky: item.stickyBullish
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
          low: item.squeeze === 1
        };
      }
      if (atrSeries) {
        states.atr = {
          crawl: atrSeries.crawl[i] === true,
          almostCrawl: atrSeries.almostCrawl[i] === true,
          pullback: atrSeries.pullback[i] === true,
          any: atrSeries.any[i] === true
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
          pivotLow: kstData.pivotLow[i] !== null
        };
        states.kst = {
          ...kst,
          any: Object.values(kst).some(Boolean)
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
          firstCrossRecent: lmacdData.firstCrossRecent[i] === true
        };
        states.lmacd = {
          ...lmacd,
          any: Object.values(lmacd).some(Boolean)
        };
      }
      if (camData) {
        states.cam = {
          buy: camData.buy[i] === true,
          sell: camData.sell[i] === true,
          stickyBuy: camData.stickyBuy[i] === true,
          stickySell: camData.stickySell[i] === true
        };
      }
      const prefix = needsPrefix ? bars.slice(0, i + 1) : null;
      if (groups.has("zvr")) states.zvr = zvrAlertState(volumes.slice(0, i + 1));
      if (groups.has("cmf") && prefix) states.cmf = cmfAlertState(prefix);
      if (groups.has("efvr") && prefix) states.efvr = efvrAlertState(prefix);
      if (groups.has("avwap") && prefix) states.avwap = avwapAlertState(prefix);
      if (groups.has("guppy2")) {
        states.guppy2 = guppyAlertState(closes.slice(0, i + 1), 10);
      }
      if (raviAlerts) states.raviAlert = raviAlerts[i];
      for (const key of wanted) {
        const [group, field] = ALERT_PATHS[key];
        const cross2 = CROSS_FIELDS[key];
        const active = DIRECT_GROUPS.has(group) ? Boolean(stateValue(states, group, field)) : cross2 ? stateValue(states, group, cross2[1]) === 0 : Boolean(stateValue(states, group, field));
        if (active) dates.add(bars[i].d);
      }
    }
    return [...dates];
  }
  function signalMaskDates(bars, options) {
    const dates = /* @__PURE__ */ new Set();
    const n = bars.length;
    if (!n) return [];
    const closes = bars.map((bar) => bar.c);
    const volumes = bars.map((bar) => bar.v);
    const weisWanted = (options.weis || []).map((value) => String(value).toLowerCase()).filter(Boolean);
    if (weisWanted.length) {
      const series = weis(closes, volumes);
      for (let i = 0; i < n; i += 1) {
        const item = series[i];
        const active = weisWanted.includes("any") || weisWanted.includes("bullish") && item.largeBullish || weisWanted.includes("bearish") && item.largeBearish || weisWanted.includes("sticky") && item.stickyBullish;
        if (active) dates.add(bars[i].d);
      }
    }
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
  function highlightDates(bars, options = {}) {
    const dates = /* @__PURE__ */ new Set();
    for (const date of alertMaskDates(bars, options.alerts || [])) dates.add(date);
    for (const date of signalMaskDates(bars, options)) dates.add(date);
    return [...dates];
  }
  return __toCommonJS(alert_masks_exports);
})();
