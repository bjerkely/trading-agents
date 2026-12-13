import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../../viewer/static/app.js', import.meta.url), 'utf8');

function functionSource(name: string) {
  const start = app.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  const rest = app.slice(start);
  const end = rest.search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}

function ctxFor(names: string[]) {
  const ctx = vm.createContext({
    isIntradayTimeframe: () => false,
    intradaySessions: () => 0,
    screenAsOfBar: () => null,
    INTRADAY_BARS_PER_SESSION: {},
  });
  for (const name of names) vm.runInContext(functionSource(name), ctx);
  return ctx;
}

test('Renko bricks are close-based, boxed and time-ascending', () => {
  const ctx = ctxFor(['chartTimeSeconds', 'renkoBars']);
  const bars = [
    ['2026-01-02', 100, 101, 99, 100, 100, 0],
    ['2026-01-05', 100, 103, 99, 103, 103, 0],
    ['2026-01-06', 103, 104, 98, 99, 99, 0],
  ];
  const bricks = ctx.renkoBars(bars, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(bricks.map((brick: number[]) => [brick[1], brick[4]]))),
    [[100, 102], [102, 100]]);
  assert.equal(bricks[0][2], 102);
  assert.equal(bricks[0][3], 100);
  assert.ok(bricks[0][0] < bricks[1][0]);
});

test('Renko brick size supports ATR, percent and absolute modes', () => {
  const ctx = ctxFor(['renkoBrickSize']);
  const bars = [
    ['2026-01-02', 100, 102, 98, 100, 100, 0],
    ['2026-01-05', 100, 104, 99, 99, 99, 0],
  ];
  assert.ok(ctx.renkoBrickSize(bars, { mode: 'atr' }).size > 0);
  assert.equal(ctx.renkoBrickSize(bars, { mode: 'percent', value: 2 }).size,
    1.98);
  assert.equal(ctx.renkoBrickSize(bars, { mode: 'absolute', value: 5 }).size, 5);
});

test('chart layout summary describes type, range and drawings', () => {
  const ctx = ctxFor(['chartLayoutIndicatorCount', 'splitShortLabel', 'chartLayoutSummary']);
  const layout = {
    interval: '5m', range: '1M', chartType: 'renko', volume: true,
    indicators: { macd: true, rsiRoc: false },
  };
  assert.equal(ctx.chartLayoutSummary(layout, { items: [1, 2] }),
    '5m · 1M · Renko · Vol · 1 indicator · 2 drawings');
  assert.equal(ctx.chartLayoutSummary(
    { ...layout, chartType: 'candles', volume: false, indicators: {} }, null),
    '5m · 1M · Candles · 0 indicators');
  const multi = ctx.chartLayoutSummary({ splits: [
    { symbol: 'AGL', interval: '5m', range: '1Y', chartType: 'candles',
      volume: true, indicators: { macd: true } },
    { symbol: 'AGL', interval: 'daily', range: '1Y', chartType: 'candles',
      volume: true, indicators: {} },
  ] }, null);
  assert.equal(multi, '2 charts · AGL 5m / AGL D · 1 indicator');
});

test('advanced layouts seed default, then last used, then the grid', () => {
  const start = app.indexOf('const ADVANCED_KEY =');
  const end = app.indexOf('/** Seconds for a chart time', start);
  assert.ok(start >= 0 && end > start);
  const store = new Map<string, string>();
  const ctx = vm.createContext({
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    },
    SCREEN: {
      interval: 'daily', tf: '3M', chartViz: 'off',
      chartIndicators: { macd: false, rsiRoc: false },
    },
    normalizeInterval: (value: string) => value || 'daily',
    normalizeIndicatorParams: (raw: unknown) => raw || {},
  });
  vm.runInContext(app.slice(start, end), ctx);
  const fromCard = ctx.seedAdvanced({ interval: '5m', tf: '1M' });
  assert.equal(fromCard.interval, '5m');
  assert.equal(fromCard.range, '1M');
  store.set('rea-advanced-chart', JSON.stringify({
    interval: '15m', range: '6M', chartType: 'renko', volume: false,
    indicators: { macd: true },
  }));
  const lastUsed = ctx.seedAdvanced({ interval: '5m', tf: '1M' });
  assert.equal(lastUsed.interval, '15m');
  assert.equal(lastUsed.range, '6M');
  assert.equal(lastUsed.chartType, 'renko');
  assert.equal(lastUsed.volume, false);
  assert.equal(lastUsed.indicators.macd, true);
  store.set('rea-chart-layouts', JSON.stringify({
    version: 1,
    defaultId: 'tpl-1',
    templates: [{
      id: 'tpl-1', name: 'Default', layout: {
        interval: '1h', range: '1Y', chartType: 'candles',
        indicators: { rsiRoc: true },
      },
    }],
  }));
  const withDefault = ctx.seedAdvanced({ interval: '5m', tf: '1M' });
  assert.equal(withDefault.interval, '1h');
  assert.equal(withDefault.range, '1Y');
  assert.equal(withDefault.templateName, 'Default');
  assert.equal(withDefault.indicators.rsiRoc, true);
  assert.equal(withDefault.indicators.macd, false);
  store.set('rea-chart-layouts', JSON.stringify({
    version: 1,
    defaultId: 'tpl-mtf',
    templates: [{
      id: 'tpl-mtf', name: 'MTF', link: false,
      splits: [
        { symbol: 'MSFT', interval: '1h', range: '6M',
          chartType: 'renko', indicators: { macd: true } },
        { symbol: 'NVDA', interval: '5m', range: '1M',
          chartType: 'candles' },
        { symbol: 'SPY', interval: 'daily', range: '1Y' },
        { symbol: 'QQQ', interval: 'daily', range: '1Y' },
      ],
    }],
  }));
  const mtf = ctx.seedAdvanced({ symbol: 'AAPL', interval: '15m', tf: '3M' });
  assert.equal(mtf.splits.length, 3);
  assert.equal(mtf.splits[0].symbol, 'AAPL');
  assert.equal(mtf.splits[0].interval, '1h');
  assert.equal(mtf.splits[0].chartType, 'renko');
  assert.equal(mtf.splits[1].symbol, 'AAPL');
  assert.equal(mtf.splits[1].interval, '5m');
  assert.equal(mtf.splits[2].interval, 'daily');
  assert.equal(mtf.link, false);
  assert.equal(mtf.templateName, 'MTF');
});

test('volume SMA is the 30-bar mean with a warm-up', () => {
  const indicators = readFileSync(
    new URL('../../viewer/static/chart-indicators.js', import.meta.url), 'utf8');
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(indicators, ctx);
  const values = Array.from({ length: 40 }, (_, i) => i + 1);
  const out = ctx.window.ChartIndicators.sma(values, 30);
  assert.equal(out[28], null);
  assert.equal(out[29], 15.5);
  assert.equal(out[39], 25.5);
});

test('advanced ranges slice daily and weekly bars', () => {
  const ctx = ctxFor(['screenChartCount']);
  const bars = Array.from({ length: 3000 }, (_, i) => [
    `2026-01-${String(i % 28 + 1).padStart(2, '0')}`, 1, 1, 1, 1, 1, 0,
  ]);
  assert.equal(ctx.screenChartCount(bars, '1Y', 'daily'), 252);
  assert.equal(ctx.screenChartCount(bars, '5Y', 'daily'), 1260);
  assert.equal(ctx.screenChartCount(bars, 'ALL', 'daily'), 3000);
  assert.equal(ctx.screenChartCount(bars, '1Y', 'weekly'), 52);
});
