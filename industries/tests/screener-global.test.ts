import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../../viewer/static/app.js', import.meta.url), 'utf8');
const globalFormula = 'C >= 1.0 AND MINV3.1 >= 100000 AND ADR(20) >= 3.0';

function functionSource(name: string) {
  const start = app.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  const rest = app.slice(start);
  const end = rest.search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}

function setup(canEdit = true) {
  const elements = Object.fromEntries([
    'formula-modal', 'formula-input', 'formula-title', 'formula-hint', 'formula-apply',
    'formula-clear', 'formula-examples', 'formula-status', 'formula-search', 'screen-reset',
    'screen-new', 'screen-global', 'screen-alert-add', 'formula-edit', 'formula-remove',
  ].map((id) => [id, { value: '', textContent: '', hidden: false, disabled: false,
    readOnly: false, focus() {}, setSelectionRange() {}, onclick: () => {} }]));
  const form = { innerHTML: '', querySelectorAll: () => [] };
  const picker = { innerHTML: '', querySelectorAll: () => [] };
  const requests: unknown[] = [];
  let runs = 0;
  let error = '';
  const defaults = { sectors: [], sections: [], themes: [], weis: [], alerts: [], formula: '', formula_kind: 'bool' };
  const ctx = vm.createContext({
    $: (id: string) => id === 'screen-form' ? form
      : id === 'screen-picker' ? picker
        : elements[id] ?? null,
    FORMULA_TARGET: 'screen',
    ME: { username: 'alice', role: 'admin' },
    isIntradayTimeframe: (value: string) => ['5m', '15m', '30m', '1h', '2h', '195m'].includes(value),
    normalizeTimeframe: (value: string) => (
      ['weekly', '5m', '15m', '30m', '1h', '2h', '195m'].includes(value) ? value : 'daily'),
    timeframeOptions: () => '',
    screenPct: (value: number) => String(value),
    renderScreen() {},
    SCREENS: { own: [], shared: [], global_config: { formula: globalFormula, can_edit: canEdit } },
    SCREEN_DEFAULTS: defaults,
    SCREEN_LISTS: [],
    SCREEN: { filters: { ...defaults, formula: 'C > 5' }, alertRows: [], name: 'My screen',
      activeId: 7, dirty: false, running: false, result: { total: 10 }, selection: ['OLD'] },
    formulaInput: () => elements['formula-input'],
    loadScreens: async () => {}, loadFormulaMeta: async () => ({ examples: [] }),
    renderFormulaReference() {}, updateFormulaCount() {}, renderAlertRows() {},
    markScreenDirty: () => { ctx.SCREEN.dirty = true; },
    setFormulaError: (message = '') => { error = message; },
    htmlEsc: (value: unknown) => String(value),
    closeFormulaDialog() {},
    requestFormulaValidation: async (text: string) => ({ ok: true, kind: text === 'C' ? 'number' : 'bool' }),
    api: async (_path: string, options: { body: string }) => {
      const payload = JSON.parse(options.body);
      requests.push(payload);
      return { own: [], shared: [], global_config: { formula: payload.formula, can_edit: canEdit } };
    },
    runScreen: async () => { runs += 1; },
  });
  for (const name of ['insertFormulaText', 'openFormulaDialog', 'validateFormulaDialog',
    'applyFormulaDialog', 'freshScreenFilters', 'clearScreenFilters',
    'screenHistoricalDate', 'applyScreenHistoricalMode',
    'screenWatchlistLists', 'screenUniverseWatchlistName', 'screenWatchlistOptions',
    'renderScreenForm']) vm.runInContext(functionSource(name), ctx);
  return { ctx, elements, form, picker, requests, runs: () => runs, error: () => error };
}

