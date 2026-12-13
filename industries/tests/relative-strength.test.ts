import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rankRelativeStrength,
  relativeStrengthLine,
  relativeStrengthScore,
} from '../src/shared/relative-strength.ts';
import type { Bar } from '../src/shared/types.ts';

function bars(values: number[]): Bar[] {
  return values.map((value, index) => ({
    d: `2025-01-${String(index + 1).padStart(2, '0')}`,
    o: value,
    h: value,
    l: value,
    c: value,
    a: value,
    v: 1_000,
  }));
}

test('relative strength score is 100 when the stock matches the benchmark', () => {
  assert.equal(relativeStrengthScore(bars([100, 200]), bars([50, 100])), 100);
});

test('relative strength score scales with relative performance', () => {
  const up = relativeStrengthScore(bars([100, 300]), bars([50, 100]));
  const down = relativeStrengthScore(bars([100, 150]), bars([50, 100]));
  assert.ok(up !== null && Math.abs(up - 150) < 1e-9);
  assert.ok(down !== null && Math.abs(down - 75) < 1e-9);
});

test('relative strength rating spans 1 to 99 by percentile', () => {
  const ratings = rankRelativeStrength(new Map([
    ['A', 10],
    ['B', 20],
    ['C', 30],
  ]));
  assert.equal(ratings.get('A'), 1);
  assert.equal(ratings.get('B'), 50);
  assert.equal(ratings.get('C'), 99);
  assert.equal(rankRelativeStrength(new Map([['A', 10]])).get('A'), 50);
});

test('relative strength line normalizes the index/benchmark ratio to 100', () => {
  const series = [
    { d: '2025-01-01', v: 1000 },
    { d: '2025-01-02', v: 1100 },
    { d: '2025-01-03', v: 1210 },
  ];
  const benchmark = bars([100, 100, 110]);
  assert.deepEqual(relativeStrengthLine(series, benchmark, '2025-01-01'), [
    ['2025-01-01', 100],
    ['2025-01-02', 110],
    ['2025-01-03', 110],
  ]);
});
