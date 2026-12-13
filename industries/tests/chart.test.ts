import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKst, buildZvr, detailAsOf, histogramAcceleration, recordAsOf } from '../src/ui/chart.ts';
import type {
  CompactPoint,
  IndexDetail,
  IndexRecord,
  IndexStats,
  SignalBreadth,
} from '../src/shared/types.ts';

const STATS: IndexStats = {
  chg1d: null,
  chg1w: null,
  chg1m: null,
  chg3m: null,
  chg6m: null,
  ytd: null,
  chg1y: null,
  chgSinceBase: null,
  vol1y: null,
  maxDrawdown: null,
  breadth: 0.5,
  avgBeta: 1.2,
};

const SERIES: CompactPoint[] = Array.from({ length: 10 }, (_, i) => {
  const day = `2025-01-${String(i + 1).padStart(2, '0')}`;
  const value = 100 + i;
  return [day, value, value, value + 1, value - 1];
});

const RECORD: IndexRecord = {
  id: 't-test',
  ticker: 'T-TEST',
  name: 'Test',
  section: 'Test',
  sector: 'Technology',
  count: 1,
  series: SERIES,
  stats: STATS,
  signalBreadth: {} as SignalBreadth,
  inceptionDate: '2025-01-01',
  displayFrom: '2025-01-01',
};

const DETAIL: IndexDetail = {
  ...RECORD,
  baseDate: '2025-01-01',
  lastDate: '2025-01-10',
  constituents: [],
};

test('recordAsOf truncates at the last session on or before the date', () => {
  const scoped = recordAsOf(RECORD, '2025-01-05');
  assert.ok(scoped);
  assert.equal(scoped.series.length, 5);
  assert.equal(scoped.series.at(-1)?.[0], '2025-01-05');
  assert.equal(scoped.signalBreadth, undefined);
});

test('recordAsOf truncates the volume series in lockstep', () => {
  const withVolume: IndexRecord = {
    ...RECORD,
    volumeSeries: SERIES.map(([d], i) => [d, 100 + i]),
  };
  const scoped = recordAsOf(withVolume, '2025-01-05');
  assert.ok(scoped);
  assert.equal(scoped.volumeSeries?.length, 5);
  assert.equal(scoped.volumeSeries?.at(-1)?.[0], '2025-01-05');
});

test('buildZvr requires aggregate volume and excludes the current session', () => {
  assert.equal(buildZvr(RECORD, '3M'), null);

  const volumes = SERIES.map(([d], i) => [d, i === 2 ? 200 : 100] as [string, number]);
  const withVolume: IndexRecord = { ...RECORD, volumeSeries: volumes };
  const data = buildZvr(withVolume, '3M');
  assert.ok(data);
  assert.equal(data.points.length, SERIES.length - 1);
  assert.equal(data.points[0].d, '2025-01-02');
  assert.equal(data.points[0].v, 100);
  assert.equal(data.points[0].category, 'normal');
  assert.equal(data.points[1].v, 200);
  assert.equal(data.points[1].category, 'extreme');
});

test('recordAsOf keeps the latest record and rejects dates before history', () => {
  assert.equal(recordAsOf(RECORD, '2025-01-10'), RECORD);
  assert.equal(recordAsOf(RECORD, '2025-02-01'), RECORD);
  assert.equal(recordAsOf(RECORD, '2024-12-31'), null);
});

test('detailAsOf truncates, recomputes stats and clears breadth', () => {
  const scoped = detailAsOf(DETAIL, '2025-01-05');
  assert.ok(scoped);
  assert.equal(scoped.lastDate, '2025-01-05');
  assert.equal(scoped.series.length, 5);
  assert.equal(scoped.stats.breadth, null);
  assert.equal(scoped.signalBreadth, undefined);
  assert.ok(Math.abs((scoped.stats.chg1d as number) - (104 / 103 - 1)) < 1e-12);
  assert.ok(Math.abs((scoped.stats.chg1w as number) - (104 / 100 - 1)) < 1e-12);
  assert.equal(scoped.stats.maxDrawdown, 0);
});

test('detailAsOf leaves the latest detail untouched', () => {
  assert.equal(detailAsOf(DETAIL, '2025-01-10'), DETAIL);
  assert.equal(detailAsOf(DETAIL, '2025-02-01'), DETAIL);
});

test('positive histogram: rising accelerates, falling decelerates', () => {
  assert.equal(histogramAcceleration(1, 2), 'accelerating');
  assert.equal(histogramAcceleration(2, 1), 'decelerating');
  assert.equal(histogramAcceleration(1, 1), 'flat');
});

test('negative histogram: falling accelerates, rising decelerates', () => {
  assert.equal(histogramAcceleration(-1, -2), 'accelerating');
  assert.equal(histogramAcceleration(-2, -1), 'decelerating');
  assert.equal(histogramAcceleration(null, -2), 'flat');
});

test('first bar or unchanged value is flat', () => {
  assert.equal(histogramAcceleration(null, 3), 'flat');
  assert.equal(histogramAcceleration(0, 0), 'flat');
});


test('buildKst exposes histogram acceleration and deceleration', () => {
  const series: CompactPoint[] = Array.from({ length: 220 }, (_, i) => {
    const value = 100 + Math.sin(i / 5) * 12 + i * 0.05;
    return [`2026-${String(i + 1).padStart(3, '0')}`, value, value, value + 1, value - 1];
  });
  const record: IndexRecord = {
    ...RECORD,
    series,
    inceptionDate: '2026-001',
    displayFrom: '2026-001',
  };
  const data = buildKst(record, '1Y');
  assert.ok(data);
  assert.ok(data.hist.some((point) => point.v > 0));
  assert.ok(data.hist.some((point) => point.v < 0));
  assert.ok(data.hist.some((point) => point.accel === 'accelerating'));
  assert.ok(data.hist.some((point) => point.accel === 'decelerating'));
  assert.ok(data.hist.some((point) => point.v > 0 && point.accel === 'accelerating'));
  assert.ok(data.hist.some((point) => point.v < 0 && point.accel === 'decelerating'));
});
