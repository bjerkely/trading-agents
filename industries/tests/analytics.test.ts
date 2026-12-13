import test from 'node:test';
import assert from 'node:assert/strict';
import { averageBeta } from '../src/shared/analytics.ts';

test('average beta ignores missing values', () => {
  assert.equal(averageBeta([1, 2, 3]), 2);
  assert.equal(averageBeta([1, null, 3]), 2);
  assert.equal(averageBeta([1, Number.NaN, 3]), 2);
});

test('average beta rounds to three decimals', () => {
  assert.equal(averageBeta([1.2345, 1.2346]), 1.235);
});

test('average beta is null without usable values', () => {
  assert.equal(averageBeta([]), null);
  assert.equal(averageBeta([null, Number.NaN]), null);
});
