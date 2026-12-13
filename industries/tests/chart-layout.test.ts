import test from 'node:test';
import assert from 'node:assert/strict';
import { PANE_HEIGHT, chartLayout } from '../src/ui/chart-layout.ts';

test('chart layout reserves pane 1 for volume', () => {
  const withVolume = chartLayout({
    priceHeight: 380, volume: true, indicatorCount: 3,
  });
  assert.equal(withVolume.paneBase, 2);
  assert.equal(withVolume.paneCount, 4);
  assert.equal(withVolume.height, 380 + 4 * PANE_HEIGHT);

  const without = chartLayout({
    priceHeight: 380, volume: false, indicatorCount: 3,
  });
  assert.equal(without.paneBase, 1);
  assert.equal(without.paneCount, 3);
  assert.equal(without.height, 380 + 3 * PANE_HEIGHT);
});

test('chart layout ignores negative indicator counts', () => {
  const layout = chartLayout({
    priceHeight: 500, volume: false, indicatorCount: -2,
  });
  assert.equal(layout.paneCount, 0);
  assert.equal(layout.height, 500);
});

test('chart layout matches the viewer pane height', () => {
  assert.equal(PANE_HEIGHT, 92);
  const layout = chartLayout({
    priceHeight: 380, volume: true, indicatorCount: 0,
  });
  assert.equal(layout.height, 472);
});
