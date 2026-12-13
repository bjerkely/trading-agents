import test from 'node:test';
import assert from 'node:assert/strict';
import {
  screenWatchAdds, type ScreenWatchlistLike,
} from '../src/shared/screen-watchlist.ts';

test('only screen-source watchlists produce marker dates', () => {
  const lists: ScreenWatchlistLike[] = [
    {
      source: 'screen', name: 'Screen A', color: '#f00',
      symbols: ['NVDA'], addedOn: { NVDA: '2026-11-09' },
    },
    {
      source: 'user', name: 'Normal', color: '#0f0',
      symbols: ['NVDA'], addedOn: { NVDA: '2026-11-08' },
    },
    {
      source: 'screen', name: 'Screen B', color: '#00f',
      symbols: ['AMD'], addedOn: { AMD: '2026-11-10' },
    },
  ];
  assert.deepEqual(screenWatchAdds('nvda', lists), [{
    date: '2026-11-09', color: '#f00', name: 'Screen A',
  }]);
  assert.deepEqual(screenWatchAdds('MSFT', lists), []);
  assert.deepEqual(screenWatchAdds('NVDA', null), []);
});

test('screen watch markers ignore missing or malformed addition dates', () => {
  assert.deepEqual(screenWatchAdds('NVDA', [{
    source: 'screen', color: '#f00', name: 'Screen',
    symbols: ['NVDA'], addedOn: {},
  }]), []);
  assert.deepEqual(screenWatchAdds('NVDA', [{
    source: 'screen', color: '#f00', name: 'Screen',
    symbols: ['NVDA'], addedOn: { NVDA: 'not-a-date' },
  }]), []);
});
