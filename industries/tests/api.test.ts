import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSymbolBarsCache, getSymbolBars } from '../src/ui/api.ts';

test('clearing the symbol-bar cache forces a fresh OHLCV request', async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  clearSymbolBarsCache();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({
      symbol: 'NVDA',
      bars: [['2026-11-09', 100, 101, 99, 100, 100, 1000]],
      weekly: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await getSymbolBars('NVDA');
    await getSymbolBars('NVDA');
    assert.equal(calls.length, 1);
    clearSymbolBarsCache();
    await getSymbolBars('NVDA');
    assert.equal(calls.length, 2);
    assert.match(calls[0], /\/symbol\/NVDA$/);
  } finally {
    globalThis.fetch = original;
    clearSymbolBarsCache();
  }
});

test('symbol-bar fetches are limited to six concurrent requests', async () => {
  const original = globalThis.fetch;
  clearSymbolBarsCache();
  let active = 0;
  let maxActive = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    const symbol = String(input).split('/').pop() || 'X';
    return new Response(JSON.stringify({
      symbol,
      bars: [],
      weekly: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) => getSymbolBars(`S${index}`)),
    );
    assert.equal(maxActive, 6);
  } finally {
    globalThis.fetch = original;
    clearSymbolBarsCache();
  }
});