test('Global config appears in the screen header and survives clearing local filters', () => {
  const { ctx, form, picker, elements } = setup();
  ctx.renderScreenForm();
  assert.ok(form.innerHTML.includes(globalFormula));
  assert.ok(form.innerHTML.includes('Global filter'));
  assert.ok(form.innerHTML.includes('id="screen-global-edit"'));
  elements['screen-reset'].onclick();
  assert.equal(ctx.SCREEN.filters.formula, '');
  assert.equal(ctx.SCREENS.global_config.formula, globalFormula);
});

test('Global editor saves independently and reruns without replacing the selected screen', async () => {
  const { ctx, elements, requests, runs } = setup();
  await ctx.openFormulaDialog('global');
  assert.equal(elements['formula-input'].value, globalFormula);
  assert.equal(elements['formula-title'].textContent, 'Global config');
  elements['formula-input'].value = 'C >= 2';
  await ctx.applyFormulaDialog();
  assert.deepEqual(requests, [{ action: 'global', formula: 'C >= 2' }]);
  assert.equal(ctx.SCREEN.filters.formula, 'C > 5');
  assert.equal(ctx.SCREEN.activeId, 7);
  assert.equal(ctx.SCREEN.name, 'My screen');
  assert.equal(ctx.SCREEN.dirty, false);
  assert.equal(ctx.SCREEN.result, null);
  assert.equal(runs(), 1);
  await ctx.openFormulaDialog();
  assert.equal(elements['formula-input'].value, 'C > 5');
  assert.equal(elements['formula-apply'].textContent, 'Apply');
});

test('non-admins can view but cannot change the Global config', async () => {
  const { ctx, elements, requests, runs } = setup(false);
  await ctx.openFormulaDialog('global');
  assert.equal(elements['formula-input'].readOnly, true);
  assert.equal(elements['formula-apply'].hidden, true);
  assert.equal(elements['formula-clear'].hidden, true);
  assert.equal(elements['formula-examples'].disabled, true);
  ctx.insertFormulaText('C >= 2');
  assert.equal(elements['formula-input'].value, globalFormula);
  await ctx.applyFormulaDialog();
  assert.equal(requests.length, 0);
  assert.equal(runs(), 0);
  await ctx.openFormulaDialog();
  assert.equal(elements['formula-input'].readOnly, false);
  assert.equal(elements['formula-apply'].hidden, false);
});

test('Global config rejects scores, allows an explicit clear, and leaves local dirty state alone', async () => {
  const { ctx, elements, requests, error } = setup();
  await ctx.openFormulaDialog('global');
  elements['formula-input'].value = 'C';
  await ctx.applyFormulaDialog();
  assert.equal(requests.length, 0);
  assert.match(error(), /true\/false/);
  elements['formula-input'].value = '';
  await ctx.applyFormulaDialog();
  assert.deepEqual(requests, [{ action: 'global', formula: '' }]);
  assert.equal(ctx.SCREEN.dirty, false);
});

test('ADR chip uses the mean daily range over the last 20 daily bars', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functionSource('screenAdr'), ctx);
  const bars = Array.from({ length: 25 }, (_, i) => [
    `d${i}`, 100, i === 24 ? 106 : 104, 100, 102, 102, 200000,
  ]);
  assert.equal(ctx.screenAdr(bars, 20), 4.1);
  assert.equal(ctx.screenAdr(bars.slice(-19), 20), null);
  bars[24][3] = 0;
  assert.equal(ctx.screenAdr(bars, 20), null);
  bars[24][3] = 100;
  bars[24][2] = 99;
  assert.equal(ctx.screenAdr(bars, 20), null);
});

test('CATR divides the close change by the previous Wilder ATR(14)', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functionSource('screenCatr'), ctx);
  const bars = Array.from({ length: 20 }, (_, i) => {
    const close = 100 + i * 0.5;
    return [`d${i}`, close, close + 1, close - 1, close, close, 1000];
  });
  // Every true range is 2; the last close rises 0.5 => 0.25.
  assert.equal(ctx.screenCatr(bars, 14), 0.25);
  assert.equal(ctx.screenCatr(bars.slice(0, 15), 14), null);
  bars[2][2] = Number.NaN;
  assert.equal(ctx.screenCatr(bars, 14), null);
});

