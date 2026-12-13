import test from 'node:test';
import assert from 'node:assert/strict';
import { markerSession } from '../src/shared/marker.ts';

const points = [
  { d: '2026-10-01' },
  { d: '2026-10-02' },
  { d: '2026-10-05' },
  { d: '2026-10-06' },
];

test('markerSession uses the exact session', () => {
  assert.equal(markerSession(points, '2026-10-02'), '2026-10-02');
});

test('markerSession snaps a non-session date to the next session', () => {
  assert.equal(markerSession(points, '2026-10-03'), '2026-10-05');
});

test('markerSession snaps to the previous session only without a next one', () => {
  assert.equal(markerSession(points, '2026-10-06T12:00:00Z'), '2026-10-06');
});

test('markerSession skips dates outside the visible range', () => {
  assert.equal(markerSession(points, '2026-09-30'), null);
  assert.equal(markerSession(points, '2026-10-07'), null);
});

test('markerSession defaults to the last bar without a date', () => {
  assert.equal(markerSession(points), '2026-10-06');
  assert.equal(markerSession(points, ''), '2026-10-06');
  assert.equal(markerSession([], '2026-10-02'), null);
});
