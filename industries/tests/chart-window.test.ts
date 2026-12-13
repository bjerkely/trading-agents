import test from 'node:test';
import assert from 'node:assert/strict';
import { chartWindowForIndex } from '../src/ui/chart-window.ts';

test('chart window jumps to the page containing a ticker', () => {
  assert.deepEqual(chartWindowForIndex(0, 24, 300), { start: 0, end: 24 });
  assert.deepEqual(chartWindowForIndex(23, 24, 300), { start: 0, end: 24 });
  assert.deepEqual(chartWindowForIndex(24, 24, 300), { start: 24, end: 48 });
  assert.deepEqual(chartWindowForIndex(299, 24, 300), { start: 288, end: 300 });
  assert.deepEqual(chartWindowForIndex(5, 24, 12), { start: 0, end: 12 });
  assert.deepEqual(chartWindowForIndex(0, 24, 0), { start: 0, end: 0 });
});