test('weekly charts reuse one response for daily ADR and weekly candles', async () => {
  let calls = 0;
  const ctx = vm.createContext({
    SCREEN: { bars: new Map<string, unknown[]>() },
    isIntradayTimeframe: () => false,
    intradayChartSessions: () => 0,
    apiQ: async () => {
      calls += 1;
      return { bars: [['d1', 1, 2, 1, 1.5]], weekly: [['w1', 1, 2, 1, 1.5]] };
    },
  });
  vm.runInContext(functionSource('screenBars'), ctx);
  assert.deepEqual(await ctx.screenBars('NVDA', 'weekly'), [['w1', 1, 2, 1, 1.5]]);
  assert.deepEqual(await ctx.screenBars('NVDA', 'daily'), [['d1', 1, 2, 1, 1.5]]);
  assert.equal(calls, 1);
});

test('ADR appears at the top of grid and enlarged charts, not as a pane', () => {
  const ctx = vm.createContext({
    SCREEN: { chartViz: "off" },
    SCREEN_ADR_PERIOD: 20,
    SCREEN_LISTS: [{ slot: 1, name: 'Watch', color: '#5b8cff', deletable: false,
      readOnly: false, symbols: [] }],
    htmlEsc: (value: unknown) => String(value),
    sugarMark: () => '',
    screenPct: () => '',
  });
  vm.runInContext(functionSource('screenChartLabelLists'), ctx);
  vm.runInContext(functionSource('screenChartLabelChips'), ctx);
  vm.runInContext(functionSource('screenChartLabels'), ctx);
  vm.runInContext(functionSource('screenChartsHtml'), ctx);
  const html = ctx.screenChartsHtml([{ symbol: 'NVDA', sections: ['Semiconductors'],
    last: 10, chg1d: 1 }], new Set(['NVDA']));
  const headerEnd = html.indexOf('</header>');
  const adrAttr = html.indexOf('data-screen-adr="NVDA"');
  assert.ok(adrAttr > 0 && adrAttr < headerEnd);
  const adrText = html.indexOf('ADR: —');
  const catrText = html.indexOf('CATR: —');
  const quote = html.indexOf('screen-chart-quote');
  assert.ok(adrText > 0 && catrText > adrText && quote > catrText);
  const right = html.indexOf('screen-chart-head-right');
  const labels = html.indexOf('screen-chart-labels mini');
  assert.ok(right > 0 && quote > right && labels > quote && labels < headerEnd);
  assert.match(html, /screen-chart-card selected/);
  assert.match(html, /screen-chart-watermark[^>]*aria-hidden="true">NVDA/);
  assert.match(app, /screen-chart-watermark modal-watermark/);
  assert.ok(app.indexOf('class="screen-indicators"') > 0);
  assert.match(app, /data-screen-select-all/);
  const index = readFileSync(new URL('../../viewer/static/index.html', import.meta.url), 'utf8');
  assert.match(index, /id="chart-modal-adr"/);
  assert.match(index, /id="chart-modal-catr"/);
  const modalAdr = index.indexOf('id="chart-modal-adr"');
  const modalCatr = index.indexOf('id="chart-modal-catr"');
  assert.ok(modalAdr < modalCatr && modalCatr < index.indexOf('id="chart-modal-body"'));
});

