import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchMassiveBars, fetchYahooBars, MassiveAccessError } from '../scripts/market-providers.ts';
import { resolveMarketSource } from '../scripts/market-source.ts';

const row = (day: string) => ({ t: Date.parse(day), o: 10, h: 15, l: 9, c: 12, v: 100 });

test('market source defaults to StockAnalysis and honors saved settings and explicit overrides', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'market-source-'));
  const config = path.join(root, 'settings.json');
  try {
    assert.equal(resolveMarketSource(config), 'stockanalysis');
    writeFileSync(config, JSON.stringify({ source: 'yahoo' }));
    assert.equal(resolveMarketSource(config), 'yahoo');
    assert.equal(resolveMarketSource(config, 'massive'), 'massive');
    assert.throws(() => resolveMarketSource(config, '../bad'), /Unknown/);
    writeFileSync(config, JSON.stringify({ source: 'bad' }));
    assert.throws(() => resolveMarketSource(config), /Unknown/);
  } finally {
    rmSync(config, { force: true });
    rmSync(root, { recursive: true });
  }
});

test('Massive fetches adjusted daily bars, follows pagination and keeps the key out of URLs', async () => {
  const calls: Array<{ url: string; options?: RequestInit }> = [];
  const request = (async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json(calls.length === 1
      ? { results: [row('2026-11-12')], next_url: 'https://api.massive.com/page2' }
      : { results: [row('2026-11-11'), { ...row('2026-11-13'), c: null }] });
  }) as typeof fetch;
  const bars = await fetchMassiveBars('BRK.B', request, 'test-secret');
  assert.deepEqual(bars.map((bar) => bar.d), ['2026-11-11', '2026-11-12']);
  assert.equal(bars[0].a, bars[0].c);
  assert.ok(calls[0].url.includes('adjusted=true'));
  assert.ok(calls.every(({ url }) => !url.includes('test-secret')));
  assert.ok(calls.every(({ options }) =>
    (options?.headers as Record<string, string>).Authorization === 'Bearer test-secret'));
});

test('Massive missing credentials, access errors and rate limits do not silently fall back', async () => {
  let calls = 0;
  const request = (async () => { calls++; return new Response(null, { status: 403 }); }) as typeof fetch;
  await assert.rejects(fetchMassiveBars('AAPL', request, ''), /MASSIVE_API_KEY/);
  assert.equal(calls, 0);
  await assert.rejects(fetchMassiveBars('AAPL', request, 'secret'), MassiveAccessError);
  const limited = (async () => new Response(null, { status: 429 })) as typeof fetch;
  await assert.rejects(fetchMassiveBars('AAPL', limited, 'secret'), MassiveAccessError);
});

test('Massive rejects foreign-host, insecure and repeated pagination', async () => {
  for (const next_url of ['https://evil.invalid/page', 'http://api.massive.com/page']) {
    let calls = 0;
    const request = (async () => { calls++; return Response.json({ next_url }); }) as typeof fetch;
    await assert.rejects(fetchMassiveBars('AAPL', request, 'secret'), /pagination/);
    assert.equal(calls, 1);
  }
  const repeated = (async () => Response.json({ next_url: 'https://api.massive.com/page' })) as typeof fetch;
  await assert.rejects(fetchMassiveBars('AAPL', repeated, 'secret'), /pagination/);
});

test('Yahoo remains selectable and preserves its adjusted close', async () => {
  const request = (async () => Response.json({ chart: { result: [{
    timestamp: [Date.parse('2026-11-11') / 1000, Date.parse('2026-11-12') / 1000],
    indicators: { quote: [{ open: [10, 11], high: [12, 13], low: [9, 10], close: [11, 12], volume: [100, 200] }],
      adjclose: [{ adjclose: [10.5, 11.5] }] },
  }] } })) as typeof fetch;
  const bars = await fetchYahooBars('AAPL', request);
  assert.equal(bars.length, 2);
  assert.equal(bars[0].a, 10.5);
});
