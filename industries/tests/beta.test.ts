import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBeta1y } from '../scripts/build-indexes.ts';
import type { Bar } from '../src/shared/types.ts';

function barsFromReturns(returns: number[]): Bar[] {
  let close = 100;
  return returns.map((r, i) => {
    close *= 1 + r;
    return {
      d: `d${String(i).padStart(3, '0')}`,
      o: close,
      h: close,
      l: close,
      c: close,
      a: close,
      v: 1_000_000,
    };
  });
}

const pattern = [0.01, -0.008, 0.012, -0.004, 0.006];
const benchReturns = Array.from({ length: 120 }, (_, i) => pattern[i % pattern.length]);

test('beta is 2x when stock returns are twice the benchmark', () => {
  const beta = computeBeta1y(
    barsFromReturns(benchReturns.map((r) => r * 2)),
    barsFromReturns(benchReturns),
  );
  assert.ok(beta !== null);
  assert.ok(Math.abs(beta - 2) < 1e-6, String(beta));
});

test('beta is negative for an inverse series', () => {
  const beta = computeBeta1y(
    barsFromReturns(benchReturns.map((r) => -r)),
    barsFromReturns(benchReturns),
  );
  assert.ok(beta !== null);
  assert.ok(Math.abs(beta + 1) < 1e-6, String(beta));
});

test('beta is null for insufficient history or a flat benchmark', () => {
  const flat = barsFromReturns(new Array(120).fill(0));
  assert.equal(computeBeta1y(barsFromReturns(benchReturns.slice(0, 20)),
    barsFromReturns(benchReturns)), null);
  assert.equal(computeBeta1y(barsFromReturns(benchReturns), flat), null);
  assert.equal(computeBeta1y(undefined, barsFromReturns(benchReturns)), null);
});