test('Screener chart labels offer defaults plus memberships as mini buttons', () => {
  const ctx = vm.createContext({
    SCREEN_LISTS: [
      { slot: 1, name: 'Watch', color: '#5b8cff', deletable: false, readOnly: false, symbols: [] },
      { slot: 2, name: 'Buy', color: '#2fbf71', deletable: false, readOnly: false, symbols: ['NVDA'] },
      { slot: 7, name: 'Custom', color: '#f97316', deletable: true, readOnly: false, symbols: ['NVDA'] },
      { slot: 8, name: 'Shared', color: '#14b8a6', deletable: true, readOnly: true, symbols: ['NVDA'] },
      { slot: 9, name: 'Unused', color: '#e11d48', deletable: true, readOnly: false, symbols: [] },
      { slot: -1, name: 'Tracked', color: '#14b8a6', system: true, deletable: false, symbols: ['NVDA'] },
    ],
    htmlEsc: (value: unknown) => String(value),
  });
  vm.runInContext(functionSource('screenChartLabelLists'), ctx);
  vm.runInContext(functionSource('screenChartLabelChips'), ctx);
  const html = ctx.screenChartLabelChips('NVDA', true);
  for (const slot of [1, 2, 7, 8]) {
    assert.match(html, new RegExp(`data-screen-watchlist="${slot}"`));
  }
  assert.doesNotMatch(html, /data-screen-watchlist="9"/);
  assert.doesNotMatch(html, /data-screen-watchlist="-1"/);
  assert.match(html, /aria-pressed="false"\s+data-screen-watchlist="1"/);
  assert.match(html, /aria-pressed="true"\s+data-screen-watchlist="2"/);
  assert.match(html, /Add to Watch/);
  assert.match(html, /Remove from Buy/);
  assert.match(html, /data-screen-watchlist="8"[^>]*disabled/);
  assert.equal((html.match(/<button/g) || []).length, 4);
});

test('clicking a mini label toggles membership and read-only lists stay disabled', async () => {
  let request: unknown = null;
  let refreshed = 0;
  const lists = [
    { slot: 1, name: 'Watch', color: '#5b8cff', deletable: false, readOnly: false, symbols: ['NVDA'] },
    { slot: 2, name: 'Buy', color: '#2fbf71', deletable: false, readOnly: false, symbols: [] },
    { slot: 8, name: 'Shared', color: '#14b8a6', deletable: true, readOnly: true, symbols: [] },
  ];
  const ctx = vm.createContext({
    SCREEN: {},
    SCREEN_LISTS: lists,
    $: (id: string) => id === 'screen-status-inline' ? { textContent: '' } : null,
    api: async (_path: string, options: { body: string }) => {
      request = JSON.parse(options.body);
      return { watchlists: lists.map((list) => list.slot === 2
        ? { ...list, symbols: ['NVDA'] } : list) };
    },
    refreshScreenChartLabels: () => { refreshed += 1; },
  });
  vm.runInContext(functionSource('toggleScreenWatchlist'), ctx);
  await ctx.toggleScreenWatchlist('NVDA', 2);
  assert.deepEqual(request, { action: 'memberships', symbol: 'NVDA', slots: [1, 2] });
  assert.equal(ctx.SCREEN.watchlistSaving, false);
  assert.equal(refreshed, 2);
  assert.ok(ctx.SCREEN_LISTS[1].symbols.includes('NVDA'));
  await ctx.toggleScreenWatchlist('NVDA', 8);
  assert.deepEqual(request, { action: 'memberships', symbol: 'NVDA', slots: [1, 2] });
});

