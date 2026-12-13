import test from 'node:test';
import assert from 'node:assert/strict';
import { tradingViewUrl } from '../src/ui/links.ts';

test('builds a TradingView chart URL from a bare symbol', () => {
  assert.equal(tradingViewUrl('AAPL'), 'https://www.tradingview.com/chart/?symbol=AAPL');
  assert.equal(tradingViewUrl('SEMI'), 'https://www.tradingview.com/chart/?symbol=SEMI');
});

test('does not add an exchange prefix', () => {
  assert.ok(!tradingViewUrl('IBM').includes('NYSE'));
  assert.ok(!tradingViewUrl('AAPL').includes('%3A'));
});

test('encodes symbols that are not plain alphanumerics', () => {
  assert.equal(tradingViewUrl('BRK.B'), 'https://www.tradingview.com/chart/?symbol=BRK.B');
  assert.equal(tradingViewUrl('A B'), 'https://www.tradingview.com/chart/?symbol=A%20B');
});
