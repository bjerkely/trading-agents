import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inactiveStillCooling, isPermanentError, mergeQuoteBar, PermanentFetchError,
  parseStockanalysisQuote, resampleWeekly, symbolsBehind,
} from '../scripts/fetch-prices.ts';
import type { Bar } from '../src/shared/types.ts';

function bar(d: string, o: number, h: number, l: number, c: number, v: number): Bar {
  return { d, o, h, l, c, a: c, v };
}

test('resampleWeekly aggregates Monday-based weeks including a partial week', () => {
  const daily = [
    bar('2026-01-05', 10, 12, 9, 11, 100),
    bar('2026-01-06', 11, 13, 10, 12, 200),
    bar('2026-01-09', 12, 14, 11, 13, 300),
    bar('2026-01-12', 13, 15, 12, 14, 400),
    bar('2026-01-13', 14, 16, 13, 15, 500),
  ];
  const weekly = resampleWeekly(daily);
  assert.equal(weekly.length, 2);
  assert.deepEqual(weekly[0], {
    d: '2026-01-09', o: 10, h: 14, l: 9, c: 13, a: 13, v: 600,
  });
  // The current partial week is retained.
  assert.deepEqual(weekly[1], {
    d: '2026-01-13', o: 13, h: 16, l: 12, c: 15, a: 15, v: 900,
  });
});

test('resampleWeekly handles an empty input', () => {
  assert.deepEqual(resampleWeekly([]), []);
});

test('stockanalysis quote parser validates the latest session', () => {
  assert.deepEqual(parseStockanalysisQuote({
    data: {
      td: '2026-11-09', o: 741.95, h: 755.36, l: 741.03,
      p: 755.36, v: 29707579,
    },
  }), {
    d: '2026-11-09', o: 741.95, h: 755.36, l: 741.03,
    c: 755.36, v: 29707579,
  });
  assert.equal(parseStockanalysisQuote({ data: { td: 'bad' } }), null);
  assert.equal(parseStockanalysisQuote({
    data: { td: '2026-11-09', o: 10, h: 9, l: 11, p: 10, v: 1 },
  }), null);
});

test('symbolsBehind lists cached symbols older than the expected session', () => {
  const last = new Map([
    ['AAOI', '2026-11-11'],
    ['AAPL', '2026-11-12'],
    ['FIS', '2026-11-11'],
    ['GTLB', '2026-11-11'],
  ]);
  assert.deepEqual(symbolsBehind(last, '2026-11-12'), ['AAOI', 'FIS', 'GTLB']);
  assert.deepEqual(
    symbolsBehind(last, '2026-11-12', new Set(['FIS'])),
    ['AAOI', 'GTLB'],
  );
  assert.deepEqual(symbolsBehind(last, null), []);
});

test('latest quote appends or refreshes the benchmark bar', () => {
  const daily = [
    bar('2026-11-05', 100, 105, 99, 104, 1000),
    bar('2026-11-06', 104, 108, 102, 107, 1200),
  ];
  // Preserve the existing adjusted-close factor when appending.
  daily[1].a = 107 * 0.9;
  const appended = mergeQuoteBar(daily, {
    d: '2026-11-09', o: 107, h: 112, l: 106, c: 111, v: 1500,
  });
  const appendedBar = appended.at(-1)!;
  assert.equal(appendedBar.d, '2026-11-09');
  assert.equal(appendedBar.o, 107);
  assert.equal(appendedBar.h, 112);
  assert.equal(appendedBar.l, 106);
  assert.equal(appendedBar.c, 111);
  assert.equal(appendedBar.v, 1500);
  assert.ok(Math.abs(appendedBar.a - 111 * 0.9) < 1e-9);

  const refreshed = mergeQuoteBar(appended, {
    d: '2026-11-09', o: 107, h: 113, l: 106, c: 112, v: 1600,
  });
  assert.equal(refreshed.length, appended.length);
  const refreshedBar = refreshed.at(-1)!;
  assert.equal(refreshedBar.h, 113);
  assert.equal(refreshedBar.c, 112);
  assert.equal(refreshedBar.v, 1600);
  assert.ok(Math.abs(refreshedBar.a - 112 * 0.9) < 1e-9);

  const older = mergeQuoteBar(refreshed, {
    d: '2026-11-06', o: 1, h: 2, l: 1, c: 2, v: 1,
  });
  assert.equal(older, refreshed);
  assert.deepEqual(mergeQuoteBar([], {
    d: '2026-11-09', o: 1, h: 2, l: 1, c: 2, v: 1,
  }), []);
});

test('permanent provider errors are not retried', () => {
  for (const message of [
    'insufficient bars', 'insufficient history', 'empty payload',
    'not found', 'invalid ticker', 'Massive HTTP 404', 'HTTP 400',
  ]) {
    assert.equal(isPermanentError(new Error(message)), true, message);
  }
  assert.equal(isPermanentError(new PermanentFetchError('gone')), true);
  for (const message of [
    'fetch failed', 'HTTP 500', 'HTTP 429', 'HTTP 401', 'HTTP 403',
    'The operation was aborted',
  ]) {
    assert.equal(isPermanentError(new Error(message)), false, message);
  }
  assert.equal(isPermanentError('insufficient bars'), true);
  assert.equal(isPermanentError(null), false);
});

test('inactive cooldown expires after seven days', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  assert.equal(inactiveStillCooling(
    { at: '2026-11-29T00:00:00Z', reason: 'empty payload' }, now), true);
  assert.equal(inactiveStillCooling(
    { at: '2026-11-20T00:00:00Z', reason: 'empty payload' }, now), false);
  assert.equal(inactiveStillCooling(undefined, now), false);
  assert.equal(inactiveStillCooling({ at: '', reason: '' }, now), false);
  assert.equal(inactiveStillCooling({ at: 'not-a-date', reason: '' }, now), false);
  // A custom window shortens or extends the cooldown.
  assert.equal(inactiveStillCooling(
    { at: '2026-11-29T00:00:00Z', reason: '' }, now, 1), false);
});