test('enlarged charts navigate in the grid sort order with arrow keys and space', () => {
  const opened: string[] = [];
  const elements: Record<string, unknown> = {
    'chart-modal': { hidden: false },
    'chart-modal-title': { textContent: 'B' },
  };
  const ctx = vm.createContext({
    SCREEN: {
      sortKey: 'symbol', sortDir: 'asc', query: '',
      result: { rows: [{ symbol: 'C' }, { symbol: 'A' }, { symbol: 'B' }] },
    },
    ADVANCED: null,
    screenRowValue: (row: { symbol: string }, key: string) => row[key as 'symbol'],
    $: (id: string) => elements[id],
    openScreenChartModal: (symbol: string) => {
      opened.push(symbol);
      elements['chart-modal-title'] = { textContent: symbol };
    },
  });
  vm.runInContext(functionSource('screenSortedRows'), ctx);
  vm.runInContext(functionSource('chartNavStep'), ctx);
  vm.runInContext(functionSource('navigateScreenChart'), ctx);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.screenSortedRows().map(
      (row: { symbol: string }) => row.symbol))),
    ['A', 'B', 'C']);
  ctx.SCREEN.query = 'a';
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.screenSortedRows().map(
      (row: { symbol: string }) => row.symbol))),
    ['A']);
  ctx.SCREEN.query = '';
  assert.equal(ctx.navigateScreenChart(1), true);
  assert.deepEqual(opened, ['C']);
  assert.equal(ctx.navigateScreenChart(1), true);
  assert.deepEqual(opened, ['C']);
  assert.equal(ctx.navigateScreenChart(-1), true);
  assert.deepEqual(opened, ['C', 'B']);
  assert.equal(ctx.navigateScreenChart(-1), true);
  assert.deepEqual(opened, ['C', 'B', 'A']);
  ctx.ADVANCED = { navSymbols: ['A', 'B', 'C'] };
  elements['chart-modal'] = { hidden: false };
  elements['chart-modal-title'] = { textContent: 'A' };
  assert.equal(ctx.navigateScreenChart(1), true);
  assert.deepEqual(opened, ['C', 'B', 'A', 'B']);
  elements['chart-modal-title'] = { textContent: 'ZZZ' };
  assert.equal(ctx.navigateScreenChart(1), true);
  assert.deepEqual(opened, ['C', 'B', 'A', 'B']);
  elements['chart-modal'] = { hidden: true };
  assert.equal(ctx.navigateScreenChart(1), false);
  assert.match(app, /event\.code === "Space"/);
  assert.match(app, /event\.key === "ArrowRight"/);
  assert.match(app, /event\.key === "ArrowLeft"/);
  assert.doesNotMatch(app, /event\.key === "ArrowDown"/);
  assert.doesNotMatch(app, /event\.key === "ArrowUp"/);
});

test('list view adds a sortable ADR column with one decimal and percent', () => {
  assert.match(app, /key === "adr" \? adrLabel : label/);
  assert.match(app, /<td class="num">\$\{adr\(row\.adr\)\}<\/td>/);
  assert.match(app, /typeof value === "number" \? `\$\{value\.toFixed\(1\)\}%` : "—"/);
  assert.match(app, /headCells\.length \+ 1/);
  assert.match(app, /Math\.abs\(value\)\.toFixed\(2\)\}%/);
  assert.match(app, /\["chg1w", "1W", true\]/);
  assert.match(app, /\["chg3m", "3M", true\]/);
  assert.match(app, /\["chg6m", "6M", true\]/);
  assert.match(app, /\["chg1y", "1Y", true\]/);
  assert.match(app, /header\(`ep9_\$\{window\}`, `EP9 \$\{window\}`, true\)/);
  assert.match(app, /header\("ep9Score", "SB Score", true\)/);
  assert.match(app, /key === "ep9Score"\) return row\.ep9\?\.score \?\? null/);
  assert.match(app, /\["efvr", "EFFvR", true\]/);
  assert.match(app, /efvr: "efvrSma"/);
  assert.match(app, /num\(row\.efvr\?\.mid, 2\)/);
  assert.match(app, /key === "efvrSma"\) return row\.efvr\?\.mid \?\? null/);
});

test('RAVI HMA alert exposes a sortable low/high column', () => {
  assert.match(app, /ravi\.hmaLowHigh/);
  assert.match(app, /\["ravi", "RAVI", true\]/);
  assert.match(app, /ravi: "raviHeatChange"/);
  assert.match(app, /key === "raviLow"\) return row\.raviLow \?\? null/);
  assert.match(app, /key === "raviHeatChange"\) return row\.raviHeatChange/);
  assert.match(app, /SCREEN\.sortKey = "raviHeatChange"/);
  assert.match(app, /a\.raviAlert\?\.highAboveZero/);
});

