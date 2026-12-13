import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GUPPY_LONG_PERIODS,
  GUPPY_SHORT_PERIODS,
  DSS_SPEC,
  GUPPY_SPECS,
  MACD_SPEC,
  RT_SPEC,
  TRIO_SPECS,
  alma,
  average,
  dss,
  ema,
  macd,
  obv,
  ravi,
  relativeTimingCore,
  rmaNullable,
  roc,
  rsi,
  sma,
  specsFor,
  stochastic,
} from '../src/shared/indicators.ts';

const closeTo = (actual: number | null, expected: number, eps = 1e-9) => {
  assert.ok(actual !== null && Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`);
};

test('SMA has a warm-up prefix and averages the window', () => {
  const values = [1, 2, 3, 4, 5, 6];
  const out = sma(values, 3);
  assert.equal(out.length, values.length);
  assert.deepEqual(out.slice(0, 2), [null, null]);
  closeTo(out[2], 2);
  closeTo(out[3], 3);
  closeTo(out[5], 5);
});

test('SMA of a constant series equals the constant after warm-up', () => {
  const out = sma(new Array(20).fill(42), 10);
  assert.equal(out[8], null);
  closeTo(out[9], 42);
  closeTo(out[19], 42);
});

test('EMA seeds with the SMA then applies 2/(n+1) smoothing', () => {
  const values = [1, 2, 3, 4, 5];
  const out = ema(values, 3);
  assert.deepEqual(out.slice(0, 2), [null, null]);
  closeTo(out[2], 2); // seed = mean(1,2,3)
  closeTo(out[3], 4 * 0.5 + 2 * 0.5); // 3
  closeTo(out[4], 5 * 0.5 + 3 * 0.5); // 4
});

test('EMA handles series shorter than the period', () => {
  assert.deepEqual(ema([1, 2], 5), [null, null]);
});

test('the trio is 10/21/55 SMA', () => {
  assert.deepEqual(
    TRIO_SPECS.map((s) => [s.period, s.kind]),
    [
      [10, 'sma'],
      [21, 'sma'],
      [55, 'sma'],
    ],
  );
});

test('Guppy is 12 EMAs: 3/5/8/10/12/15 and 30/35/40/45/50/60', () => {
  assert.equal(GUPPY_SPECS.length, 12);
  assert.deepEqual(
    GUPPY_SPECS.filter((s) => s.band === 'short').map((s) => s.period),
    GUPPY_SHORT_PERIODS,
  );
  assert.deepEqual(
    GUPPY_SPECS.filter((s) => s.band === 'long').map((s) => s.period),
    GUPPY_LONG_PERIODS,
  );
  assert.ok(GUPPY_SPECS.every((s) => s.kind === 'ema'));
  assert.equal(new Set(GUPPY_SPECS.map((s) => s.key)).size, 12);
});

test('specsFor maps modes, and off yields nothing', () => {
  assert.equal(specsFor('trio').length, 3);
  assert.equal(specsFor('guppy').length, 12);
  assert.equal(specsFor('off').length, 0);
});

test('MACD line is EMA(fast) - EMA(slow) with the documented warm-up', () => {
  const values = Array.from({ length: 120 }, (_, i) => 100 + i * 0.4 + Math.sin(i / 5) * 4);
  const { macd: line, signal, hist } = macd(values);
  const fast = ema(values, MACD_SPEC.fast);
  const slow = ema(values, MACD_SPEC.slow);

  assert.equal(line.length, values.length);
  for (let i = 0; i < values.length; i += 1) {
    if (fast[i] === null || slow[i] === null) {
      assert.equal(line[i], null);
    } else {
      closeTo(line[i], (fast[i] as number) - (slow[i] as number));
    }
  }
  // signal starts after slow-1 + signal-1 = 33
  assert.equal(signal[32], null);
  assert.ok(signal[33] !== null);
  for (let i = 33; i < values.length; i += 1) {
    closeTo(hist[i], (line[i] as number) - (signal[i] as number));
  }
});

test('MACD of a flat series is zero after warm-up', () => {
  const { macd: line, signal, hist } = macd(new Array(80).fill(100));
  assert.ok(line.slice(25).every((v) => v === 0));
  assert.ok(signal.slice(33).every((v) => v === 0));
  assert.ok(hist.slice(33).every((v) => v === 0));
});

test('stochastic is bounded, warms up, and ignores zero-range windows', () => {
  const closes = [10, 11, 12, 11, 13, 12, 14];
  const highs = [11, 12, 13, 12, 14, 13, 15];
  const lows = [9, 10, 11, 10, 12, 11, 13];
  const stoch = stochastic(closes, highs, lows, 3);
  assert.equal(stoch[0], null);
  assert.equal(stoch[1], null);
  assert.ok(stoch[2] !== null);
  assert.ok(stoch.filter((v) => v !== null).every((v) => v! >= 0 && v! <= 100));

  const flat = stochastic([5, 5, 5], [5, 5, 5], [5, 5, 5], 3);
  assert.deepEqual(flat, [null, null, null]);
});

test('DSS warms up, stays 0–100, and the trigger lags the DSS line', () => {
  const closes = Array.from({ length: 120 }, (_, i) =>
    100 + Math.sin(i / 4) * 5 + i * 0.1);
  const highs = closes.map((v) => v + 1);
  const lows = closes.map((v) => v - 1);
  const { dss: line, trigger } = dss(closes, highs, lows);

  assert.equal(line.length, closes.length);
  assert.equal(trigger.length, closes.length);
  // 10-bar stoch -> 9 EMA -> 10-bar stoch -> 9 EMA
  const firstDss = (DSS_SPEC.pds - 1) * 2 + (DSS_SPEC.emaLength - 1) * 2;
  assert.equal(line[firstDss - 1], null);
  assert.ok(line[firstDss] !== null);
  assert.equal(trigger[firstDss + DSS_SPEC.triggerLength - 2], null);
  assert.ok(trigger[firstDss + DSS_SPEC.triggerLength - 1] !== null);
  assert.ok(line.filter((v) => v !== null).every((v) => v! >= 0 && v! <= 100));
  assert.ok(trigger.filter((v) => v !== null).every((v) => v! >= 0 && v! <= 100));
});

test('ROC has the expected warm-up and percent change', () => {
  const out = roc([100, 110, 121], 1);
  assert.equal(out[0], null);
  closeTo(out[1], 10);
  closeTo(out[2], 10);
  assert.deepEqual(roc([100, 110], 0), [null, null]);
});

test('Relative Timing Core centers flat momentum at 1 and stays 0–2', () => {
  const closes = new Array(80).fill(100);
  const { rt, short, long, squeeze, pullback, extreme } = relativeTimingCore(
    closes, closes, closes);
  const values = rt.filter((v) => v !== null) as number[];
  assert.ok(values.length > 0);
  assert.ok(values.every((v) => Math.abs(v - 1) < 1e-9));
  assert.ok(short.filter((v) => v !== null).every((v) => Math.abs(v!) < 1e-9));
  assert.ok(long.filter((v) => v !== null).every((v) => Math.abs(v!) < 1e-9));
  assert.ok(squeeze.every((v) => v === null || (v >= 0 && v <= 3)));
  assert.equal(pullback.length, closes.length);
  assert.equal(extreme.length, closes.length);
  assert.ok(pullback.every((v) => v === null || typeof v === 'boolean'));
  assert.ok(extreme.every((v) => v === null || typeof v === 'boolean'));
  assert.equal(RT_SPEC.shortRoc.length, 3);
  assert.equal(RT_SPEC.longRoc.length, 3);

  const noisy = Array.from({ length: 120 }, (_, i) =>
    100 + Math.sin(i / 3) * 8 + i * 0.2);
  const out = relativeTimingCore(noisy, noisy.map((v) => v + 1), noisy.map((v) => v - 1));
  assert.ok(out.rt.filter((v) => v !== null).every((v) => v! >= 0 && v! <= 2));
  assert.ok(out.short.filter((v) => v !== null).every((v) => Number.isFinite(v)));
  assert.ok(out.long.filter((v) => v !== null).every((v) => Number.isFinite(v)));
});

test('average dispatches on kind and never returns NaN', () => {
  const values = Array.from({ length: 80 }, (_, i) => 100 + i);
  for (const spec of [...TRIO_SPECS, ...GUPPY_SPECS]) {
    const out = average(values, spec);
    assert.equal(out.length, values.length);
    assert.ok(out.slice(0, spec.period - 1).every((v) => v === null));
    assert.ok(out.slice(spec.period - 1).every((v) => v !== null && Number.isFinite(v)));
  }
});

test('Wilder RMA seeds with the SMA then smooths', () => {
  const out = rmaNullable([1, 2, 3, 4, 5, 6], 3);
  assert.deepEqual(out.slice(0, 2), [null, null]);
  assert.ok(Math.abs((out[2] as number) - 2) < 1e-9);
  assert.ok(Math.abs((out[3] as number) - (2 + (4 - 2) / 3)) < 1e-9);
  assert.ok(Math.abs((out[4] as number) - (out[3] as number + (5 - (out[3] as number)) / 3)) < 1e-9);
});

test('RSI is 100 for pure gains, 0 for pure losses, 50 when flat', () => {
  const up = Array.from({ length: 20 }, (_, i) => 100 + i);
  const down = Array.from({ length: 20 }, (_, i) => 100 - i);
  const flat = new Array(20).fill(100);
  assert.equal(rsi(up, 3).at(-1), 100);
  assert.equal(rsi(down, 3).at(-1), 0);
  assert.equal(rsi(flat, 3).at(-1), 50);
});

test('RSI handles the nullable ROC warm-up', () => {
  const values = [null, 1, 2, 3, 4, 5];
  const out = rsi(values, 3);
  assert.equal(out[0], null);
  assert.equal(out[1], null);
  assert.ok(out.slice(3).every((v) => v === null || (v >= 0 && v <= 100)));
  assert.equal(out.at(-1), 100);
});

test('OBV adds volume on up closes and subtracts it on down closes', () => {
  const out = obv([1, 2, 1, 2, 2], [10, 20, 30, 40, 50]);
  assert.deepEqual(out, [0, 20, -10, 30, 30]);
});

test('ALMA weights the window oldest -> newest', () => {
  const linear = Array.from({ length: 30 }, (_, i) => i + 1);
  const out = alma(linear, 21, 0.85, 6);
  assert.equal(out[19], null);
  closeTo(out[20], 16.994410494062343);
  closeTo(out[29], 25.994410494062343);
});

test('RAVI is RSI of ALMA and clamps to 0..100', () => {
  const rising = Array.from({ length: 140 }, (_, i) => 100 + i);
  const up = ravi(rising);
  assert.equal(up[40], null);
  assert.equal(up[41], 100);
  assert.equal(up[139], 100);

  const falling = Array.from({ length: 140 }, (_, i) => 300 - i);
  assert.equal(ravi(falling)[41], 0);

  const flat = new Array(140).fill(100);
  assert.equal(ravi(flat)[41], 50);
});
