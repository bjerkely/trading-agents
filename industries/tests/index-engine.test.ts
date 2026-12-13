import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, BASE_LEVEL } from '../src/shared/index-engine.ts';
import { changeOver, ytdChange, maxDrawdown } from '../src/shared/analytics.ts';
import type { Bar } from '../src/shared/types.ts';

/** Build ascending bars from [date, close] pairs; OHLC mirror the close. */
function bars(pairs: Array<[string, number]>): Bar[] {
  return pairs.map(([d, price]) => ({ d, o: price, h: price, l: price, c: price, a: price, v: 1_000 }));
}

const near = (a: number | null, b: number, eps = 1e-9) => {
  assert.ok(a !== null && Math.abs(a - b) < eps, `expected ${b}, got ${a}`);
};

test('level starts at 1000 on the base date', () => {
  const calendar = ['2025-01-30', '2025-01-31', '2025-02-03'];
  const r = buildIndex({
    symbols: ['A', 'B'],
    bars: new Map([
      ['A', bars([['2025-01-30', 100], ['2025-01-31', 100], ['2025-02-03', 100]])],
      ['B', bars([['2025-01-30', 50], ['2025-01-31', 50], ['2025-02-03', 50]])],
    ]),
    calendar,
    baseDate: '2025-01-30',
  });
  assert.equal(r.series[0].v, BASE_LEVEL);
});

test('equal weight averages constituent returns', () => {
  const calendar = ['2025-01-30', '2025-01-31', '2025-02-03'];
  const r = buildIndex({
    symbols: ['A', 'B'],
    bars: new Map([
      ['A', bars([['2025-01-30', 100], ['2025-01-31', 110], ['2025-02-03', 110]])],
      ['B', bars([['2025-01-30', 100], ['2025-01-31', 100], ['2025-02-03', 100]])],
    ]),
    calendar,
    baseDate: '2025-01-30',
  });
  // A +10%, B flat -> +5% on the index.
  near(r.series[1].v, 1050);
  near(r.series[1].v / r.series[0].v - 1, 0.05);
});

test('rebalance keeps the level continuous and resets equal weights', () => {
  const calendar = ['2025-01-30', '2025-01-31', '2025-02-03', '2025-02-04'];
  const r = buildIndex({
    symbols: ['A', 'B'],
    bars: new Map([
      ['A', bars([['2025-01-30', 100], ['2025-01-31', 110], ['2025-02-03', 121], ['2025-02-04', 121]])],
      ['B', bars([['2025-01-30', 100], ['2025-01-31', 100], ['2025-02-03', 100], ['2025-02-04', 100]])],
    ]),
    calendar,
    baseDate: '2025-01-30',
  });
  // 2025-01-31 is a month end -> rebalance at that close with I = 1050.
  near(r.series[1].v, 1050);
  assert.ok(r.rebalances.includes('2025-01-31'));
  // After rebalancing to 50/50, A +10% and B flat -> index +5%.
  near(r.series[2].v, 1050 * 1.05);
});

test('a late IPO joins at the next rebalance and never rewrites history', () => {
  const calendar = ['2025-01-30', '2025-01-31', '2025-02-03', '2025-02-27', '2025-02-28', '2025-03-03'];
  const r = buildIndex({
    symbols: ['A', 'B', 'NEW'],
    bars: new Map([
      ['A', bars([['2025-01-30', 100], ['2025-01-31', 100], ['2025-02-03', 100], ['2025-02-27', 100], ['2025-02-28', 100], ['2025-03-03', 100]])],
      ['B', bars([['2025-01-30', 100], ['2025-01-31', 100], ['2025-02-03', 100], ['2025-02-27', 100], ['2025-02-28', 100], ['2025-03-03', 100]])],
      // NEW starts trading mid-month at an absurd price: it must not move the level yet.
      ['NEW', bars([['2025-02-27', 10_000], ['2025-02-28', 10_000], ['2025-03-03', 10_000]])],
    ]),
    calendar,
    baseDate: '2025-01-30',
  });
  const before = r.series.find((p) => p.d === '2025-02-27')!;
  near(before.v, 1000);
  assert.equal(r.shares.has('NEW'), true, 'NEW should be a member after the February rebalance');
  assert.equal(r.shares.size, 3);
  const after = r.series.find((p) => p.d === '2025-02-28')!;
  near(after.v, 1000); // equal-weight rebalance at the same level
});

test('missing bars are forward-filled instead of dropping the level', () => {
  const calendar = ['2025-01-30', '2025-01-31', '2025-02-03'];
  const r = buildIndex({
    symbols: ['A', 'B'],
    bars: new Map([
      ['A', bars([['2025-01-30', 100], ['2025-01-31', 110], ['2025-02-03', 110]])],
      ['B', bars([['2025-01-30', 100], ['2025-02-03', 100]])], // halted on 01-31
    ]),
    calendar,
    baseDate: '2025-01-30',
  });
  near(r.series[1].v, 1050);
});

test('YTD and drawdown helpers behave', () => {
  const series = [
    { d: '2025-12-30', v: 100, o: 0, h: 0, l: 0 },
    { d: '2025-12-31', v: 100, o: 0, h: 0, l: 0 },
    { d: '2026-01-02', v: 110, o: 0, h: 0, l: 0 },
    { d: '2026-01-05', v: 88, o: 0, h: 0, l: 0 },
  ];
  near(ytdChange(series), 88 / 100 - 1);
  near(maxDrawdown(series), 88 / 110 - 1);
});

test('a 252-session lookback clamps to the first published point', () => {
  // 252 points: index 0 is the display base, index 251 the last session.
  const series = Array.from({ length: 252 }, (_, i) => ({
    d: `2026-01-${String(i + 1).padStart(2, '0')}`,
    v: 100 + i,
    o: 0,
    h: 0,
    l: 0,
  }));
  // changeOver(252) must compare against index 0, never a warm-up point.
  near(changeOver(series, 252), 351 / 100 - 1);
  near(changeOver(series, 1), 351 / 350 - 1);
});
