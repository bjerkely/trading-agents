import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompactPoint, IndexRecord } from '../src/shared/types.ts';
import { scanRt } from '../src/ui/rt.ts';
import { scanDss, scanMacd, scanRoc } from '../src/ui/signals.ts';

function record(values: number[]): IndexRecord {
  const start = Date.UTC(2024, 0, 1);
  const series: CompactPoint[] = values.map((value, i) => {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    return [day, value, value, value + 1, value - 1];
  });
  return {
    id: 'T-TEST',
    ticker: 'T-TEST',
    name: 'Test Industry',
    section: 'Biotechnology',
    sector: 'Healthcare',
    count: 10,
    series,
    stats: {
      chg1d: null, chg1w: null, chg1m: null, chg3m: null,
      chg6m: null, ytd: null, chg1y: null, chgSinceBase: null,
      vol1y: null, maxDrawdown: null, breadth: null, avgBeta: null,
    },
    inceptionDate: series[0][0],
    displayFrom: series[0][0],
  };
}

test('signal scans handle a flat series without spurious crosses', () => {
  const flat = record(new Array(520).fill(1000));
  const rt = scanRt([flat]);
  assert.equal(rt.length, 1);
  assert.equal(rt[0].cross, null);
  assert.ok(
    rt[0].squeeze === null || (rt[0].squeeze >= 0 && rt[0].squeeze <= 3),
  );

  const macd = scanMacd([flat]);
  assert.equal(macd.length, 1);
  assert.equal(macd[0].cross, null);
  assert.equal(macd[0].hist, 0);
  assert.equal(macd[0].accel, 'flat');

  const roc = scanRoc([flat]);
  assert.equal(roc.length, 1);
  assert.equal(roc[0].rsiRoc, 50);
  assert.equal(roc[0].roc, 0);

});

test('signal scans return finite states for a trending series', () => {
  const values = Array.from({ length: 520 }, (_, i) =>
    1000 + i * 1.5 + Math.sin(i / 9) * 40,
  );
  const trend = record(values);

  const [rt] = scanRt([trend]);
  assert.ok(Number.isFinite(rt.rt));
  assert.ok(Number.isFinite(rt.short));
  assert.ok(Number.isFinite(rt.long));

  const [macd] = scanMacd([trend]);
  assert.ok(Number.isFinite(macd.value));
  assert.ok(Number.isFinite(macd.signal));
  assert.ok(Number.isFinite(macd.hist));
  assert.ok(['accelerating', 'decelerating', 'flat'].includes(macd.accel));

  const [dss] = scanDss([trend]);
  assert.ok(Number.isFinite(dss.dss));
  assert.ok(Number.isFinite(dss.trigger));

  const [roc] = scanRoc([trend]);
  assert.ok(Number.isFinite(roc.rsiRoc));
  assert.ok(roc.rsiRoc >= 0 && roc.rsiRoc <= 100);
  assert.ok(Number.isFinite(roc.roc));
});
