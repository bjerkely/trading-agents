import test from 'node:test';
import assert from 'node:assert/strict';
import { chartLabelLists } from '../src/shared/watchlist-label-filter.ts';

const lists = [
  { slot: 1, name: 'Default', color: '#111', deletable: false, symbols: [] },
  { slot: 2, name: 'Growth', color: '#222', deletable: true, symbols: ['AAPL'] },
  { slot: 3, name: 'Unrelated', color: '#333', deletable: true, symbols: ['MSFT'] },
  { slot: 4, name: 'Shared', color: '#444', deletable: true, readOnly: true, symbols: ['AAPL'] },
  { slot: -1, name: 'Tracked', color: '#555', deletable: false, system: true, symbols: ['AAPL'] },
];

test('chart labels offer defaults plus lists the symbol belongs to', () => {
  const names = chartLabelLists(lists, 'AAPL').map((list) => list.name);
  assert.deepEqual(names, ['Default', 'Growth', 'Shared']);
});

test('chart labels always offer the protected defaults', () => {
  const names = chartLabelLists(lists, 'NVDA').map((list) => list.name);
  assert.deepEqual(names, ['Default']);
});

test('chart labels exclude computed lists and normalise the symbol', () => {
  const names = chartLabelLists(lists, ' aapl ').map((list) => list.name);
  assert.deepEqual(names, ['Default', 'Growth', 'Shared']);
  assert.deepEqual(chartLabelLists(lists, ''), []);
  assert.deepEqual(chartLabelLists(null, 'AAPL'), []);
});
