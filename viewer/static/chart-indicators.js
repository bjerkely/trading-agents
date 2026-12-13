/* Indicator math for the viewer-native Screener charts.
   Kept dependency-free so it can be loaded as a plain script. */
"use strict";

(function () {
  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length < period) return out;
    let seed = 0;
    for (let i = 0; i < period; i += 1) seed += values[i];
    seed /= period;
    out[period - 1] = seed;
    const k = 2 / (period + 1);
    let previous = seed;
    for (let i = period; i < values.length; i += 1) {
      const value = values[i];
      previous = value == null ? null : value * k + (previous == null ? value : previous * (1 - k));
      out[i] = previous;
    }
    return out;
  }

  function emaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const k = 2 / (period + 1);
    let previous = null;
    let seedSum = 0;
    let seedCount = 0;
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      if (previous === null) {
        if (value === null || value === undefined) continue;
        seedSum += value;
        seedCount += 1;
        if (seedCount === period) {
          previous = seedSum / period;
          out[i] = previous;
        }
        continue;
      }
      if (value === null || value === undefined) {
        out[i] = previous;
        continue;
      }
      previous = value * k + previous * (1 - k);
      out[i] = previous;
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
      if (value === null || value === undefined) {
        sum = 0; count = 0; previous = null;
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

  function roc(values, length) {
    const out = new Array(values.length).fill(null);
    for (let i = length; i < values.length; i += 1) {
      const current = values[i];
      const previous = values[i - length];
      if (current == null || previous == null || previous <= 0) continue;
      out[i] = (current / previous - 1) * 100;
    }
    return out;
  }

  function rsi(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const gains = new Array(values.length).fill(null);
    const losses = new Array(values.length).fill(null);
    for (let i = 1; i < values.length; i += 1) {
      const current = values[i];
      const previous = values[i - 1];
      if (current == null || previous == null) continue;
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

  function stochastic(source, high, low, length) {
    const out = new Array(source.length).fill(null);
    for (let i = length - 1; i < source.length; i += 1) {
      const value = source[i];
      if (value == null) continue;
      let highest = -Infinity;
      let lowest = Infinity;
      for (let j = i - length + 1; j <= i; j += 1) {
        if (high[j] == null || low[j] == null) { highest = NaN; break; }
        highest = Math.max(highest, high[j]);
        lowest = Math.min(lowest, low[j]);
      }
      if (!Number.isFinite(highest) || !Number.isFinite(lowest)) continue;
      const range = highest - lowest;
      if (range <= 0) continue;
      out[i] = Math.max(0, Math.min(100, 100 * (value - lowest) / range));
    }
    return out;
  }

  function dss(closes, highs, lows) {
    const pre = emaNullable(stochastic(closes, highs, lows, 10), 9);
    const smooth = emaNullable(stochastic(pre, pre, pre, 10), 9);
    return { dss: smooth, trigger: emaNullable(smooth, 5) };
  }

  /** Stochastic oscillator: smoothed %K and %D (default 14, 3, 3). */
  function stochasticOscillator(
    closes, highs, lows, kPeriod = 14, kSmooth = 3, dSmooth = 3,
  ) {
    const k = sma(stochastic(closes, highs, lows, kPeriod), kSmooth);
    return { k, d: sma(k, dSmooth) };
  }

  function macd(values, fast = 12, slow = 26, signal = 9) {
    const macdLine = new Array(values.length).fill(null);
    const signalLine = new Array(values.length).fill(null);
    const hist = new Array(values.length).fill(null);
    const fastLine = ema(values, fast);
    const slowLine = ema(values, slow);
    for (let i = 0; i < values.length; i += 1) {
      if (fastLine[i] != null && slowLine[i] != null) macdLine[i] = fastLine[i] - slowLine[i];
    }
    const start = macdLine.findIndex((value) => value !== null);
    if (start < 0) return { macd: macdLine, signal: signalLine, hist };
    const segment = macdLine.slice(start);
    const signalSegment = ema(segment, signal);
    for (let j = 0; j < signalSegment.length; j += 1) {
      if (signalSegment[j] === null) continue;
      const index = start + j;
      signalLine[index] = signalSegment[j];
      hist[index] = macdLine[index] - signalSegment[j];
    }
    return { macd: macdLine, signal: signalLine, hist };
  }

  const MACD_DIV_DEFAULTS = {
    minBarsBetween: 5, minPriceAtrMult: 0.2, atrLength: 14,
  };

  function macdDivPriceGap(highs, lows, fromIndex, toIndex, kind, atr, spec) {
    const atrValue = atr[toIndex];
    const minimum = atrValue == null ? 0 : atrValue * spec.minPriceAtrMult;
    if (kind === "bull") {
      return lows[fromIndex] - lows[toIndex] >= minimum
        && lows[toIndex] < lows[fromIndex];
    }
    return highs[toIndex] - highs[fromIndex] >= minimum
      && highs[toIndex] > highs[fromIndex];
  }

  function macdDivEvent(kind, dates, highs, lows, from, to) {
    const priceAt = (point) => (kind === "bull" ? lows[point.index] : highs[point.index]);
    return {
      kind,
      from: {
        index: from.index, d: dates[from.index], v: from.value, price: priceAt(from),
      },
      to: {
        index: to.index, d: dates[to.index], v: to.value, price: priceAt(to),
      },
      // The event is dated at the extreme; the following bar is what proves it.
      confirmIndex: to.index,
      confirmDate: dates[to.index],
    };
  }

  function macdDivSpec(options) {
    return Object.assign({}, MACD_DIV_DEFAULTS, options || {});
  }

  function macdDivWaves(hist) {
    const waves = [];
    let sign = 0;
    let startIndex = -1;
    let extremeIndex = -1;
    let extremeValue = 0;
    const closeWave = (endIndex, closed) => {
      if (sign === 0 || startIndex < 0) return;
      waves.push({ sign, startIndex, endIndex, extremeIndex, extremeValue, closed });
    };
    for (let i = 0; i < hist.length; i += 1) {
      const value = hist[i];
      if (value == null) continue;
      const nextSign = value > 0 ? 1 : value < 0 ? -1 : sign;
      if (nextSign === 0) continue;
      if (sign !== 0 && nextSign !== sign) {
        closeWave(i - 1, true);
        sign = nextSign;
        startIndex = i;
        extremeIndex = i;
        extremeValue = value;
        continue;
      }
      if (sign === 0) {
        sign = nextSign;
        startIndex = i;
        extremeIndex = i;
        extremeValue = value;
        continue;
      }
      if ((sign === 1 && value > extremeValue)
          || (sign === -1 && value < extremeValue)) {
        extremeIndex = i;
        extremeValue = value;
      }
    }
    closeWave(hist.length - 1, false);
    return waves;
  }

  function macdDivExtremes(hist) {
    const out = [];
    for (let i = 1; i + 1 < hist.length; i += 1) {
      const previous = hist[i - 1];
      const value = hist[i];
      const next = hist[i + 1];
      if (previous == null || value == null || next == null) continue;
      if (value < previous && value < next) {
        out.push({ kind: "low", index: i, value });
      } else if (value > previous && value > next) {
        out.push({ kind: "high", index: i, value });
      }
    }
    return out;
  }

  /** Histogram divergences between segments of opposite sign (Elder rule). */
  function macdWaveDivergences(highs, lows, closes, dates, options) {
    const spec = macdDivSpec(options);
    const hist = macd(closes, spec.fast, spec.slow, spec.signal).hist;
    const atr = rmaNullable(trueRange(highs, lows, closes), spec.atrLength);
    const waves = macdDivWaves(hist);
    if (!waves.length) return [];
    const extremes = macdDivExtremes(hist);
    const out = [];
    const firedWaves = new Set();
    let wavePointer = 0;
    for (const extreme of extremes) {
      while (wavePointer < waves.length
          && waves[wavePointer].endIndex < extreme.index) {
        wavePointer += 1;
      }
      const wave = waves[wavePointer];
      if (!wave || extreme.index < wave.startIndex
          || extreme.index > wave.endIndex) continue;
      if (firedWaves.has(wavePointer)) continue;
      const isBull = wave.sign === -1 && extreme.kind === "low";
      const isBear = wave.sign === 1 && extreme.kind === "high";
      if (!isBull && !isBear) continue;
      const reference = wavePointer >= 2 ? waves[wavePointer - 2] : null;
      if (!reference || reference.sign !== wave.sign) continue;
      if (extreme.index - reference.extremeIndex < spec.minBarsBetween) continue;
      if (isBull) {
        if (extreme.value <= reference.extremeValue) continue;
        if (!macdDivPriceGap(highs, lows, reference.extremeIndex, extreme.index,
          "bull", atr, spec)) continue;
        out.push(macdDivEvent("bull", dates, highs, lows,
          { index: reference.extremeIndex, value: reference.extremeValue },
          { index: extreme.index, value: extreme.value }));
        firedWaves.add(wavePointer);
      } else {
        if (extreme.value >= reference.extremeValue) continue;
        if (!macdDivPriceGap(highs, lows, reference.extremeIndex, extreme.index,
          "bear", atr, spec)) continue;
        out.push(macdDivEvent("bear", dates, highs, lows,
          { index: reference.extremeIndex, value: reference.extremeValue },
          { index: extreme.index, value: extreme.value }));
        firedWaves.add(wavePointer);
      }
    }
    return out;
  }

  /** Histogram divergences over the supplied bars. */
  function macdDivergences(highs, lows, closes, dates, options) {
    return macdWaveDivergences(highs, lows, closes, dates, options);
  }

  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0; let valid = true;
      for (let j = i - period + 1; j <= i; j += 1) {
        if (values[j] == null) { valid = false; break; }
        sum += values[j];
      }
      if (valid) out[i] = sum / period;
    }
    return out;
  }

  function stdev(values, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0; let valid = true;
      for (let j = i - period + 1; j <= i; j += 1) {
        if (values[j] == null) { valid = false; break; }
        sum += values[j];
      }
      if (!valid) continue;
      const mean = sum / period;
      let variance = 0;
      for (let j = i - period + 1; j <= i; j += 1) variance += (values[j] - mean) ** 2;
      out[i] = Math.sqrt(variance / period);
    }
    return out;
  }

  function trueRange(highs, lows, closes) {
    return closes.map((close, i) => {
      if (close == null || highs[i] == null || lows[i] == null) return null;
      if (i === 0) return highs[i] - lows[i];
      const previous = closes[i - 1];
      if (previous == null) return highs[i] - lows[i];
      return Math.max(highs[i] - lows[i], Math.abs(highs[i] - previous), Math.abs(lows[i] - previous));
    });
  }

  function relativeTimingCore(closes, highs, lows) {
    const shortRocs = [5, 10, 15].map((length) => roc(closes, length));
    const rawShort = closes.map((_, i) => {
      const values = shortRocs.map((line) => line[i]);
      return values.some((value) => value == null)
        ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
    });
    const short = emaNullable(rawShort, 5);
    const rt = short.map((value) => value == null ? null : 2 / (1 + Math.exp(-8 * (value / 100))));
    const longRocs = [20, 40, 60].map((length) => roc(closes, length));
    const rawLong = closes.map((_, i) => {
      const values = longRocs.map((line) => line[i]);
      return values.some((value) => value == null)
        ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
    });
    const long = emaNullable(rawLong, 13);
    const basis = sma(closes, 20);
    const deviation = stdev(closes, 20);
    const atr = sma(trueRange(highs, lows, closes), 20);
    const squeeze = new Array(closes.length).fill(null);
    for (let i = 0; i < closes.length; i += 1) {
      if (basis[i] == null || deviation[i] == null || atr[i] == null) continue;
      const bbUpper = basis[i] + 2 * deviation[i];
      const bbLower = basis[i] - 2 * deviation[i];
      const kcUpperLow = basis[i] + atr[i] * 2;
      const kcLowerLow = basis[i] - atr[i] * 2;
      const kcUpperMid = basis[i] + atr[i] * 1.5;
      const kcLowerMid = basis[i] - atr[i] * 1.5;
      const kcUpperHigh = basis[i] + atr[i];
      const kcLowerHigh = basis[i] - atr[i];
      const noSqueeze = bbLower < kcLowerLow || bbUpper > kcUpperLow;
      const low = bbLower >= kcLowerLow || bbUpper <= kcUpperLow;
      const mid = bbLower >= kcLowerMid || bbUpper <= kcUpperMid;
      const high = bbLower >= kcLowerHigh || bbUpper <= kcUpperHigh;
      squeeze[i] = noSqueeze ? 0 : high ? 3 : mid ? 2 : low ? 1 : 0;
    }
    return { rt, short, long, squeeze };
  }

  function weis(closes, volumes) {
    const out = [];
    const bullish = [];
    const bearish = [];
    let trend = 0;
    let previousMove = 0;
    let wave = 0;
    let waveBars = 0;
    let waveVolume = 0;
    let lastCompleted = -Infinity;
    for (let i = 0; i < closes.length; i += 1) {
      const volume = volumes[i] || 0;
      const move = i > 0 ? (closes[i] > closes[i - 1] ? 1 : closes[i] < closes[i - 1] ? -1 : 0) : 0;
      trend = move !== 0 && move !== previousMove ? move : trend;
      previousMove = move;
      let rising = false;
      let falling = false;
      if (i >= 2) {
        rising = closes[i] > closes[i - 1] && closes[i - 1] > closes[i - 2];
        falling = closes[i] < closes[i - 1] && closes[i - 1] < closes[i - 2];
      }
      const isTrending = rising || falling;
      const previousWave = wave;
      wave = trend !== previousWave && isTrending ? trend : previousWave;
      const changed = wave !== previousWave;
      const previousVolume = waveVolume;
      waveVolume = wave === previousWave ? previousVolume + volume : volume;
      waveBars = changed ? 1 : waveBars + 1;
      let completedBullish = false;
      let completedBearish = false;
      if (changed && previousVolume > 0) {
        const history = previousWave === 1 ? bullish : previousWave === -1 ? bearish : null;
        if (history) {
          const reference = history.length
            ? history.reduce((sum, value) => sum + value, 0) / history.length : null;
          const large = reference !== null && reference > 0 && previousVolume >= 2 * reference;
          if (previousWave === 1) completedBullish = large;
          else completedBearish = large;
          history.push(previousVolume);
          while (history.length > 10) history.shift();
          if (completedBullish) lastCompleted = i;
        }
      }
      const bullishReference = bullish.length
        ? bullish.reduce((sum, value) => sum + value, 0) / bullish.length : null;
      const bearishReference = bearish.length
        ? bearish.reduce((sum, value) => sum + value, 0) / bearish.length : null;
      out.push({
        wave,
        waveBars,
        waveVolume,
        largeBullish: wave === 1 && bullishReference !== null && waveVolume >= 2 * bullishReference,
        largeBearish: wave === -1 && bearishReference !== null && waveVolume >= 2 * bearishReference,
        completedBullish,
        completedBearish,
        // Mirrors WEIS_STICKY_BARS in industries/src/shared/weis.ts.
        stickyBullish: i - lastCompleted < 60,
      });
    }
    return out;
  }

  function zvr(volumes, lookback = 30) {
    return volumes.map((current, i) => {
      if (current == null || current <= 0) return null;
      let sum = 0; let count = 0;
      for (let j = Math.max(0, i - lookback); j < i; j += 1) {
        if (volumes[j] == null || volumes[j] <= 0) continue;
        sum += volumes[j]; count += 1;
      }
      if (!count || sum <= 0) return null;
      return current / (sum / count) * 100;
    });
  }

  function zvrCategory(value) {
    if (value == null) return null;
    if (value >= 200) return "extreme";
    if (value >= 150) return "high";
    if (value <= 60) return "dry-out";
    if (value <= 85) return "light";
    return "normal";
  }

  function wma(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    const denominator = period * (period + 1) / 2;
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0; let valid = true;
      for (let j = 0; j < period; j += 1) {
        const value = values[i - period + 1 + j];
        if (value == null) { valid = false; break; }
        sum += value * (j + 1);
      }
      if (valid) out[i] = sum / denominator;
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
      let sum = 0; let valid = true;
      for (let k = 0; k < period; k += 1) {
        // Pine's alma weights the window oldest -> newest.
        const value = values[i - (period - 1 - k)];
        if (value == null) { valid = false; break; }
        sum += weights[k] * value;
      }
      if (valid && norm > 0) out[i] = sum / norm;
    }
    return out;
  }

  /** RAVI: rounded RSI(period) of ALMA(source), 0..100. */
  function ravi(values, almaPeriod = 21, offset = 0.85, sigma = 6,
               rsiPeriod = 21) {
    const average = alma(values, almaPeriod, offset, sigma);
    return rsi(average, rsiPeriod).map((value) => (
      value == null ? null : Math.max(0, Math.min(100, Math.round(value)))
    ));
  }

  function hma(values, period) {
    const half = Math.max(1, Math.floor(period / 2));
    const root = Math.max(1, Math.floor(Math.sqrt(period)));
    const short = wma(values, half);
    const long = wma(values, period);
    const mixed = values.map((_, i) => (
      short[i] == null || long[i] == null ? null : 2 * short[i] - long[i]
    ));
    return wma(mixed, root);
  }

  function cmf(highs, lows, closes, volumes, period = 20) {
    const out = new Array(closes.length).fill(null);
    let flowSum = 0; let volumeSum = 0;
    for (let i = 0; i < closes.length; i += 1) {
      const high = highs[i]; const low = lows[i]; const close = closes[i];
      const volume = volumes[i];
      if (high == null || low == null || close == null || volume == null) continue;
      const range = high - low;
      const multiplier = range === 0 ? 0 : ((close - low) - (high - close)) / range;
      flowSum += multiplier * volume;
      volumeSum += volume;
      if (i >= period) {
        const oldHigh = highs[i - period]; const oldLow = lows[i - period];
        const oldClose = closes[i - period]; const oldVolume = volumes[i - period];
        if (oldHigh != null && oldLow != null && oldClose != null && oldVolume != null) {
          const oldRange = oldHigh - oldLow;
          const oldMultiplier = oldRange === 0 ? 0
            : ((oldClose - oldLow) - (oldHigh - oldClose)) / oldRange;
          flowSum -= oldMultiplier * oldVolume;
          volumeSum -= oldVolume;
        }
      }
      if (i >= period - 1) out[i] = volumeSum > 0 ? flowSum / volumeSum : null;
    }
    return out;
  }

  function cmfSeries(highs, lows, closes, volumes, length = 20, hmaLength = 9) {
    const flow = cmf(highs, lows, closes, volumes, length);
    return { cmf: flow, hma: hma(flow, hmaLength) };
  }

  function rma(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0 || values.length <= period) return out;
    const seed = values.slice(1, period + 1);
    if (seed.some((value) => value == null)) return out;
    let previous = seed.reduce((sum, value) => sum + value, 0) / period;
    out[period] = previous;
    for (let i = period + 1; i < values.length; i += 1) {
      if (values[i] == null) continue;
      previous = (previous * (period - 1) + values[i]) / period;
      out[i] = previous;
    }
    return out;
  }

  function pivot(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value == null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other == null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }

  function cmfDivergences(highs, lows, closes, volumes, dates,
                          length = 20, hmaLength = 9, atrLength = 14) {
    const hmaValues = hma(cmf(highs, lows, closes, volumes, length), hmaLength);
    const tr = closes.map((close, i) => {
      if (highs[i] == null || lows[i] == null || close == null) return null;
      if (i === 0) return highs[i] - lows[i];
      const previous = closes[i - 1];
      if (previous == null) return highs[i] - lows[i];
      return Math.max(highs[i] - lows[i], Math.abs(highs[i] - previous),
        Math.abs(lows[i] - previous));
    });
    const atr = rma(tr, atrLength);
    const out = [];
    let pivotsAll = [];
    let pivotsBelow = [];
    for (let i = 0; i < hmaValues.length; i += 1) {
      const value = pivot(hmaValues, i, 1, 1, "low");
      if (value == null) continue;
      const center = i - 1;
      const current = { d: dates[center], v: value, price: lows[center] };
      const pool = value < 0 ? pivotsBelow : pivotsAll;
      const reference = pool.length ? pool[pool.length - 1] : null;
      if (reference && atr[i] != null
          && current.v > reference.v
          && (reference.price - current.price) >= atr[i] * 0.2) {
        out.push({
          from: { d: reference.d, v: reference.v },
          to: { d: current.d, v: current.v },
        });
      }
      pivotsAll = [...pivotsAll, current];
      if (value < 0) pivotsBelow = [...pivotsBelow, current];
    }
    return out;
  }

  function smaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
      let sum = 0; let valid = true;
      for (let j = i - period + 1; j <= i; j += 1) {
        if (values[j] == null) { valid = false; break; }
        sum += values[j];
      }
      if (valid) out[i] = sum / period;
    }
    return out;
  }

  function rollingExtreme(values, period, kind) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
      let best = null;
      for (let j = i - period + 1; j <= i; j += 1) {
        if (values[j] == null) continue;
        best = best == null ? values[j]
          : kind === "high" ? Math.max(best, values[j]) : Math.min(best, values[j]);
      }
      out[i] = best;
    }
    return out;
  }

  function efvrSeries(opens, highs, lows, closes, volumes,
                      volLength = 20, atrLength = 14, bandLength = 20) {
    const volSma = sma(volumes, volLength);
    const tr = trueRange(highs, lows, closes);
    const atr = rma(tr, atrLength);
    const score = closes.map((_, i) => {
      const base = volSma[i]; const range = atr[i]; const trValue = tr[i];
      if (base == null || range == null || trValue == null || base <= 0) return null;
      const volBase = volumes[i] / Math.max(base, 1);
      const rangeBase = trValue / Math.max(range, 0.01);
      return volBase / Math.max(rangeBase, 0.01);
    });
    const mid = smaNullable(score, bandLength);
    const accumulation = new Array(closes.length).fill(false);
    const pocketPivot = new Array(closes.length).fill(false);
    let hold = 0;
    for (let i = 0; i < closes.length; i += 1) {
      let above = 0;
      for (let j = Math.max(0, i - 14); j <= i; j += 1) {
        if (score[j] != null && mid[j] != null && score[j] > mid[j]) above += 1;
      }
      hold = above >= 10 ? 21 : Math.max(hold - 1, 0);
      accumulation[i] = hold > 0;
      if (i >= 1) {
        let maxDown = 0;
        for (let j = Math.max(1, i - 10); j < i; j += 1) {
          if (closes[j] < closes[j - 1]) maxDown = Math.max(maxDown, volumes[j]);
        }
        pocketPivot[i] = closes[i] > closes[i - 1] && volumes[i] > maxDown;
      }
    }
    return {
      score,
      upper: rollingExtreme(score, bandLength, "high"),
      lower: rollingExtreme(score, bandLength, "low"),
      mid,
      accumulation,
      pocketPivot,
    };
  }

  function avwapSeries(opens, highs, lows, closes, volumes, dates,
                      anchor = "1y-high") {
    const center = new Array(closes.length).fill(null);
    const upper = new Array(closes.length).fill(null);
    const lower = new Array(closes.length).fill(null);
    if (!closes.length) return { center, upper, lower, anchorDate: null };
    const windows = {
      "1y-high": 252, "1y-low": 252, "6m-high": 126, "6m-low": 126,
      "3m-high": 63, "3m-low": 63,
    };
    let start = 0;
    if (anchor === "year") {
      const year = dates[dates.length - 1].slice(0, 4);
      start = Math.max(0, dates.findIndex((date) => date.startsWith(year)));
    } else if (anchor === "manual") {
      start = 0;
    } else if (anchor === "gap-up") {
      start = 0;
      for (let i = 1; i < closes.length; i += 1) {
        if (i < 30) continue;
        let sum = 0;
        for (let j = i - 30; j < i; j += 1) sum += volumes[j];
        const average = sum / 30;
        const zvr = average > 0 ? (volumes[i] / average) * 100 : 0;
        if (opens[i] / highs[i - 1] - 1 >= 0.04
            && closes[i] / closes[i - 1] - 1 >= 0.04
            && volumes[i] >= 1000000 && zvr >= 200) {
          start = i;
        }
      }
      if (start === 0) return { center, upper, lower, anchorDate: null };
      const gapLow = lows[start];
      for (let i = start + 1; i < closes.length; i += 1) {
        if (closes[i] <= gapLow) {
          return { center, upper, lower, anchorDate: null };
        }
      }
    } else {
      const window = windows[anchor] || 252;
      start = Math.max(0, closes.length - window);
      const useLow = anchor.endsWith("low");
      for (let i = start + 1; i < closes.length; i += 1) {
        if (useLow ? lows[i] < lows[start] : highs[i] > highs[start]) start = i;
      }
    }
    const ranges = closes.map((_, i) => highs[i] - lows[i]);
    const adr = smaNullable(ranges, 20);
    let pv = 0; let volume = 0;
    for (let i = start; i < closes.length; i += 1) {
      const price = (highs[i] + lows[i] + closes[i]) / 3;
      pv += price * volumes[i];
      volume += volumes[i];
      if (volume <= 0) continue;
      const value = pv / volume;
      center[i] = value;
      if (i > 0 && adr[i - 1] != null) {
        const width = value * (adr[i - 1] / 100) * 0.5;
        upper[i] = value + width;
        lower[i] = value - width;
      }
    }
    return { center, upper, lower, anchorDate: dates[start] };
  }

  function relativeStrengthLine(bars, spyBars, fromDate) {
    const spyByDate = new Map(spyBars.map((bar) => [bar[0], bar[5] ?? bar[4]]));
    let anchor = null;
    return bars.map((bar) => {
      if (bar[0] < fromDate) return null;
      const spy = spyByDate.get(bar[0]);
      const value = bar[5] ?? bar[4];
      if (!spy || !value) return null;
      const ratio = value / spy;
      if (anchor === null) anchor = ratio;
      return (ratio / anchor) * 100;
    });
  }

  // ATR Pullback with the same fixed defaults as the React chart module.
  function atrPullbackSeries(closes, highs, lows) {
    const atrLength = 5;
    const lookback = 50;
    const crawlThreshold = 0.5;
    const almostThreshold = 0.7;
    const crawlBars = 5;
    const bandPct = 15;
    const pullbackMinBars = 3;
    const atr = rmaNullable(trueRange(highs, lows, closes), atrLength);
    const average = smaNullable(atr, lookback);
    const upper = new Array(closes.length).fill(null);
    const lower = new Array(closes.length).fill(null);
    const crawlLine = new Array(closes.length).fill(null);
    const almostLine = new Array(closes.length).fill(null);
    const crawl = new Array(closes.length).fill(false);
    const almostCrawl = new Array(closes.length).fill(false);
    const pullback = new Array(closes.length).fill(false);
    const any = new Array(closes.length).fill(false);
    let crawlCounter = 0;
    let bandCounter = 0;
    let wasAbove = false;
    const band = bandPct / 100;
    for (let i = 0; i < closes.length; i += 1) {
      const value = atr[i];
      const mean = average[i];
      if (value == null || mean == null) continue;
      const crawlLevel = mean * crawlThreshold;
      const almostLevel = mean * almostThreshold;
      const bandUpper = mean * (1 + band);
      const bandLower = mean * (1 - band);
      crawlLine[i] = crawlLevel;
      almostLine[i] = almostLevel;
      upper[i] = bandUpper;
      lower[i] = bandLower;
      const lowVolatility = value <= crawlLevel;
      const almostHit = value <= almostLevel && !lowVolatility;
      crawlCounter = lowVolatility ? crawlCounter + 1 : 0;
      crawl[i] = crawlCounter >= crawlBars;
      almostCrawl[i] = almostHit;
      if (value > bandUpper) wasAbove = true;
      if (value < bandLower) wasAbove = false;
      const inside = value >= bandLower && value <= bandUpper;
      const cooling = wasAbove && inside;
      bandCounter = inside ? bandCounter + 1 : 0;
      pullback[i] = inside && bandCounter >= pullbackMinBars && cooling;
      any[i] = crawl[i] || almostCrawl[i] || pullback[i];
    }
    return { atr, average, upper, lower, crawlThreshold: crawlLine,
      almostCrawlThreshold: almostLine, crawl, almostCrawl, pullback, any };
  }

  function kstPivot(values, index, left, right, kind) {
    const center = index - right;
    if (center - left < 0 || center + right >= values.length) return null;
    const value = values[center];
    if (value == null) return null;
    for (let j = center - left; j <= center + right; j += 1) {
      if (j === center) continue;
      const other = values[j];
      if (other == null) return null;
      if (kind === "high" ? other >= value : other <= value) return null;
    }
    return value;
  }

  // Know Sure Thing with the fixed defaults used by the React chart pane.
  function kstSeries(closes) {
    const rocLengths = [10, 15, 20, 30];
    const smaLengths = [10, 10, 10, 15];
    const parts = rocLengths.map((length, index) => smaNullable(
      roc(closes, length), smaLengths[index]));
    const kst = new Array(closes.length).fill(null);
    for (let i = 0; i < closes.length; i += 1) {
      let total = 0; let valid = true;
      for (let j = 0; j < parts.length; j += 1) {
        const value = parts[j][i];
        if (value == null) { valid = false; break; }
        total += (j + 1) * value;
      }
      if (valid) kst[i] = total;
    }
    const signal = smaNullable(kst, 9);
    const hist = kst.map((value, i) => (
      value == null || signal[i] == null ? null : value - signal[i]
    ));
    const pivotHigh = new Array(closes.length).fill(null);
    const pivotLow = new Array(closes.length).fill(null);
    for (let i = 0; i < closes.length; i += 1) {
      pivotHigh[i] = kstPivot(hist, i, 3, 2, "high");
      pivotLow[i] = kstPivot(hist, i, 3, 2, "low");
    }
    const crossAboveSignal = new Array(closes.length).fill(false);
    const crossBelowSignal = new Array(closes.length).fill(false);
    const crossAboveZero = new Array(closes.length).fill(false);
    const crossBelowZero = new Array(closes.length).fill(false);
    for (let i = 1; i < closes.length; i += 1) {
      const previousKst = kst[i - 1];
      const currentKst = kst[i];
      const previousSignal = signal[i - 1];
      const currentSignal = signal[i];
      if (previousKst != null && currentKst != null
          && previousSignal != null && currentSignal != null) {
        crossAboveSignal[i] = previousKst <= previousSignal && currentKst > currentSignal;
        crossBelowSignal[i] = previousKst >= previousSignal && currentKst < currentSignal;
      }
      if (previousKst != null && currentKst != null) {
        crossAboveZero[i] = previousKst <= 0 && currentKst > 0;
        crossBelowZero[i] = previousKst >= 0 && currentKst < 0;
      }
    }
    return { kst, signal, hist, pivotHigh, pivotLow,
      crossAboveSignal, crossBelowSignal, crossAboveZero, crossBelowZero };
  }

  /** Pivot values back-filled onto the pivot bar, strict on both sides. */
  function lindaPivot(values, strength, kind) {
    const out = new Array(values.length).fill(null);
    for (let i = strength; i + strength < values.length; i += 1) {
      const value = values[i];
      if (value == null) continue;
      let ok = true;
      for (let j = i - strength; j <= i + strength; j += 1) {
        if (j === i) continue;
        const other = values[j];
        if (other == null
            || (kind === "high" ? other >= value : other <= value)) {
          ok = false;
          break;
        }
      }
      if (ok) out[i] = value;
    }
    return out;
  }

  /** Linda Raschke SMA MACD (3/10/16) from references/Linda MACD v3.txt. */
  function lindaMacd(values, options = {}) {
    const fastSma = smaNullable(values, options.fast ?? 3);
    const slowSma = smaNullable(values, options.slow ?? 10);
    const macd = values.map((_, i) => (
      fastSma[i] == null || slowSma[i] == null ? null : fastSma[i] - slowSma[i]
    ));
    const signal = smaNullable(macd, options.signal ?? 16);
    const hist = macd.map((value, i) => (
      value == null || signal[i] == null ? null : value - signal[i]
    ));
    // Markers sit on the pivot bar, matching the script's label placement.
    const signalPivotStrength = options.signalPivotStrength ?? 2;
    const macdPivotStrength = options.macdPivotStrength ?? 1;
    return {
      macd, signal, hist,
      signalPivotHigh: lindaPivot(signal, signalPivotStrength, "high"),
      signalPivotLow: lindaPivot(signal, signalPivotStrength, "low"),
      macdPivotHigh: lindaPivot(macd, macdPivotStrength, "high"),
      macdPivotLow: lindaPivot(macd, macdPivotStrength, "low"),
    };
  }

  window.ChartIndicators = {
    ema, emaNullable, rmaNullable, roc, rsi, stochastic, stochasticOscillator,
    dss, macd, lindaMacd,
    macdDivergences, macdWaveDivergences,
    sma, stdev, trueRange, relativeTimingCore, weis, zvr, zvrCategory,
    wma, alma, ravi, hma, cmf, cmfSeries, cmfDivergences, efvrSeries,
    avwapSeries, relativeStrengthLine, atrPullbackSeries,
    kstSeries,
  };
})();
