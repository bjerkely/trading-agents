import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_INDEX_CONSTITUENTS,
  isSignalIndex,
  isVisibleIndex,
} from '../src/shared/index-filter.ts';

test('indexes with fewer than three constituents are hidden', () => {
  assert.equal(MIN_INDEX_CONSTITUENTS, 3);
  assert.equal(isVisibleIndex({ count: 1 }), false);
  assert.equal(isVisibleIndex({ count: 2 }), false);
  assert.equal(isVisibleIndex({ count: 3 }), true);
  assert.equal(isVisibleIndex({ count: 40 }), true);
});

test('signals exclude tiny indexes and sector aggregates', () => {
  assert.equal(isSignalIndex({ count: 3, section: 'Technology' }), true);
  assert.equal(isSignalIndex({ count: 2, section: 'Technology' }), false);
  assert.equal(isSignalIndex({ count: 500, section: '' }), false);
});
