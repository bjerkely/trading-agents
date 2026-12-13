import test from 'node:test';
import assert from 'node:assert/strict';
import { marketCap } from '../src/ui/format.ts';

test('market cap formatting', () => {
  assert.equal(marketCap(5_029_592_253_400), '$5.03T');
  assert.equal(marketCap(456_700_000_000), '$456.7B');
  assert.equal(marketCap(12_300_000), '$12.3M');
  assert.equal(marketCap(950_000), '$950K');
});

test('market cap falls back to an em dash', () => {
  assert.equal(marketCap(null), '—');
  assert.equal(marketCap(undefined), '—');
  assert.equal(marketCap(0), '—');
  assert.equal(marketCap(Number.NaN), '—');
});