test('refresh invalidates native market caches and awaits iframe reloads', async () => {
  const messages: Array<{ id: string; type: string; origin: string }> = [];
  const listeners: Array<(event: { origin: string; data: unknown }) => void> = [];
  const frames = Object.fromEntries([
    'industries-frame', 'themes-frame', 'watchlists-frame',
  ].map((id) => [id, {
    dataset: { loaded: '1' },
    contentWindow: {
      postMessage: (payload: { type: string; requestId?: string }, origin: string) => {
        messages.push({ id, type: payload.type, origin });
        if (payload.type !== 'refresh-data' || !payload.requestId) return;
        for (const listener of listeners) {
          listener({
            origin,
            data: { type: 'refresh-ack', requestId: payload.requestId, ok: true },
          });
        }
      },
    },
  }]));
  const ctx = vm.createContext({
    window: {
      location: { origin: 'https://viewer.test' },
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        if (type === 'message') listeners.push(handler as (event: { origin: string; data: unknown }) => void);
      },
      setTimeout,
      clearTimeout,
    },
    REFRESH_ACKS: new Map(),
    REFRESH_ACK_TIMEOUT: 5000,
    IFRAME_REFRESH_LABELS: {
      'industries-frame': 'Industries',
      'themes-frame': 'Themes',
      'watchlists-frame': 'Watchlists',
    },
    $: (id: string) => frames[id as keyof typeof frames] ?? null,
    SCREEN: {
      bars: new Map([['NVDA', {}]]),
      barsGeneration: 0,
      meta: { lastDate: '2026-11-09' },
      result: { rows: [] },
      selection: ['NVDA'],
    },
    SCREEN_HIGHLIGHT_CACHE: new Map([['NVDA', ['x']]]),
    SCREEN_ALERT_MASK_CACHE: new Map([['NVDA', ['x']]]),
    PANE_ALERT_CACHE: new Map([['NVDA', ['x']]]),
    disposed: 0,
    stockChartsDisposed: 0,
    hovered: 0,
    closed: 0,
    modalClosed: 0,
    cancelled: 0,
    disposeScreenCharts: () => { ctx.disposed += 1; },
    disposeStockCharts: () => { ctx.stockChartsDisposed += 1; },
    hideScreenHover: () => { ctx.hovered += 1; },
    closeScreenChartModal: () => { ctx.modalClosed += 1; },
    closeStockDetail: () => { ctx.closed += 1; },
    cancelScreenerRun: () => { ctx.cancelled += 1; },
    setTabFreshness: () => {},
    STOCKS: {
      loaded: true, list: [{ symbol: 'NVDA' }], meta: { asOf: '2026-11-09' },
    },
  });
  ctx.roboSlot = () => ({
    setups: [], ready: false, loading: false, error: '',
    failedAt: 0, loadedAt: 0, token: 0,
  });
  vm.runInContext(functionSource('clearMarketCaches'), ctx);
  vm.runInContext(functionSource('installRefreshAckListener'), ctx);
  vm.runInContext(functionSource('refreshIframe'), ctx);
  vm.runInContext(functionSource('refreshDataIframes'), ctx);
  ctx.installRefreshAckListener();

  ctx.clearMarketCaches();
  assert.equal(ctx.SCREEN.bars.size, 0);
  assert.equal(ctx.SCREEN.result, null);
  assert.equal(ctx.SCREEN.meta, null);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.SCREEN.selection)), []);
  assert.equal(ctx.SCREEN_HIGHLIGHT_CACHE.size, 0);
  assert.equal(ctx.SCREEN_ALERT_MASK_CACHE.size, 0);
  assert.equal(ctx.PANE_ALERT_CACHE.size, 0);
  assert.equal(ctx.SCREEN.barsGeneration, 1);
  assert.equal(ctx.disposed, 1);
  assert.equal(ctx.stockChartsDisposed, 1);
  assert.equal(ctx.hovered, 1);
  assert.equal(ctx.modalClosed, 1);
  assert.equal(ctx.cancelled, 1);
  assert.equal(ctx.closed, 1);
  assert.equal(ctx.STOCKS.loaded, false);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.STOCKS.list)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.STOCKS.meta)), {});

  const results = await ctx.refreshDataIframes();
  assert.equal(messages.length, 3);
  assert.deepEqual(new Set(messages.map((item) => item.type)), new Set(['refresh-data']));
  assert.ok(messages.every((item) => item.origin === 'https://viewer.test'));
  assert.ok(results.every((item: { ok: boolean }) => item.ok));
});

