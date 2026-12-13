"use strict";
var ChartTtm = (() => {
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

  // src/shared/ttm-squeeze.ts
  var ttm_squeeze_exports = {};
  __export(ttm_squeeze_exports, {
    TTM_GROUPS: () => TTM_GROUPS,
    TTM_SPEC: () => TTM_SPEC,
    ttmDotRadius: () => ttmDotRadius,
    ttmMatches: () => ttmMatches,
    ttmMomentumColor: () => ttmMomentumColor,
    ttmSqueeze: () => ttmSqueeze,
    ttmSqueezeColor: () => ttmSqueezeColor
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
  function ttmMomentumColor(previous, value) {
    return value > 0 ? value > (previous ?? 0) ? "rgba(0,188,212,0.75)" : "rgba(41,98,255,0.75)" : value < (previous ?? 0) ? "rgba(242,54,69,0.75)" : "rgba(253,216,53,0.75)";
  }
  function ttmSqueezeColor(state, theme = "light") {
    return state === 3 ? "#ff9800" : state === 2 ? "#f23645" : state === 1 ? theme === "dark" ? "#94a3b8" : "#363A45" : "#00e676";
  }
  function ttmDotRadius(barSpacing, mini = false) {
    return Math.max(0.65, Math.min(mini ? 1.25 : 1.9, barSpacing * 0.3));
  }
  var TTM_GROUPS = [
    { key: "high", label: "High squeeze" },
    { key: "mid", label: "Mid squeeze" },
    { key: "low", label: "Low squeeze" },
    { key: "started", label: "Squeeze started" },
    { key: "fired", label: "Squeeze fired" },
    { key: "active", label: "SQZ active \xB7 compression / fire bar + next bar" },
    { key: "aClass", label: "A-class bullish squeeze" },
    { key: "bullishMomentumThenSqueeze", label: "Bullish momentum \u2192 squeeze" },
    { key: "bearishMomentumThenSqueeze", label: "Bearish momentum \u2192 squeeze" },
    { key: "bullishMomentumSqueezeFired", label: "Bullish-pattern squeeze fired" },
    { key: "bearishMomentumSqueezeFired", label: "Bearish-pattern squeeze fired" },
    { key: "bullishDivergence", label: "TTM bullish divergence" },
    { key: "bearishDivergence", label: "TTM bearish divergence" }
  ];
  function ttmMatches(state, key) {
    if (!state) return false;
    if (key === "high") return state.squeeze === 3;
    if (key === "mid") return state.squeeze === 2;
    if (key === "low") return state.squeeze === 1;
    return state[key] === true;
  }
  return __toCommonJS(ttm_squeeze_exports);
})();