test('screener exposes a clear-selection action', () => {
  assert.match(app, /id="screen-clear-selection"/);
  assert.match(app, />Clear<\/button>/);
  assert.match(app, /SCREEN\.selection = \[\];\s*SCREEN\.pickAnchor = null;/);
});

test('charts expose selection without rebuilding every chart', () => {
  assert.match(app, /data-screen-pick="\$\{htmlEsc\(row\.symbol\)\}"/);
  assert.match(app, /if \(SCREEN\.view === "charts"\) syncSelection\(\);/);
  assert.match(app, /card\.classList\.toggle\("selected"/);
  assert.match(app, /screen-add-screen/);
});

test('screen watchlist name includes the as-of date and fits the limit', () => {
  const ctx = vm.createContext({
    SCREEN: {
      name: 'LindaGreen',
      result: { asOf: '2026-11-09' },
      meta: { asOf: '2026-11-09' },
    },
    screenNameFromForm: () => 'LindaGreen',
  });
  vm.runInContext(functionSource('screenWatchlistName'), ctx);
  assert.equal(ctx.screenWatchlistName(), 'LindaGreen 2026-11-09');

  ctx.screenNameFromForm = () => 'A very long screen configuration name';
  const shortened = ctx.screenWatchlistName();
  assert.ok(shortened.length <= 24);
  assert.ok(shortened.endsWith(' 2026-11-09'));
  assert.match(app, /action: "screen-list"/);
  assert.match(app, /Add to screen list/);
});

test('universe watchlist selector orders stored, computed and shared lists', () => {
  const ctx = vm.createContext({
    SCREEN_LISTS: [
      { key: 'u:1', slot: 1, name: 'Watch', symbols: ['A'] },
      { key: 'u:7', slot: 7, name: 'Custom', symbols: ['A', 'B'] },
      { key: 'u:-1', slot: -1, name: 'Tracked', symbols: ['C'] },
      { key: 'v:2', slot: 2, name: 'Shared', owner: 'v', shared: true,
        symbols: ['D'] },
    ],
    htmlEsc: (value: unknown) => String(value),
  });
  vm.runInContext(functionSource('screenWatchlistLists'), ctx);
  vm.runInContext(functionSource('screenWatchlistOptions'), ctx);
  const html = ctx.screenWatchlistOptions(['u:7']);
  const order = ['Watch', 'Custom', 'Tracked', 'Shared']
    .map((name) => html.indexOf(name));
  assert.ok(order.every((value, i) => value > 0
    && (i === 0 || value > order[i - 1])));
  assert.match(html, /value="u:7" selected/);
  assert.match(html, /Tracked · 1 · auto/);
  assert.match(html, /Shared · 1 · v/);
});

test('stale data compares both session and fetch version', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functionSource('dataIsStale'), ctx);
  assert.equal(ctx.dataIsStale(
    '2026-11-06', null, '2026-11-09', '2026-11-09T21:00:00.000Z',
  ), true);
  assert.equal(ctx.dataIsStale(
    '2026-11-09', '2026-11-09T20:00:00.000Z',
    '2026-11-09', '2026-11-09T21:00:00.000Z',
  ), true);
  assert.equal(ctx.dataIsStale(
    '2026-11-09', '2026-11-09T21:00:00.000Z',
    '2026-11-09', '2026-11-09T21:00:00.000Z',
  ), false);
  assert.equal(ctx.dataIsStale(
    null, null, '2026-11-09', '2026-11-09T21:00:00.000Z',
  ), false);
});

test('clearing filters resets every per-screen filter and preserves Global', () => {
  let rendered = 0;
  let runs = 0;
  let dirty = 0;
  let results = 0;
  const ctx = vm.createContext({
    SCREEN_DEFAULTS: {
      sectors: [], sections: [], themes: [], weis: [], alerts: [], alertMode: 'all', lookback: 1,
      formula: '', formula_kind: 'bool', formulaMin: 0,
      minPrice: null, maxPrice: null, minRsRating: null, maxRsRating: null,
    },
    SCREEN: {
      filters: {
        sectors: ['Technology'], sections: ['Semis'], themes: ['ARTIFICIAL INTELLIGENCE'],
        weis: ['bullish'],
        alerts: ['macd.bull'], alertMode: 'any', lookback: 5,
        formula: 'C / C5 >= 1.15', formula_kind: 'bool', formulaMin: 0,
        minPrice: 3, maxPrice: 20, minRsRating: 80, maxRsRating: null,
      },
      alertRows: [{ indicator: 'macd', alert: 'macd.bull' }],
      activeId: 7, owner: 'alice', name: 'Momentum', readOnly: false,
      selection: ['NVDA'], result: { rows: [{ symbol: 'NVDA' }] },
      status: '10 matches', signalOpen: 'macd',
    },
    SCREENS: { global_config: { formula: 'C >= 1 AND ADR(20) >= 3' } },
    ME: { username: 'alice' },
    markScreenDirty: () => { dirty += 1; },
    $: () => null,
    renderScreen: () => { rendered += 1; },
    renderScreenForm: () => { rendered += 1; },
    renderScreenResults: () => { results += 1; },
    runScreen: () => { runs += 1; },
  });
  vm.runInContext(functionSource('freshScreenFilters'), ctx);
  vm.runInContext(functionSource('clearScreenFilters'), ctx);
  ctx.clearScreenFilters();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.SCREEN.filters)), {
    sectors: [], sections: [], themes: [], weis: [], alerts: [], alertMode: 'all', lookback: 1,
    formula: '', formula_kind: 'bool', formulaMin: 0,
    minPrice: null, maxPrice: null, minRsRating: null, maxRsRating: null,
  });
  assert.notEqual(ctx.SCREEN.filters.sectors, ctx.SCREEN_DEFAULTS.sectors);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.SCREEN.alertRows)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.SCREEN.selection)), []);
  assert.equal(ctx.SCREEN.result, null);
  assert.equal(ctx.SCREEN.status, '');
  assert.equal(ctx.SCREEN.signalOpen, null);
  assert.equal(ctx.SCREEN.activeId, null);
  assert.equal(ctx.SCREEN.name, '');
  assert.equal(ctx.SCREEN.owner, 'alice');
  assert.equal(ctx.SCREEN.readOnly, false);
  assert.equal(ctx.SCREENS.global_config.formula, 'C >= 1 AND ADR(20) >= 3');
  assert.equal(rendered, 1);
  assert.equal(runs, 1);
  assert.equal(dirty, 1);
  assert.equal(results, 0);

  ctx.clearScreenFilters({ run: false });
  assert.equal(runs, 1);
  assert.equal(results, 0);
  assert.match(app, /reset\.onclick = \(\) => clearScreenFilters\(\)/);
  assert.match(app, /emptyClear\.onclick = \(\) => clearScreenFilters\(\)/);
});

test('Global config cannot be saved during an in-flight screen run', async () => {
  const { ctx, requests, error } = setup();
  await ctx.openFormulaDialog('global');
  ctx.SCREEN.running = true;
  await ctx.applyFormulaDialog();
  assert.equal(requests.length, 0);
  assert.match(error(), /run to finish/);
});
