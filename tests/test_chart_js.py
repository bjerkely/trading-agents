"""Node-backed checks for the viewer's dependency-free chart scripts."""

import json
import os
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class ChartScriptsTest(unittest.TestCase):
    def test_alert_mask_bundle(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        bundle = ROOT / "viewer/static/chart-alerts.js"
        if not bundle.exists():
            self.skipTest("chart-alerts bundle not built")
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
vm.runInThisContext(fs.readFileSync(%s, 'utf8'));
const mk = (i, c, v) => ({
  d: 'd' + String(i).padStart(3, '0'),
  o: c, h: c + 1, l: c - 1, c, a: c, v,
});
const ep9 = Array.from({ length: 20 }, (_, i) => (
  mk(i, 100, i === 10 ? 10000000 : 100000)
));
ep9[10].c = 105;
ep9[10].h = 106;
ep9[10].o = 100;
assert.deepEqual(
  ChartAlerts.highlightDates(ep9, { ep9: { volume: 9000000, move: 4, minPrice: 3 } }),
  ['d010'],
);
const zvr = Array.from({ length: 100 }, (_, i) => (
  mk(i, 100, i === 99 ? 30000 : 100000)
));
assert.ok(ChartAlerts.alertMaskDates(zvr, ['zvr.dryOut']).includes('d099'));
const ravi = Array.from({ length: 260 }, (_, i) => {
  const c = 100 + Math.sin(i / 7) * 20 + Math.cos(i / 3) * 4;
  return mk(i, c, 100000);
});
assert.ok(ChartAlerts.alertMaskDates(ravi, ['ravi.hmaLowHigh']).length > 0);
const camValues = [
  ...Array.from({ length: 100 }, (_, i) => 100 + Math.sin(i / 4) * 2),
  ...Array.from({ length: 80 }, (_, i) => 100 - i * 1.5),
  ...Array.from({ length: 80 }, (_, i) => 60 + i),
];
const camBars = camValues.map((c, i) => mk(i, c, 100000));
assert.ok(ChartAlerts.alertMaskDates(camBars, ['cam.buy']).length > 0);
assert.ok(ChartAlerts.alertMaskDates(camBars, ['cam.sell']).length > 0);
assert.ok(ChartAlerts.alertMaskDates(camBars, ['cam.stickyBuy']).length > 0);
assert.ok(ChartAlerts.alertMaskDates(camBars, ['cam.stickySell']).length > 0);

// MACD histogram divergence masks include the confirmation bar and one hold
// bar after it.
function pricePath(segments) {
  const out = []; let value = segments[0][1];
  for (const [count, target] of segments) {
    for (let i = 0; i < count; i += 1) {
      value += (target - value) / (count - i);
      out.push(value);
    }
  }
  return out;
}
const wave = pricePath([[40, 100], [10, 80], [12, 95], [18, 78], [12, 100]]);
const divBars = [...new Array(30).fill(100), ...wave]
  .map((c, i) => mk(i, c, 100000));
assert.deepEqual(
  ChartAlerts.alertMaskDates(divBars, ['macd.bullDiv']),
  ['d109', 'd110'],
);
assert.deepEqual(ChartAlerts.alertMaskDates(divBars, ['macd.bearDiv']), []);
""" % json.dumps(str(bundle))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT))
        self.assertEqual(out.returncode, 0, out.stderr)


    def test_indicator_config_renders_enabled_parameters(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        config = ROOT / "viewer/static/chart-indicator-config.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
global.window = {};
require(%s);
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(
    new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(
    /\\n(?:async )?function |\\n(?:const|let|var) /);
  return end < 0 ? rest : rest.slice(0, end);
}
const box = {
  innerHTML: '',
  querySelectorAll() { return []; },
  querySelector() { return null; },
};
const ctx = {
  window,
  $: (id) => (id === 'adv-ind-params' ? box : null),
  htmlEsc: (value) => String(value),
  ADVANCED: {
    indicators: { macd: true, stoch: false, zvr: true },
    indicatorParams: window.ChartIndicatorConfig.defaults(),
  },
};
vm.createContext(ctx);
for (const name of ['indicatorParamSpecs', 'defaultIndicatorParams',
  'normalizeIndicatorParams', 'renderAdvancedIndicatorParams']) {
  vm.runInContext(fn(name), ctx);
}
ctx.renderAdvancedIndicatorParams();
assert.ok(box.innerHTML.includes('Parameters'));
assert.ok(box.innerHTML.includes('MACD'));
assert.ok(box.innerHTML.includes('data-ind-param-group="macd"'));
assert.ok(box.innerHTML.includes('data-ind-param-group="zvr"'));
assert.ok(!box.innerHTML.includes('data-ind-param-group="stoch"'));
assert.ok(box.innerHTML.includes('value="12"'));
assert.ok(box.innerHTML.includes('aria-label="MACD Fast"'));
ctx.ADVANCED.indicators.macd = false;
ctx.ADVANCED.indicators.zvr = false;
ctx.renderAdvancedIndicatorParams();
assert.ok(box.innerHTML.includes('Enable a configurable indicator'));
""" % (json.dumps(str(config)), json.dumps(str(app)))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_indicator_config_normalizes_parameters(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        config = ROOT / "viewer/static/chart-indicator-config.js"
        script = """
global.window = {};
require(%s);
const assert = require('assert');
const C = window.ChartIndicatorConfig;

assert.ok(Array.isArray(C.SPECS) && C.SPECS.length);
const defaults = C.defaults();
assert.deepStrictEqual(defaults.macd, { fast: 12, slow: 26, signal: 9 });
assert.deepStrictEqual(defaults.stoch,
  { kPeriod: 14, kSmooth: 3, dSmooth: 3 });
assert.deepStrictEqual(defaults.cmf, { length: 20, hmaLength: 9 });
assert.deepStrictEqual(defaults.zvr, { lookback: 30 });
assert.deepStrictEqual(defaults.efvr,
  { volLength: 20, atrLength: 14, bandLength: 20 });
assert.deepStrictEqual(defaults.ttm,
  { length: 20, atrLength: 14, momentumLookback: 35, strengthLookback: 100 });
assert.deepStrictEqual(defaults.rsiRoc, { rocLength: 1, rsiPeriod: 3 });

for (const spec of C.SPECS) {
  assert.ok(spec.label, spec.key);
  assert.ok(spec.fields.length, spec.key);
  for (const field of spec.fields) {
    assert.ok(field.defaultValue >= field.min, spec.key + '.' + field.id);
    assert.ok(field.defaultValue <= field.max, spec.key + '.' + field.id);
    assert.strictEqual(defaults[spec.key][field.id], field.defaultValue);
  }
}

assert.deepStrictEqual(C.normalize(null), defaults);
assert.deepStrictEqual(C.normalize({}), defaults);
const normalized = C.normalize({
  macd: { fast: '3.6', slow: 999, signal: 0 },
  stoch: { kPeriod: 14.7 },
  cmf: { length: 'nope', hmaLength: 1000 },
  zvr: { lookback: -5 },
  efvr: { volLength: null, atrLength: 0 },
  ttm: { momentumLookback: 1e9 },
  rsiRoc: { rsiPeriod: '8' },
  unknown: { value: 1 },
});
assert.strictEqual(normalized.macd.fast, 4);
assert.strictEqual(normalized.macd.slow, 400);
assert.strictEqual(normalized.macd.signal, 1);
assert.strictEqual(normalized.stoch.kPeriod, 15);
assert.strictEqual(normalized.cmf.length, 20);
assert.strictEqual(normalized.cmf.hmaLength, 100);
assert.strictEqual(normalized.zvr.lookback, 1);
assert.strictEqual(normalized.efvr.volLength, 20);
assert.strictEqual(normalized.efvr.atrLength, 1);
assert.strictEqual(normalized.ttm.momentumLookback, 400);
assert.strictEqual(normalized.rsiRoc.rsiPeriod, 8);
assert.deepStrictEqual(Object.keys(normalized).sort(),
  C.SPECS.map((spec) => spec.key).sort());

const raw = { macd: { fast: 5 } };
const copy = C.normalize(raw);
copy.macd.fast = 6;
assert.strictEqual(raw.macd.fast, 5);
""" % json.dumps(str(config))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screen_pct_keeps_sign(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fn('screenPct'), ctx);
assert.strictEqual(ctx.screenPct(-4.731), '<span class="down">\\u22124.73%%</span>');
assert.strictEqual(ctx.screenPct(5), '<span class="up">+5.00%%</span>');
assert.strictEqual(ctx.screenPct(0), '<span class="up">+0.00%%</span>');
assert.strictEqual(ctx.screenPct(null), '\\u2014');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screener_run_generation_guards(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  SCREEN: {
    running: false, filters: {}, name: '', sortKey: 'rsRating',
    sortDir: 'desc', meta: null, result: null, status: '',
  },
  // Intraday helpers are exercised elsewhere; these guards stay daily.
  isIntradayTimeframe: () => false,
  normalizeTimeframe: (value) => (value === 'weekly' ? 'weekly' : 'daily'),
  warmIntradayData: async () => true,
  screenLtfInterval: () => '',
  formulaUsesLtfSweeps: () => false,
  SCREENS: { global_config: null },
  screenRangeError: () => '',
  SCREENER_STATE: { run: { generation: 0, controller: null, status: 'idle' } },
  SCREEN_HIGHLIGHT_CACHE: new Map(),
  SCREEN_ALERT_MASK_CACHE: new Map(),
  elements: {},
  $: (id) => (ctx.elements || {})[id] || null,
  AbortController,
  loadScreenerMeta: async () => {},
  screenFiltersFromForm: () => ({
    name: ctx.currentForm, formula_kind: 'bool', ep9Window: '',
  }),
  screenNameFromForm: () => ctx.currentForm,
  renderScreenStatus: () => {},
  renderScreen: () => { ctx.renders = (ctx.renders || 0) + 1; },
  api: (path, opts) => new Promise((resolve, reject) => {
    ctx.pending[ctx.currentForm] = { resolve, reject, opts };
  }),
  pending: {},
  currentForm: 'A',
};
vm.createContext(ctx);
vm.runInContext(fn('setScreenRunning'), ctx);
vm.runInContext(fn('cancelScreenerRun'), ctx);
vm.runInContext(fn('screenHistoricalDate'), ctx);
vm.runInContext(fn('screenHistoricalFilterError'), ctx);
vm.runInContext(fn('runScreen'), ctx);
ctx.elements = {
  'screen-run': { disabled: false, textContent: 'Run' },
  'screen-stop': { hidden: true },
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
(async () => {
  ctx.currentForm = 'A';
  const pA = ctx.runScreen();
  await tick();
  assert.equal(ctx.elements['screen-run'].disabled, true);
  assert.equal(ctx.elements['screen-run'].textContent, 'Running…');
  assert.equal(ctx.elements['screen-stop'].hidden, false);
  ctx.currentForm = 'B';
  const pB = ctx.runScreen();
  await tick();
  ctx.pending.B.resolve({ total: 1, rows: [{ symbol: 'B' }], filters: {}, asOf: 'x' });
  await pB;
  ctx.pending.A.resolve({ total: 1, rows: [{ symbol: 'A' }], filters: {}, asOf: 'x' });
  await pA;
  assert.equal(ctx.SCREEN.result.rows[0].symbol, 'B');
  assert.equal(ctx.SCREEN.running, false);

  ctx.currentForm = 'C';
  const pC = ctx.runScreen();
  await tick();
  ctx.cancelScreenerRun();
  assert.equal(ctx.elements['screen-stop'].hidden, true);
  assert.equal(ctx.elements['screen-run'].disabled, false);
  assert.equal(ctx.elements['screen-run'].textContent, 'Run');
  ctx.pending.C.resolve({ total: 1, rows: [{ symbol: 'C' }], filters: {}, asOf: 'x' });
  await pC;
  assert.equal(ctx.SCREEN.result.rows[0].symbol, 'B');
  assert.equal(ctx.SCREEN.running, false);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screener_chart_metrics_stay_function_scoped(self):
        """The ADR/CATR guard must not hide `metrics` from the viz chip."""
        src = (ROOT / "viewer/static/app.js").read_text(encoding="utf-8")
        start = src.index("async function drawSymbolChart(")
        ends = [pos for pos in (
            src.find("\nfunction ", start + 1),
            src.find("\nasync function ", start + 1),
        ) if pos != -1]
        body = src[start:min(ends)]
        skip = body.index("if (!options.skipDailyMetrics)")
        metrics = body.index("const metrics = options.metrics || {};")
        self.assertLess(
            metrics, skip,
            "metrics must be declared before the skipDailyMetrics block")
        self.assertGreater(body.index("metrics.viz"), skip,
                           "viz chip should still read metrics.viz")

    def test_screen_as_of_bar_and_chart_window(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
ctx.isIntradayTimeframe = (value) => ['5m', '15m', '30m', '1h', '2h', '195m'].includes(value);
ctx.intradaySessions = (range) => ({ '3M': 60, '6M': 110, '1Y': 120 }[range] || 5);
vm.createContext(ctx);
vm.runInContext(fn('screenAsOfBar'), ctx);
vm.runInContext(fn('screenChartCount'), ctx);
const bar = (date) => [date, 1, 2, 0.5, 1, 1, 100];
const daily = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'].map(bar);
assert.strictEqual(ctx.screenAsOfBar(daily, '2026-01-03', 'daily'), '2026-01-02');
assert.strictEqual(ctx.screenAsOfBar(daily, '2026-01-06', 'daily'), '2026-01-06');
assert.strictEqual(ctx.screenAsOfBar(daily, null, 'daily'), null);
const weekly = ['2026-01-02', '2026-01-09', '2026-01-16'].map(bar);
assert.strictEqual(ctx.screenAsOfBar(weekly, '2026-01-07', 'weekly'), '2026-01-09');
assert.strictEqual(ctx.screenAsOfBar(weekly, '2026-01-26', 'weekly'), null);
const many = Array.from({ length: 300 }, (_, i) => bar(
  new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)));
assert.strictEqual(ctx.screenChartCount(many, '1M', 'daily'), 21);
assert.strictEqual(ctx.screenChartCount(many, '1M', 'weekly'), 4);
assert.strictEqual(ctx.screenChartCount(many, '3M', 'daily'), 63);
assert.strictEqual(ctx.screenChartCount(many, '6M', 'daily'), 126);
assert.strictEqual(ctx.screenChartCount(many, '6M', 'weekly'), 26);
assert.strictEqual(ctx.screenChartCount(many, '1Y', 'daily'), 252);
assert.strictEqual(ctx.screenChartCount(many, '1Y', 'weekly'), 52);
assert.strictEqual(
  ctx.screenChartCount(many, '6M', 'daily', many[50][0]), 250);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_sa_sparklines_use_lightweight_charts(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        source = app.read_text(encoding="utf-8")
        self.assertNotIn('<svg class="sa-spark', source)
        self.assertIn("mountSaSparks(content)", source)
        self.assertIn("disposeSaSparks()", source)
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.indexOf('function ' + name + '(');
  const rest = src.slice(start);
  const end = rest.indexOf('\\nfunction ');
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = { SA_SPARK_SERIES: new Map(), SA_SPARK_SEQ: 0 };
vm.createContext(ctx);
vm.runInContext(fn('saSparkPlaceholder'), ctx);
vm.runInContext(fn('saSpark'), ctx);
vm.runInContext(fn('saSparkNet'), ctx);
const html = ctx.saSpark(
  [{ spy: 1 }, { spy: 2 }, { spy: 'x' }], 'spy', 'up');
assert.ok(html.includes('data-sa-spark="sa-spark-1"'));
assert.ok(html.includes('sa-spark up'));
const entry = ctx.SA_SPARK_SERIES.get('sa-spark-1');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(entry.values)), [1, 2]);
assert.strictEqual(entry.tone, 'up');
assert.ok(ctx.saSpark([{ spy: 1 }], 'spy').includes('sa-spark-empty'));
const net = ctx.saSparkNet([
  { mmUp: 5, mmDown: 2 }, { mmUp: 1, mmDown: 4 },
]);
assert.ok(net.includes('sa-spark down'));
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_chart_range_options_include_one_month(self):
        html = (ROOT / "viewer/static/index.html").read_text(encoding="utf-8")
        for select_id in ("stocks-chart-tf", "stock-detail-range"):
            block = re.search(
                rf'<select id="{select_id}".*?</select>', html, re.S)
            self.assertIsNotNone(block, select_id)
            self.assertIn('value="1M"', block.group(0), select_id)
        app = (ROOT / "viewer/static/app.js").read_text(encoding="utf-8")
        self.assertIn('const SCREEN_TIMEFRAMES = [["1M", "1M"]', app)

    def test_screen_add_list_new_watchlist_flow(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        source = app.read_text(encoding="utf-8")
        self.assertIn('<option value="new">New list…</option>', source)
        self.assertIn('window.prompt("New watchlist name"', source)
        self.assertIn('action: "create", name: clean', source)
        self.assertIn("addSlot: null", source)
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(',
    'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  SCREEN_LISTS: [
    { slot: 7, name: 'AI', readOnly: false, system: false },
    { slot: 8, name: 'Biotech', readOnly: false, system: false },
    { slot: -1, name: 'Leaders', readOnly: true, system: true },
    { slot: 9, name: 'Shared', readOnly: true, system: false },
  ],
};
vm.createContext(ctx);
vm.runInContext(fn('findScreenWatchlistSlot'), ctx);
assert.strictEqual(ctx.findScreenWatchlistSlot('AI'), 7);
assert.strictEqual(ctx.findScreenWatchlistSlot(' biotech '), 8);
assert.strictEqual(ctx.findScreenWatchlistSlot('leaders'), null,
  'system lists are not targets');
assert.strictEqual(ctx.findScreenWatchlistSlot('shared'), null,
  'read-only lists are not targets');
assert.strictEqual(ctx.findScreenWatchlistSlot('nope'), null);
assert.strictEqual(ctx.findScreenWatchlistSlot(''), null);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_linda_dot_markers_thresholds_and_labels(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fn('lindaDotMarkers'), ctx);
const bars = [['d1'], ['d2'], ['d3'], ['d4'], ['d5'], ['d6'], ['d7']];
const values = [82.4, 70, 27.6, 30, null, 95, 71];
const dates = new Set(['d1', 'd2', 'd3', 'd4', 'd5', 'd6']);
const colors = { up: '#00ff00', down: '#ff0000' };
const markers = ctx.lindaDotMarkers(bars, values, dates, colors);
assert.deepStrictEqual(JSON.parse(JSON.stringify(markers)), [
  { time: 'd1', position: 'aboveBar', shape: 'circle',
    color: '#00ff00', text: '82', size: 1 },
  { time: 'd3', position: 'belowBar', shape: 'circle',
    color: '#ff0000', text: '28', size: 1 },
  { time: 'd6', position: 'aboveBar', shape: 'circle',
    color: '#00ff00', text: '95', size: 1 },
]);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_linda_dots_primitive_font_and_positions(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fn('lindaDotsPrimitive'), ctx);
const bars = [
  ['d1', 100, 110, 90, 100, 100, 1],
  ['d2', 100, 110, 90, 100, 100, 1],
  ['d3', 100, 110, 90, 100, 100, 1],
];
const markers = [
  { time: 'd1', position: 'aboveBar', shape: 'circle',
    color: '#00ff00', text: '82', size: 1 },
  { time: 'd2', position: 'belowBar', shape: 'circle',
    color: '#ff0000', text: '28', size: 1 },
  { time: 'd3', position: 'aboveBar', shape: 'circle',
    color: '#00ff00', text: '95', size: 1 },
];
const chart = {
  timeScale: () => ({
    width: () => 800,
    timeToCoordinate: (time) => ({ d1: 100, d2: 200, d3: 900 }[time] ?? null),
  }),
};
const series = {
  priceToCoordinate: (price) => (price === 110 ? 50 : price === 90 ? 150 : null),
};
const primitive = ctx.lindaDotsPrimitive(bars, markers);
primitive.attached({ chart, series });
const calls = [];
const context = {
  font: '', fillStyle: '', textAlign: '', textBaseline: '',
  save() {}, restore() {}, beginPath() {},
  arc(x, y, r) { calls.push({ kind: 'dot', x, y, r }); },
  fill() {},
  fillText(text, x, y) {
    calls.push({
      kind: 'text', text, x, y,
      font: context.font, color: context.fillStyle,
    });
  },
};
const target = {
  useMediaCoordinateSpace(callback) {
    callback({ context, mediaSize: { width: 900, height: 300 } });
  },
};
const view = primitive.paneViews()[0];
assert.strictEqual(view.zOrder(), 'top');
view.renderer().draw(target);
assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [
  { kind: 'dot', x: 100, y: 42, r: 2.5 },
  { kind: 'text', text: '82', x: 100, y: 33,
    font: '10px ui-monospace, monospace', color: '#00ff00' },
  { kind: 'dot', x: 200, y: 158, r: 2.5 },
  { kind: 'text', text: '28', x: 200, y: 167,
    font: '10px ui-monospace, monospace', color: '#ff0000' },
]);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_pocket_pivot_dashboard_table(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  htmlEsc: (value) => String(value),
  sugarMark: () => "",
  STOCK_POCKET_LOOKBACKS: [['10D', 'd10'], ['25D', 'd25'],
    ['65D', 'd65'], ['100D', 'd100'], ['200D', 'd200']],
  STOCK_POCKET_TOP: 10,
  STOCK_POCKET_MIN_ADR: 3,
};
vm.createContext(ctx);
for (const name of [
  'stockNumber', 'stockIndustry', 'stockRs', 'stockNumText',
  'stockPocketCount', 'stockPocketAdr', 'stockPocketEligible',
  'stockPocketRanked', 'stockPocketTableHtml',
]) vm.runInContext(fn(name), ctx);
const rows = Array.from({ length: 15 }, (_, index) => ({
  symbol: `S${String(index).padStart(2, '0')}`,
  sections: ['Software'],
  rsRating: 100 - index,
  adr: 4,
  pocketCounts: { d10: index %% 2, d25: index, d65: 15 - index,
    d100: index %% 3, d200: 0 },
}));
const html = ctx.stockPocketTableHtml(rows);
assert.ok(html.includes('Pocket pivots'));
const cards = html.split('<div class="stocks-dash-card stocks-pocket-card">')
  .slice(1);
assert.strictEqual(cards.length, 5);
for (const label of ['10D', '25D', '65D', '100D', '200D'])
  assert.ok(html.includes(`<h4>${label}</h4>`));
const symbols = (card) => [...card.matchAll(/data-dash-symbol="([^"]+)"/g)]
  .map((match) => match[1]);
assert.deepStrictEqual(symbols(cards[0]), ['S01', 'S03', 'S05', 'S07',
  'S09', 'S11', 'S13']);
const s25 = symbols(cards[1]);
assert.strictEqual(s25.length, 10);
assert.strictEqual(s25[0], 'S14');
assert.strictEqual(s25[9], 'S05');
assert.ok(!s25.includes('S04'));
assert.strictEqual(symbols(cards[2])[0], 'S00');
assert.strictEqual(symbols(cards[3]).length, 10);
assert.ok(cards[4].includes('No pocket pivots.'));
assert.ok(html.includes('<th class="num">ADR</th>'));
assert.ok(cards[1].includes('4.0%%'));
const filteredHtml = ctx.stockPocketTableHtml([
  { symbol: 'HI', adr: 4, rsRating: 90, sections: ['Software'],
    pocketCounts: { d10: 1, d25: 1, d65: 1, d100: 1, d200: 1 } },
  { symbol: 'LOWADR', adr: 2.9, rsRating: 95, sections: ['Software'],
    pocketCounts: { d10: 9, d25: 9, d65: 9, d100: 9, d200: 9 } },
  { symbol: 'NOADR', rsRating: 99, sections: ['Software'],
    pocketCounts: { d10: 8, d25: 8, d65: 8, d100: 8, d200: 8 } },
]);
assert.ok(filteredHtml.includes('data-dash-symbol="HI"'));
assert.ok(!filteredHtml.includes('LOWADR'));
assert.ok(!filteredHtml.includes('NOADR'));
assert.ok(filteredHtml.includes('1 of 1'));
assert.strictEqual(ctx.stockPocketTableHtml([{ symbol: 'NONE' }]), '');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_twenty_study_groups_and_charts(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = { htmlEsc: (value) => String(value), STOCK_TWENTY_MOVE: 20 };
vm.createContext(ctx);
for (const name of [
  'stockNumber', 'stockRs', 'stockPctText', 'stockTwentyMove',
  'stockTwentyLabel', 'stockTwentyRows', 'stockGroups', 'stockSignalText',
  'stockLmacdSignalLow',
  'stockChartSections',
]) vm.runInContext(fn(name), ctx);
const rows = [
  { symbol: 'UP25', chg1w: 25, rsRating: 91 },
  { symbol: 'UP20', chg1w: 20, rsRating: 80 },
  { symbol: 'UP199', chg1w: 19.9, rsRating: 99 },
  { symbol: 'DN20', chg1w: -20, rsRating: 70 },
  { symbol: 'DN205', chg1w: -20.5, rsRating: 60 },
  { symbol: 'DN199', chg1w: -19.9, rsRating: 99 },
  { symbol: 'NODATA', chg1w: null, rsRating: 99 },
];
const symbols = (list) => list.map((row) => row.symbol);
const groups = ctx.stockGroups('twenty', rows);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(groups.map((group) => group.label))),
  ['Up 20%%+ · 5D', 'Down 20%%+ · 5D']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(symbols(groups[0].members))),
  ['UP25', 'UP20']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(symbols(groups[1].members))),
  ['DN205', 'DN20']);
const sections = ctx.stockChartSections('twenty', rows);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(sections.map((section) => section.label))),
  ['Up 20%%+ · 5D', 'Down 20%%+ · 5D']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(
  sections.map((section) => symbols(section.members)))), [
  ['UP25', 'UP20'], ['DN205', 'DN20']]);
assert.strictEqual(ctx.stockSignalText('twenty', { chg1w: 23.45 }), '+23.45%%');
assert.strictEqual(ctx.stockSignalText('twenty', { chg1w: null }), '—');
assert.deepStrictEqual(JSON.parse(JSON.stringify(
  ctx.stockGroups('twenty', [{ symbol: 'X', chg1w: 5 }]))), []);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_twenty_study_dashboard_tables(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  htmlEsc: (value) => String(value),
  sugarMark: () => "",
  STOCK_TWENTY_MOVE: 20,
  STOCK_TWENTY_TOP: 10,
};
vm.createContext(ctx);
for (const name of [
  'stockNumber', 'stockIndustry', 'stockRs', 'stockMedian', 'stockNumText',
  'stockPctText', 'stockTone', 'stockTwentyMove', 'stockTwentyLabel',
  'stockTwentyRows', 'stockTwentyCardHtml', 'stockTwentyTableHtml',
]) vm.runInContext(fn(name), ctx);
const base = { chg1d: 1.5, chg1m: 4, last: 12.5, rsRating: 80, adr: 3.5,
  sections: ['Software'] };
const rows = [];
for (let i = 0; i < 12; i += 1)
  rows.push({ ...base, symbol: `U${String(i).padStart(2, '0')}`,
    chg1w: 20 + i, rsRating: 90 - i });
for (let i = 0; i < 11; i += 1)
  rows.push({ ...base, symbol: `D${String(i).padStart(2, '0')}`,
    chg1w: -(20 + i), rsRating: 70 - i });
rows.push({ ...base, symbol: 'NULLROW', chg1w: null });
const html = ctx.stockTwentyTableHtml(rows);
assert.ok(html.includes('20%% study · ±20%% in 5 sessions'));
assert.ok(html.includes('stocks-twenty-grid'));
assert.strictEqual((html.match(/data-dash-symbol=/g) || []).length, 20);
assert.ok(html.includes('View all 12'));
assert.ok(html.includes('View all 11'));
assert.ok(html.includes('data-dash-tab="twenty"'));
assert.ok(html.includes('data-dash-group="Up 20%%+ · 5D"'));
assert.ok(html.includes('data-dash-group="Down 20%%+ · 5D"'));
assert.ok(html.includes('12 names'));
assert.ok(html.includes('11 names'));
assert.ok(html.includes('12 up / 11 down'));
const order = (first, second) => html.indexOf(first) < html.indexOf(second);
assert.ok(order('data-dash-symbol="U11"', 'data-dash-symbol="U10"'));
assert.ok(html.includes('data-dash-symbol="U02"'));
assert.ok(!html.includes('data-dash-symbol="U01"'));
assert.ok(!html.includes('data-dash-symbol="U00"'));
assert.ok(!html.includes('NULLROW'));
assert.ok(order('data-dash-symbol="D10"', 'data-dash-symbol="D09"'));
assert.ok(!html.includes('data-dash-symbol="D00"'));
const empty = ctx.stockTwentyTableHtml([{ symbol: 'X', chg1w: 5 }]);
assert.ok(empty.includes('No stocks up 20%%+'));
assert.ok(empty.includes('No stocks down 20%%+'));
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_guppy_rail_merges_v2_pack(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const v2 = ['vcpUp', 'vcpDown', 'consolidation', 'flag', 'bullMomentum',
  'pullback', 'allUp'].map((key) => [`guppy2.${key}`, key]);
const base = { guppy: { alerts: [['guppy.uptrend', 'UpTrend (active)']] } };
const ctx = {
  SCREEN: { filters: { alerts: [] } },
  screenAlertGroups: () => ({ ...base, guppy2: { alerts: v2 } }),
};
vm.createContext(ctx);
for (const name of [
  'screenSignalAlerts', 'screenSignalOptionActive', 'screenSignalGroupActive',
]) vm.runInContext(fn(name), ctx);
const config = { id: 'guppy', kind: 'alerts', group: 'guppy',
  extraGroups: ['guppy2'] };
const all = ctx.screenSignalAlerts(config);
assert.strictEqual(all.length, 8);
assert.strictEqual(all[0][0], 'guppy.uptrend');
assert.strictEqual(all[7][0], 'guppy2.allUp');
ctx.screenAlertGroups = () => base;
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.screenSignalAlerts(config))),
  [['guppy.uptrend', 'UpTrend (active)']]);
assert.strictEqual(ctx.screenSignalAlerts({ kind: 'number' }).length, 0);
ctx.screenAlertGroups = () => ({ ...base, guppy2: { alerts: v2 } });
assert.strictEqual(ctx.screenSignalGroupActive(config), false);
ctx.SCREEN.filters.alerts = ['guppy2.vcpUp'];
assert.strictEqual(ctx.screenSignalGroupActive(config), true);
assert.strictEqual(ctx.screenSignalOptionActive(config, all[1]), true);
assert.strictEqual(ctx.screenSignalOptionActive(config, all[0]), false);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_advanced_chart_arrow_navigation(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
for (const name of ['cleanChartNavSymbols', 'chartNavStep'])
  vm.runInContext(fn(name), ctx);
const symbols = ctx.cleanChartNavSymbols(
  ['nvda', 'AAPL', 'nvda', 'bad symbol', '', 'MSFT', 'BRK.B']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(symbols)),
  ['NVDA', 'AAPL', 'MSFT', 'BRK.B']);
assert.strictEqual(ctx.chartNavStep(symbols, 'AAPL', 1), 'MSFT');
assert.strictEqual(ctx.chartNavStep(symbols, 'AAPL', -1), 'NVDA');
assert.strictEqual(ctx.chartNavStep(symbols, 'NVDA', -1), null);
assert.strictEqual(ctx.chartNavStep(symbols, 'BRK.B', 1), null);
assert.strictEqual(ctx.chartNavStep(symbols, 'ZZZ', 1), null);
assert.deepStrictEqual(JSON.parse(JSON.stringify(
  ctx.cleanChartNavSymbols(undefined))), []);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_watchlist_advanced_chart_options(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  WATCHLIST_ADVANCED_RANGES: { '1W': '5D', '1M': '1M', '3M': '3M',
    '6M': '6M', 'YTD': '1Y', '1Y': '1Y' },
  WATCHLIST_ADVANCED_INDICATORS: ['guppy', 'weis', 'macd', 'dss', 'cmf',
    'efvr', 'rt', 'ttm', 'ravi', 'rsiRoc', 'rs', 'zvr', 'avwap',
    'atrPullback', 'kst'],
};
vm.createContext(ctx);
for (const name of ['watchlistAdvancedRange', 'watchlistAdvancedIndicators'])
  vm.runInContext(fn(name), ctx);
assert.strictEqual(ctx.watchlistAdvancedRange('1W'), '5D');
assert.strictEqual(ctx.watchlistAdvancedRange('ytd'), '1Y');
assert.strictEqual(ctx.watchlistAdvancedRange('6M'), '6M');
assert.strictEqual(ctx.watchlistAdvancedRange('bogus'), '1Y');
const ind = ctx.watchlistAdvancedIndicators({
  guppy: true, weis: 1, macd: true, ttm: 0, kstExtras: false });
assert.strictEqual(ind.guppy, true);
assert.strictEqual(ind.weis, true);
assert.strictEqual(ind.macd, true);
assert.strictEqual(ind.ttm, false);
assert.strictEqual(ind.stoch, false);
assert.strictEqual(ind.kstExtras, false);
const empty = ctx.watchlistAdvancedIndicators(undefined);
assert.strictEqual(empty.weis, false);
assert.strictEqual(empty.kstExtras, true);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screen_open_timeframe_preserves_intraday(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = { INTRADAY_TIMEFRAMES: ['5m', '15m', '30m', '1h', '2h', '195m'] };
vm.createContext(ctx);
for (const name of [
  'isIntradayTimeframe', 'normalizeTimeframe', 'screenOpenTimeframe',
]) vm.runInContext(fn(name), ctx);
assert.strictEqual(ctx.screenOpenTimeframe('daily', '5m'), '5m');
assert.strictEqual(ctx.screenOpenTimeframe('weekly', '5m'), '5m');
assert.strictEqual(ctx.screenOpenTimeframe('daily', '15m'), '15m');
assert.strictEqual(ctx.screenOpenTimeframe('weekly', 'daily'), 'weekly');
assert.strictEqual(ctx.screenOpenTimeframe('15m', 'weekly'), '15m');
assert.strictEqual(ctx.screenOpenTimeframe('5m', '5m'), '5m');
assert.strictEqual(ctx.screenOpenTimeframe('daily', 'daily'), 'daily');
assert.strictEqual(ctx.screenOpenTimeframe(undefined, '30m'), '30m');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_stale_market_bars_abort(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  SCREEN: { bars: new Map(), barsGeneration: 0 },
  isIntradayTimeframe: () => false,
  intradaySessions: () => 0,
  apiQ: async () => {
    ctx.SCREEN.barsGeneration += 1;
    return { bars: [['2026-11-10', 1, 1, 1, 1, 1, 100]], weekly: [] };
  },
};
vm.createContext(ctx);
vm.runInContext(fn('staleMarketDataError'), ctx);
vm.runInContext(fn('screenBars'), ctx);
(async () => {
  let stale = false;
  try {
    await ctx.screenBars('NVDA', 'daily');
  } catch (error) {
    stale = error && error.stale === true;
  }
  assert.ok(stale);
  assert.strictEqual(ctx.SCREEN.bars.size, 0);
})().catch((error) => { console.error(error); process.exit(1); });
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screen_bars_dedupes_and_reuses_wider_cache(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
let calls = 0;
let release = null;
const ctx = {
  SCREEN: { bars: new Map(), barRequests: new Map(), barsGeneration: 0 },
  isIntradayTimeframe: () => false,
  apiQ: () => {
    calls += 1;
    return new Promise((resolve) => {
      release = () => resolve({
        bars: [['2026-11-20', 90, 95, 89, 93, 93, 1000]],
        weekly: [['2026-11-20', 90, 95, 89, 93, 93, 5000]],
      });
    });
  },
};
vm.createContext(ctx);
vm.runInContext(fn('screenBars'), ctx);
(async () => {
  const first = ctx.screenBars('GPN', 'daily', 0, 2000);
  const second = ctx.screenBars('GPN', 'daily', 0, 260);
  assert.strictEqual(calls, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.deepStrictEqual(a, b);
  const small = await ctx.screenBars('GPN', 'daily', 0, 260);
  assert.deepStrictEqual(small, a);
  const weekly = await ctx.screenBars('GPN', 'weekly', 0, 260);
  assert.deepStrictEqual(weekly, [['2026-11-20', 90, 95, 89, 93, 93, 5000]]);
  assert.strictEqual(calls, 1);
})().catch((error) => { console.error(error); process.exit(1); });
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_chart_drawings_migrate_to_one_store_per_ticker(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:function|async function) ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const store = new Map();
const hline = { kind: 'hline', points: [{ time: '2026-11-20', price: 90 }] };
const note = { kind: 'text', points: [{ time: '2026-11-20', price: 92 }], text: 'GPN note' };
const renko = { kind: 'rect', points: [
  { time: '2026-11-20', price: 90 }, { time: '2026-11-21', price: 95 },
] };
store.set('rea-chart-drawings:GPN:daily:candles', JSON.stringify([hline]));
store.set('rea-chart-drawings:GPN:1h:candles', JSON.stringify([hline, note]));
store.set('rea-chart-drawings:GPN:daily:renko', JSON.stringify([renko]));
const ctx = {
  localStorage: {
    get length() { return store.size; },
    key(index) { return [...store.keys()][index] ?? null; },
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, value); },
  },
};
vm.createContext(ctx);
vm.runInContext(fn('chartDrawingsKey'), ctx);
vm.runInContext(fn('legacyChartDrawingsKeys'), ctx);
vm.runInContext(fn('readChartDrawings'), ctx);
const timeItems = ctx.readChartDrawings('GPN', 'daily', 'candles');
assert.deepStrictEqual(JSON.parse(JSON.stringify(timeItems.map((item) => item.kind))),
  ['hline', 'text']);
assert.ok(store.has('rea-chart-drawings:v2:GPN:time'));
const renkoItems = ctx.readChartDrawings('GPN', 'daily', 'renko');
assert.deepStrictEqual(JSON.parse(JSON.stringify(renkoItems.map((item) => item.kind))),
  ['rect']);
assert.ok(store.has('rea-chart-drawings:v2:GPN:renko'));
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_advanced_prefetch_plan_covers_template_and_direction(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  ADVANCED_PREFETCH_AHEAD: 3,
  ADVANCED: {
    symbol: 'BBB', range: '1Y', navDirection: 1,
    navSymbols: ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'],
    splits: [
      { interval: 'daily', range: '1Y', chartViz: 'off',
        chartType: 'candles', indicators: { rs: true } },
      { interval: '1h', range: '1M', chartViz: 'dz',
        chartType: 'candles', indicators: { rs: false } },
    ],
  },
  normalizeInterval: (value) => value,
  isIntradayTimeframe: (value) => value === '1h',
  intradayChartSessions: () => 20,
};
vm.createContext(ctx);
vm.runInContext(fn('advancedPrefetchPlan'), ctx);
const forward = ctx.advancedPrefetchPlan(7);
assert.deepStrictEqual(JSON.parse(JSON.stringify(forward.map((task) => task.symbol))),
  ['CCC', 'CCC', 'DDD', 'DDD', 'EEE', 'EEE']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(forward.map((task) => task.interval))),
  ['daily', '1h', 'daily', '1h', 'daily', '1h']);
assert.strictEqual(forward[0].sessions, 0);
assert.strictEqual(forward[1].sessions, 20);
assert.strictEqual(forward[0].rs, true);
assert.strictEqual(forward[1].chartViz, 'dz');
assert.strictEqual(forward[0].generation, 7);
ctx.ADVANCED.navDirection = -1;
const back = ctx.advancedPrefetchPlan(8);
assert.deepStrictEqual(JSON.parse(JSON.stringify(back.map((task) => task.symbol))),
  ['AAA', 'AAA']);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_macd_histogram_divergences(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        indicators = ROOT / "viewer/static/chart-indicators.js"
        script = """
global.window = {};
require(%s);
const assert = require('assert');
const CI = window.ChartIndicators;

function path(segments) {
  const out = []; let value = segments[0][1];
  for (const [count, target] of segments) {
    for (let i = 0; i < count; i += 1) {
      value += (target - value) / (count - i);
      out.push(value);
    }
  }
  return out;
}
function pack(closes) {
  return {
    closes,
    highs: closes.map((c) => c + 1),
    lows: closes.map((c) => c - 1),
    dates: closes.map((_, i) => `d${String(i).padStart(4, '0')}`),
  };
}
const div = (p) => CI.macdDivergences(p.highs, p.lows, p.closes, p.dates);

const bull = pack(path([[40, 100], [10, 80], [12, 95], [18, 78], [12, 100]]));
const bear = pack(path([[40, 100], [10, 120], [12, 105], [18, 122], [12, 100]]));

for (const [p, kind] of [[bull, 'bull'], [bear, 'bear']]) {
  const events = div(p);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].kind, kind);
  assert.strictEqual(events[0].from.index, 49);
  assert.strictEqual(events[0].to.index, 79);
  assert.strictEqual(events[0].confirmIndex, 79);
}
const [bullEvent] = div(bull);
assert.ok(bullEvent.to.v > bullEvent.from.v);
assert.ok(bullEvent.from.v < 0 && bullEvent.to.v < 0);
assert.ok(bullEvent.to.price < bullEvent.from.price);
const [bearEvent] = div(bear);
assert.ok(bearEvent.to.v < bearEvent.from.v);
assert.ok(bearEvent.from.v > 0 && bearEvent.to.v > 0);
assert.ok(bearEvent.to.price > bearEvent.from.price);

// A series ending at the trough cannot prove the turn yet.
assert.strictEqual(div({ ...bull,
  highs: bull.highs.slice(0, 80), lows: bull.lows.slice(0, 80),
  closes: bull.closes.slice(0, 80), dates: bull.dates.slice(0, 80) }).length, 0);

// One-sided shapes never produce two same-polarity waves.
const wrongSide = pack(path([[40, 100], [12, 78], [2, 79], [25, 76], [12, 100]]));
assert.strictEqual(div(wrongSide).length, 0);
const shallow = pack(path([[40, 100], [10, 80], [6, 84], [18, 78], [12, 100]]));
assert.strictEqual(div(shallow).length, 0);

const flat = pack(new Array(90).fill(100));
assert.strictEqual(div(flat).length, 0);
""" % json.dumps(str(indicators))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_macd_divergence_connectors(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fn('drawMacdDivergences'), ctx);

const calls = [];
const chart = {
  addSeries(ctor, options, pane) {
    const series = { options, pane, data: [], setData(data) { this.data = data; } };
    calls.push(series);
    return series;
  },
};
const L = { LineSeries: function () {}, LineStyle: { Dashed: 2 } };
const colors = { up: '#00ff00', down: '#ff0000' };
const dates = new Set(['d1', 'd2', 'd3', 'd4']);
const events = [
  { kind: 'bull', from: { d: 'd1', v: -2 }, to: { d: 'd3', v: -1 } },
  { kind: 'bear', from: { d: 'd2', v: 1.5 }, to: { d: 'd4', v: 0.5 } },
  { kind: 'bull', from: { d: 'off-screen', v: -3 }, to: { d: 'd4', v: -2 } },
];
ctx.drawMacdDivergences(chart, 2, events, dates, colors, L);
assert.strictEqual(calls.length, 4);
assert.ok(calls.every((call) => call.pane === 2));

const connectors = calls.filter((call) => call.options.lineStyle === 2);
assert.strictEqual(connectors.length, 2);
assert.deepStrictEqual(JSON.parse(JSON.stringify(connectors[0].data)), [
  { time: 'd1', value: -2 }, { time: 'd3', value: -1 },
]);
assert.strictEqual(connectors[0].options.color, colors.up);
assert.deepStrictEqual(JSON.parse(JSON.stringify(connectors[1].data)), [
  { time: 'd2', value: 1.5 }, { time: 'd4', value: 0.5 },
]);
assert.strictEqual(connectors[1].options.color, colors.down);

const dots = calls.filter((call) => call.options.lineVisible === false);
assert.strictEqual(dots.length, 2);
const bullDots = dots.find((call) => call.options.color === colors.up);
assert.deepStrictEqual(JSON.parse(JSON.stringify(bullDots.data)), [
  { time: 'd1', value: -2 }, { time: 'd3', value: -1 },
]);
const bearDots = dots.find((call) => call.options.color === colors.down);
assert.deepStrictEqual(JSON.parse(JSON.stringify(bearDots.data)), [
  { time: 'd2', value: 1.5 }, { time: 'd4', value: 0.5 },
]);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_signal_alert_keeps_pending_timeframe(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}

const ctx = {
  SCREEN_SIGNAL_RAIL: [
    { id: 'macd', label: 'MACD', kind: 'alerts', group: 'macd' },
  ],
  SCREEN: {
    filters: { alerts: ['dss.bear'], timeframe: 'daily' },
    alertRows: [{ indicator: 'dss', alert: 'dss.bear' }],
    signalOpen: 'macd',
  },
  // The form still holds the not-yet-submitted Weekly choice.
  screenFiltersFromForm: () => ({
    alerts: ['dss.bear'], timeframe: 'weekly',
  }),
  alertRowsFromKeys: (keys) => keys.map((key) => ({
    indicator: key.split('.')[0], alert: key,
  })),
  normalizeTimeframe: (value) => (value === 'weekly' ? 'weekly' : 'daily'),
  markScreenDirty: () => { ctx.dirty = true; },
  renderScreenForm: () => {},
  renderScreenSignals: () => {},
};
vm.createContext(ctx);
vm.runInContext(fn('syncScreenTimeframe'), ctx);
vm.runInContext(fn('applyScreenSignal'), ctx);

ctx.applyScreenSignal('macd', 'macd.bull');
assert.strictEqual(ctx.SCREEN.filters.timeframe, 'weekly');
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.SCREEN.filters.alerts)),
  ['dss.bear', 'macd.bull']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.SCREEN.alertRows)), [
  { indicator: 'dss', alert: 'dss.bear' },
  { indicator: 'macd', alert: 'macd.bull' },
]);
assert.strictEqual(ctx.dirty, true);

ctx.syncScreenTimeframe({ name: 'timeframe', value: 'daily' });
assert.strictEqual(ctx.SCREEN.filters.timeframe, 'daily');
assert.strictEqual(ctx.SCREEN.interval, 'daily');
ctx.syncScreenTimeframe({ name: 'timeframe', value: 'weekly' });
assert.strictEqual(ctx.SCREEN.filters.timeframe, 'weekly');
assert.strictEqual(ctx.SCREEN.interval, 'weekly');
ctx.syncScreenTimeframe({ name: 'minPrice', value: 'daily' });
assert.strictEqual(ctx.SCREEN.filters.timeframe, 'weekly');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)


    def test_screen_formula_highlights_send_timeframe(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  SCREEN: { activeId: null, filters: { timeframe: 'weekly' }, interval: 'weekly' },
  SCREEN_HIGHLIGHT_CACHE: new Map(),
  normalizeTimeframe: (value) => (value === 'weekly' ? 'weekly' : 'daily'),
  normalizeInterval: (value) => (value === 'weekly' ? 'weekly' : 'daily'),
  requests: [],
  api: async (_path, opts) => {
    ctx.requests.push(JSON.parse(opts.body));
    return { dates: ['d1'] };
  },
};
vm.createContext(ctx);
vm.runInContext(fn('screenFormulaDates'), ctx);
(async () => {
  const dates = await ctx.screenFormulaDates(
    { symbol: 'NVDA' }, [{ formula: 'C > 1' }]);
  assert.deepStrictEqual(dates, ['d1']);
  assert.strictEqual(ctx.requests[0].timeframe, 'weekly');
  ctx.SCREEN.filters.timeframe = 'daily';
  ctx.SCREEN.interval = 'daily';
  await ctx.screenFormulaDates({ symbol: 'NVDA' }, [{ formula: 'C > 1' }]);
  assert.strictEqual(ctx.requests[1].timeframe, 'daily');
  // The chart interval, not the screen timeframe, decides the evaluation.
  ctx.SCREEN.filters.timeframe = 'daily';
  ctx.SCREEN.interval = 'weekly';
  await ctx.screenFormulaDates({ symbol: 'NVDA' }, [{ formula: 'C > 2' }]);
  assert.strictEqual(ctx.requests[2].timeframe, 'weekly');
  assert.strictEqual(ctx.requests.length, 3);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)


    def test_macd_event_background_bands(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fn('macdEventHighlights'), ctx);
vm.runInContext(fn('macdEventColor'), ctx);
vm.runInContext(fn('drawMacdEventBands'), ctx);

const bars = Array.from({ length: 6 }, (_, i) => [`d${i}`, 1, 2, 0.5, 1, 1, 1]);
const values = {
  macd: [-1, -0.5, 0.5, 1.0, 0.5, -0.5],
  signal: [-0.8, -0.6, -0.2, 0.4, 0.8, 0.2],
  hist: [-1, -0.8, -0.9, 0.2, 0.1, -0.3],
  divergences: [
    { kind: 'bull', confirmIndex: 1 },
    { kind: 'bear', confirmIndex: 3 },
  ],
};
const visible = new Set(['d1', 'd2', 'd3', 'd4']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(
  ctx.macdEventHighlights(values, bars, visible))), [
  { time: 'd1', kind: 'divBull' },
  { time: 'd2', kind: 'divBullHold' },
  { time: 'd3', kind: 'divBear' },
  { time: 'd4', kind: 'divBearHold' },
]);
// A hold bar outside the visible window is dropped.
assert.deepStrictEqual(JSON.parse(JSON.stringify(
  ctx.macdEventHighlights(values, bars, new Set(['d1', 'd3', 'd4'])))), [
  { time: 'd1', kind: 'divBull' },
  { time: 'd3', kind: 'divBear' },
  { time: 'd4', kind: 'divBearHold' },
]);

const calls = [];
const chart = {
  addSeries(ctor, options, pane) {
    const series = { options, pane, data: [], setData(data) { this.data = data; } };
    calls.push(series);
    return series;
  },
};
const palette = { withAlpha: (color, alpha) => `${color}@${alpha}` };
const colors = { up: '#0f0', down: '#f00' };
ctx.drawMacdEventBands(chart, 3, bars, values, visible, colors, palette,
  { HistogramSeries: function () {} });
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0].pane, 3);
assert.strictEqual(calls[0].options.autoscaleInfoProvider(), null);
assert.strictEqual(calls[0].options.lastValueVisible, false);
assert.strictEqual(calls[0].data.length, 4);
assert.strictEqual(calls[0].data[0].color, '#0f0@0.2');
assert.strictEqual(calls[0].data[1].color, '#0f0@0.1');
assert.strictEqual(calls[0].data[2].color, '#f00@0.2');
assert.strictEqual(calls[0].data[3].color, '#f00@0.1');
assert.ok(calls[0].data.every((item) => item.value === calls[0].data[0].value));

const empty = [];
ctx.drawMacdEventBands({ addSeries: (c, o, p) => empty.push(o) }, 3, bars,
  { ...values, divergences: [] }, new Set(), colors, palette,
  { HistogramSeries: function () {} });
assert.strictEqual(empty.length, 0);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_default_moving_averages_follow_timeframe(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const calls = [];
const ctx = {
  isIntradayTimeframe: (value) => ['5m', '15m', '30m', '1h', '2h', '195m']
    .includes(value),
  screenEma: () => { calls.push('ema'); return [{ time: 'ema' }]; },
  screenSma: () => { calls.push('sma'); return [{ time: 'sma' }]; },
};
vm.createContext(ctx);
vm.runInContext(fn('screenDefaultMa'), ctx);
assert.strictEqual(ctx.screenDefaultMa([], 21, '1h')[0].time, 'ema');
assert.strictEqual(ctx.screenDefaultMa([], 21, 'daily')[0].time, 'sma');
assert.strictEqual(ctx.screenDefaultMa([], 21, 'weekly')[0].time, 'sma');
assert.deepStrictEqual(calls, ['ema', 'sma', 'sma']);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_chart_pane_interval_prefers_container_dataset(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  normalizeInterval: (value) => ['5m', '15m', '30m', '1h', '2h', '195m',
    'daily', 'weekly'].includes(value) ? value : 'daily',
};
vm.createContext(ctx);
vm.runInContext(fn('chartPaneInterval'), ctx);
assert.strictEqual(ctx.chartPaneInterval(
  { dataset: { screenChartInterval: 'daily' } }, '1h'), 'daily');
assert.strictEqual(ctx.chartPaneInterval(
  { dataset: { screenChartInterval: '1h' } }, 'daily'), '1h');
assert.strictEqual(ctx.chartPaneInterval({ dataset: {} }, 'weekly'), 'weekly');
assert.strictEqual(ctx.chartPaneInterval({}, 'weekly'), 'weekly');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_chart_indicator_controls_html(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  SCREEN_CHART_VIZ_DEFS: [['off', 'Candles'], ['dz', 'DZ'],
    ['ravi', 'RAVI'], ['effort', 'Effort Score']],
  SCREEN_INDICATOR_DEFS: [['guppy', 'Guppy'], ['weis', 'Weis'],
    ['macd', 'MACD'], ['avwap', 'AVWAP'], ['kst', 'KST'],
    ['kstExtras', 'KST Extras']],
  SCREEN_AVWAP_ANCHORS: [['1y-high', '1Y high'], ['1y-low', '1Y low']],
};
vm.createContext(ctx);
vm.runInContext(fn('chartIndicatorControlsHtml'), ctx);
const state = {
  chartViz: 'dz',
  chartHighlight: true,
  avwapAnchor: '1y-low',
  chartIndicators: {
    guppy: true, weis: false, macd: true, avwap: true,
    kst: false, kstExtras: true,
  },
};
const stocks = ctx.chartIndicatorControlsHtml(
  state, 'stocks', { highlight: false });
assert.ok(stocks.includes('id="stocks-chart-viz"'));
assert.ok(stocks.includes('value="dz" selected'));
assert.ok(stocks.includes('data-chart-indicator="guppy"'));
assert.ok(stocks.includes('data-chart-indicator="macd"'));
assert.ok(!stocks.includes('data-chart-highlight'));
assert.ok(!stocks.includes('data-chart-indicator="kstExtras"'));
assert.ok(stocks.includes('id="stocks-avwap-anchor"'));
assert.ok(/value="1y-low"\\s+selected/.test(stocks));
const withKst = ctx.chartIndicatorControlsHtml(
  { ...state, chartIndicators: { ...state.chartIndicators, kst: true } },
  'stocks', { highlight: false });
assert.ok(withKst.includes('data-chart-indicator="kstExtras"'));
const screen = ctx.chartIndicatorControlsHtml(
  { ...state, chartIndicators: { ...state.chartIndicators, avwap: false } },
  'screen', { highlight: true });
assert.ok(screen.includes('data-chart-highlight'));
assert.ok(screen.includes('id="screen-chart-viz"'));
assert.ok(!screen.includes('id="screen-avwap-anchor"'));
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_advanced_split_symbols_are_shared(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  ADVANCED: {
    symbol: 'AAPL',
    splits: [{ symbol: 'AAPL' }, { symbol: 'MSFT' }, { symbol: '' }],
  },
};
vm.createContext(ctx);
vm.runInContext(fn('shareAdvancedSymbol'), ctx);
assert.strictEqual(ctx.shareAdvancedSymbol('nvda'), 'NVDA');
assert.strictEqual(ctx.ADVANCED.symbol, 'NVDA');
assert.deepStrictEqual(
  ctx.ADVANCED.splits.map((split) => split.symbol),
  ['NVDA', 'NVDA', 'NVDA']);
assert.strictEqual(ctx.shareAdvancedSymbol('  '), 'NVDA');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_split_watermark_tracks_symbol(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const nodes = {
  '.chart-split-symbol': {
    textContent: 'AAPL',
    set innerHTML(v) { this.textContent = v; },
  },
  '.screen-chart-watermark': { textContent: 'AAPL' },
  '.chart-split-meta': { textContent: '' },
  '.chart-split-sector': { textContent: '', title: '' },
  '[data-split-labels]': { innerHTML: '', querySelectorAll: () => [] },
};
const section = {
  querySelector(selector) { return nodes[selector] || null; },
};
const metas = {
  MSFT: { symbol: 'MSFT', sectors: ['Technology'], sections: ['Software'],
    themes: ['Artificial Intelligence'] },
  NVDA: { symbol: 'NVDA', sectors: ['Technology'],
    sections: ['Semiconductors'], themes: ['Artificial Intelligence'] },
};
const ctx = {
  SPLITS: [{ section, pop: null }],
  ADVANCED: { splits: [{ symbol: 'MSFT', interval: 'daily', range: '1Y' }] },
  htmlEsc: (value) => String(value),
  sugarMark: () => "",
  splitIntervalLabel: () => 'D',
  advancedMetaFor: (symbol) => metas[symbol] || null,
  advancedMetaShort: (meta) => (meta
    ? [meta.sectors[0], meta.sections[0]].join(' · ') : ''),
  advancedMetaLabel: (meta) => (meta
    ? [meta.sectors[0], meta.sections[0], meta.themes[0]].join(' · ') : ''),
  advancedMetaFull: (meta) => (meta
    ? [meta.sectors[0], meta.sections[0], meta.themes[0]].join(' · ') : ''),
  screenChartLabelChips: (symbol) =>
    `<button data-screen-watchlist>${symbol}</button>`,
  bindSplitWatchlistButtons: () => {},
};
vm.createContext(ctx);
vm.runInContext(fn('updateSplitHeader'), ctx);
ctx.updateSplitHeader(0);
assert.strictEqual(nodes['.chart-split-symbol'].textContent, 'MSFT');
assert.strictEqual(nodes['.screen-chart-watermark'].textContent, 'MSFT');
assert.strictEqual(nodes['.chart-split-meta'].textContent, 'D · 1Y');
assert.strictEqual(nodes['.chart-split-sector'].textContent,
  'Technology · Software');
assert.ok(nodes['[data-split-labels]'].innerHTML.includes('data-screen-watchlist'));

ctx.ADVANCED.splits[0].symbol = 'NVDA';
ctx.updateSplitHeader(0);
assert.strictEqual(nodes['.chart-split-symbol'].textContent, 'NVDA');
assert.strictEqual(nodes['.screen-chart-watermark'].textContent, 'NVDA');
assert.strictEqual(nodes['.chart-split-sector'].textContent,
  'Technology · Semiconductors');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_split_click_activates_split(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const calls = [];
const split = {
  index: 2,
  section: {},
  header: {},
  pop: { onclick: null },
};
const ctx = {
  activateSplit: (index) => calls.push(`activate:${index}`),
  toggleSplitWindow: (index) => calls.push(`pop:${index}`),
};
vm.createContext(ctx);
vm.runInContext(fn('wireSplit'), ctx);
ctx.wireSplit(split);
assert.strictEqual(typeof split.section.onclick, 'function');
split.section.onclick({ target: { closest: () => null } });
assert.deepStrictEqual(calls, ['activate:2']);
split.section.onclick({ target: { closest: (selector) =>
  selector.includes('[data-screen-watchlist]') ? {} : null } });
split.section.onclick({ target: { closest: (selector) =>
  selector.includes('[data-split-pop]') ? {} : null } });
assert.deepStrictEqual(calls, ['activate:2']);
split.pop.onclick({ stopPropagation: () => {} });
assert.deepStrictEqual(calls, ['activate:2', 'pop:2']);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_sugar_babies_nav_and_universe_key(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        source = app.read_text(encoding="utf-8")
        html = (ROOT / "viewer/static/index.html").read_text(encoding="utf-8")
        self.assertIn('data-view="sugarbabies"', html)
        self.assertIn('id="stocks-title"', html)
        self.assertIn("&universe=${universe}", source)
        self.assertIn('return { view: "sugarbabies" }', source)
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  STOCKS: { universe: 'sugarbabies', timeframe: 'daily' },
  ME: { role: 'admin', sections: [] },
  location: { hash: '#/sugarbabies' },
};
vm.createContext(ctx);
for (const name of ['stocksTimeframe', 'stocksListKey',
  'parseHash', 'sectionAllowed']) {
  vm.runInContext(fn(name), ctx);
}
assert.strictEqual(ctx.stocksListKey(), 'sugarbabies:daily');
ctx.STOCKS.timeframe = 'weekly';
assert.strictEqual(ctx.stocksListKey(), 'sugarbabies:weekly');
assert.strictEqual(ctx.stocksListKey('all', 'daily'), 'all:daily');
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.parseHash())),
  { view: 'sugarbabies' });
assert.strictEqual(ctx.sectionAllowed('sugarbabies'), true);
assert.strictEqual(ctx.sectionAllowed('stocks'), true);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_advanced_meta_labels(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {};
vm.createContext(ctx);
for (const name of ['advancedMetaParts', 'advancedMetaLabel',
  'advancedMetaFull', 'advancedMetaShort']) {
  vm.runInContext(fn(name), ctx);
}
const meta = {
  symbol: 'NVDA',
  sectors: ['Technology'],
  sections: ['Semiconductors'],
  themes: ['Artificial Intelligence'],
  themeSections: ['AI Infrastructure'],
};
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.advancedMetaParts(meta))),
  ['Technology', 'Semiconductors', 'Artificial Intelligence', 'AI Infrastructure']);
assert.strictEqual(ctx.advancedMetaShort(meta), 'Technology · Semiconductors');
assert.strictEqual(ctx.advancedMetaLabel(meta),
  'Technology · Semiconductors · Artificial Intelligence · AI Infrastructure');
assert.strictEqual(ctx.advancedMetaFull(meta),
  'Technology · Semiconductors · Artificial Intelligence · AI Infrastructure');
const single = {
  symbol: 'AAPL', sector: 'Technology', section: 'Consumer Electronics',
};
assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.advancedMetaParts(single))),
  ['Technology', 'Consumer Electronics']);
const many = {
  symbol: 'NVDA', sectors: ['Technology'], sections: ['Semiconductors'],
  themes: ['AI', 'Cloud', 'Robotics'],
  themeSections: ['Infrastructure', 'Compute'],
};
assert.strictEqual(ctx.advancedMetaLabel(many),
  'Technology · Semiconductors · AI · Infrastructure');
assert.strictEqual(ctx.advancedMetaShort(many), 'Technology · Semiconductors');
assert.strictEqual(ctx.advancedMetaFull(many),
  'Technology · Semiconductors · AI · Cloud · Robotics · Infrastructure · Compute');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_detached_split_reflow(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.search(new RegExp('^(?:async )?function ' + name + '\\\\(', 'm'));
  const rest = src.slice(start);
  const end = rest.search(/\\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
}
const root = {
  children: [],
  appendChild(node) {
    node.parentNode = root;
    root.children.push(node);
    return node;
  },
  querySelector(selector) {
    if (selector !== '.chart-splits-empty') return null;
    return root.children.find((child) => child.className === 'chart-splits-empty')
      || null;
  },
};
const ctx = {
  SPLITS: [],
  document: {
    createElement: () => ({
      className: '', textContent: '', parentNode: null,
      remove() {
        const parent = this.parentNode;
        if (!parent) return;
        const index = parent.children.indexOf(this);
        if (index >= 0) parent.children.splice(index, 1);
        this.parentNode = null;
      },
    }),
  },
  $: () => ({ querySelector: (selector) =>
    (selector === '.chart-splits' ? root : null) }),
};
vm.createContext(ctx);
vm.runInContext(fn('splitInsertBeforeNode'), ctx);
vm.runInContext(fn('updateDetachedEmptyState'), ctx);

const popupDoc = {};
const docked1 = { section: { parentNode: root }, window: null };
const docked2 = { section: { parentNode: root }, window: null };
const popped = { section: { parentNode: popupDoc }, window: popupDoc };
ctx.SPLITS = [popped, docked1, docked2];
ctx.updateDetachedEmptyState();
assert.strictEqual(root.querySelector('.chart-splits-empty'), null);
assert.strictEqual(ctx.splitInsertBeforeNode(0), docked1.section);
assert.strictEqual(ctx.splitInsertBeforeNode(1), docked2.section);

ctx.SPLITS = [popped];
ctx.updateDetachedEmptyState();
const empty = root.querySelector('.chart-splits-empty');
assert.ok(empty);
assert.strictEqual(empty.textContent, 'All charts are open in separate windows.');
ctx.updateDetachedEmptyState();
assert.strictEqual(root.children.filter((child) =>
  child.className === 'chart-splits-empty').length, 1);
assert.strictEqual(ctx.splitInsertBeforeNode(0), null);

ctx.SPLITS = [docked1];
ctx.updateDetachedEmptyState();
assert.strictEqual(root.querySelector('.chart-splits-empty'), null);
assert.strictEqual(root.children.length, 0);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_chart_marker_labels_and_store(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        markers = ROOT / "viewer/static/chart-markers.js"
        script = """
global.window = {};
require(%s);
const assert = require('assert');
const CM = window.ChartMarkers;

const bar = { id: 1, symbol: 'AAPL', interval: 'daily', kind: 'bar',
  start_time: '2026-11-20', end_time: '', name: '', color: '#f0c36b' };
assert.strictEqual(CM.whenFor('daily', bar), '2026-11-20');
assert.strictEqual(CM.labelFor('daily', bar), '2026-11-20');
assert.strictEqual(CM.labelFor('daily', { ...bar, name: 'Bull flag' }),
  'Bull flag');

const region = { ...bar, kind: 'region', start_time: '2026-11-18',
  end_time: '2026-11-20' };
assert.strictEqual(CM.whenFor('daily', region),
  '2026-11-18 → 2026-11-20');

const hourly = { ...bar, interval: '1h', start_time: '1763742600' };
assert.strictEqual(CM.whenFor('1h', hourly), '2025-11-21 11:30');
assert.strictEqual(CM.dateFor('daily', '2026-11-20'), '2026-11-20');
assert.strictEqual(CM.dateFor('1h', '1763742600'), '2025-11-21');

CM.setData([bar, region]);
assert.strictEqual(CM.getData().length, 2);
const seen = [];
const off = CM.subscribe((items) => seen.push(items.length));
CM.setData([bar]);
assert.deepStrictEqual(seen, [1]);
off();
CM.setData([bar, region]);
assert.deepStrictEqual(seen, [1]);
""" % json.dumps(str(markers))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_stocks_liquidity_filters(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        source = app.read_text(encoding="utf-8")
        self.assertIn("sqzLiquid: true", source)
        self.assertIn("lmacdLiquid: true", source)
        self.assertIn("rocLiquid: true", source)
        self.assertIn("STOCK_ROC_MIN_ADR = 2.5", source)
        self.assertIn("on: true, interval: STOCK_SQZ_DEFAULT", source)
        self.assertIn("function maybeLoadRocSqzStates()", source)
        self.assertIn("queueMicrotask(maybeLoadRocSqzStates)", source)
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.indexOf('function ' + name + '(');
  const rest = src.slice(start);
  let end = rest.indexOf('\\nfunction ');
  const asyncNext = rest.indexOf('\\nasync function ');
  if (asyncNext !== -1 && (end === -1 || asyncNext < end)) end = asyncNext;
  return end < 0 ? rest : rest.slice(0, end);
}
const rows = [
  { symbol: 'AAA', adr: 4.5, dollarVolume: 3_000_000, sectors: ['Tech'] },
  { symbol: 'BBB', adr: 3.5, dollarVolume: 3_000_000, sectors: ['Tech'] },
  { symbol: 'CCC', adr: 4.5, dollarVolume: 1_000_000, sectors: ['Tech'] },
  { symbol: 'DDD', adr: 5, dollarVolume: null, sectors: ['Tech'] },
];
const ctx = {
  STOCKS: { tab: 'sqz', sqzLiquid: true, lmacdLiquid: true,
    rocLiquid: true, sector: '', query: '', list: rows },
  STOCK_SQZ_MIN_ADR: 4.0,
  STOCK_SQZ_MIN_DOLLAR_VOLUME: 2_000_000,
  STOCK_LMACD_MIN_ADR: 3.5,
  STOCK_LMACD_MIN_DOLLAR_VOLUME: 2_000_000,
  STOCK_ROC_MIN_ADR: 2.5,
  STOCK_ROC_MIN_DOLLAR_VOLUME: 2_000_000,
  htmlEsc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
      "'": '&#39;' }[c])),
  stockSector: (row) => (row.sectors || [])[0] || '',
  stockIndustry: () => '',
};
vm.createContext(ctx);
for (const name of ['stockFiltered', 'stockLiquiditySpec',
  'stockLiquidityLabel', 'stocksLiquidityFilterHtml']) {
  vm.runInContext(fn(name), ctx);
}
// SQZ keeps its stricter ADR and dollar-volume gate.
assert.deepStrictEqual(ctx.stockFiltered().map((row) => row.symbol), ['AAA']);
ctx.STOCKS.sqzLiquid = false;
assert.strictEqual(ctx.stockFiltered().length, 4);
ctx.STOCKS.sqzLiquid = true;
ctx.STOCKS.tab = 'rt';
assert.strictEqual(ctx.stockFiltered().length, 4,
  'liquidity filters only apply to tabs that declare one');

// Linda MACD uses its own thresholds, strict on both bounds.
ctx.STOCKS.tab = 'lmacd';
assert.deepStrictEqual(ctx.stockFiltered().map((row) => row.symbol), ['AAA']);
ctx.STOCKS.lmacdLiquid = false;
assert.strictEqual(ctx.stockFiltered().length, 4);
ctx.STOCKS.lmacdLiquid = true;

const html = ctx.stocksLiquidityFilterHtml();
assert.ok(html.includes('data-stocks-liquid-filter'));
assert.ok(html.includes('ADR &gt; 3.5'));
assert.ok(html.includes('$Vol &gt; $2M'));
assert.ok(html.includes('checked'), 'enabled by default');
assert.ok(!html.includes('disabled'), 'dollar volume is available');
ctx.STOCKS.list = [{ symbol: 'AAA', adr: 4.5, dollarVolume: null }];
const unavailable = ctx.stocksLiquidityFilterHtml();
assert.ok(unavailable.includes('disabled'));
assert.ok(unavailable.includes('Refresh signals'));
ctx.STOCKS.list = rows;

// ROC combines an ADR gate with dollar volume.
ctx.STOCKS.tab = 'roc';
ctx.STOCKS.list = rows.concat([
  { symbol: 'EEE', adr: 2.0, dollarVolume: 3_000_000, sectors: ['Tech'] },
]);
assert.deepStrictEqual(ctx.stockFiltered().map((row) => row.symbol),
  ['AAA', 'BBB']);
ctx.STOCKS.rocLiquid = false;
assert.strictEqual(ctx.stockFiltered().length, 5);
ctx.STOCKS.rocLiquid = true;
const rocHtml = ctx.stocksLiquidityFilterHtml();
assert.ok(rocHtml.includes('ADR &gt; 2.5'));
assert.ok(rocHtml.includes('$Vol &gt; $2M'));
assert.ok(!rocHtml.includes('disabled'), 'dollar volume is available');
ctx.STOCKS.list = rows;

ctx.STOCKS.tab = 'rt';
assert.strictEqual(ctx.stocksLiquidityFilterHtml(), '');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_stock_section_accent_hint(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.indexOf('function ' + name + '(');
  const rest = src.slice(start);
  let end = rest.indexOf('\\nfunction ');
  const asyncNext = rest.indexOf('\\nasync function ');
  if (asyncNext !== -1 && (end === -1 || asyncNext < end)) end = asyncNext;
  return end < 0 ? rest : rest.slice(0, end);
}
const colors = { 0: '#00e676', 1: '#94a3b8', 2: '#f23645', 3: '#ff9800' };
const ctx = {
  STOCKS: { tab: 'sqz' },
  currentTheme: () => 'dark',
  stockGroupTone: () => 'flat',
  window: { ChartTtm: { ttmSqueezeColor: (state) => colors[state] } },
};
vm.createContext(ctx);
vm.runInContext(fn('stockSectionAccent'), ctx);
assert.strictEqual(ctx.stockSectionAccent('High squeeze'), '#ff9800');
assert.strictEqual(ctx.stockSectionAccent('Mid squeeze'), '#f23645');
assert.strictEqual(ctx.stockSectionAccent('Low squeeze'), '#94a3b8');
assert.strictEqual(ctx.stockSectionAccent('No squeeze'), '#00e676');
assert.strictEqual(ctx.stockSectionAccent('A-class bullish squeeze'), '#2ea86b');
assert.strictEqual(ctx.stockSectionAccent('TTM bearish divergence'), '#d95f5f');
assert.strictEqual(ctx.stockSectionAccent('SQZ active'), '#f59e0b');
ctx.STOCKS.tab = 'macd';
ctx.stockGroupTone = (label) => label.includes('Buy') ? 'up'
  : label.includes('Sell') ? 'down' : 'flat';
assert.strictEqual(ctx.stockSectionAccent('Buy'), '#2ea86b');
assert.strictEqual(ctx.stockSectionAccent('Sell'), '#d95f5f');
assert.strictEqual(ctx.stockSectionAccent('Pullback'), '#4da3ff');
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        app_src = app.read_text(encoding="utf-8")
        self.assertIn("--section-accent", app_src)
        self.assertIn("stocks-section-dot", app_src)
        css = (ROOT / "viewer/static/style.css").read_text(encoding="utf-8")
        self.assertIn(".stocks-chart-section-head { position: sticky", css)

    def test_indicator_pane_alert_shading(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.indexOf('function ' + name + '(');
  const rest = src.slice(start);
  let end = rest.indexOf('\\nfunction ');
  const asyncNext = rest.indexOf('\\nasync function ');
  if (asyncNext !== -1 && (end === -1 || asyncNext < end)) end = asyncNext;
  return end < 0 ? rest : rest.slice(0, end);
}
const constStart = src.indexOf('const PANE_ALERT_KEYS');
const constEnd = src.indexOf('function paneAlertTimes', constStart);
const calls = [];
const ctx = {
  SCREEN: { barsGeneration: 0 },
  window: { ChartAlerts: { alertMaskDates(bars, keys) {
    calls.push({ count: bars.length, keys: keys.length });
    return ['2026-01-05', '2026-01-09'];
  } } },
};
vm.createContext(ctx);
vm.runInContext(src.slice(constStart, constEnd), ctx);
vm.runInContext(fn('paneAlertTimes'), ctx);
vm.runInContext(fn('paneAlertPrimitive'), ctx);

const bars = Array.from({ length: 200 }, (_, i) => [
  '2026-01-' + String(i + 1).padStart(2, '0'),
  10, 11, 9, 10.5, 123, 1000]);
const slice = bars.slice(150);
assert.strictEqual(ctx.paneAlertTimes('AAPL', 'daily', bars, 'stoch', slice),
  null, 'panes without alerts are skipped');
const times = ctx.paneAlertTimes('AAPL', 'daily', bars, 'macd', slice);
assert.deepStrictEqual(JSON.parse(JSON.stringify(times)),
  ['2026-01-05', '2026-01-09']);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0].count, 140, 'visible window + 90-bar warm-up');
assert.strictEqual(calls[0].keys, 6, 'all MACD alert paths');
ctx.paneAlertTimes('AAPL', 'daily', bars, 'macd', slice);
assert.strictEqual(calls.length, 1, 'cached by symbol/interval/pane/window');
ctx.window.ChartAlerts.alertMaskDates = () => { throw new Error('boom'); };
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(
    ctx.paneAlertTimes('AAPL', 'weekly', bars, 'dss', slice))), []);

const fills = [];
const context = {
  save() {}, restore() {}, set fillStyle(value) {}, fillRect(x, y, w, h) {
    fills.push([x, y, w, h]);
  },
};
const target = { useMediaCoordinateSpace(callback) {
  callback({ context, mediaSize: { height: 120 } });
} };
const chart = { timeScale: () => ({ options: () => ({ barSpacing: 8 }),
  timeToCoordinate: (time) => (time === '2026-01-05' ? 20
    : time === '2026-01-09' ? 60 : null) }) };
const primitive = ctx.paneAlertPrimitive(['2026-01-05', '2026-01-09', 'x'], 'red');
primitive.attached({ chart });
primitive.paneViews()[0].renderer().draw(target);
assert.deepStrictEqual(fills, [[16, 0, 8, 120], [56, 0, 8, 120]]);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_linda_macd_pane_matches_reference_defaults(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        indicators = ROOT / "viewer/static/chart-indicators.js"
        config = ROOT / "viewer/static/chart-indicator-config.js"
        script = """
const assert = require('assert');
global.window = {};
require(%s);
require(%s);
const CI = window.ChartIndicators;
const closes = Array.from({ length: 60 }, (_, i) => 100 + i);
const series = CI.lindaMacd(closes);
assert.strictEqual(series.hist[23], null);
assert.ok(Math.abs(series.macd[24] - 3.5) < 1e-9);
assert.ok(Math.abs(series.signal[24] - 3.5) < 1e-9);
assert.ok(Math.abs(series.hist[24]) < 1e-9);

const wave = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 6) * 10);
const pivots = CI.lindaMacd(wave);
const strength = 2;
const spots = pivots.signalPivotHigh
  .map((value, index) => ({ value, index }))
  .filter((item) => item.value !== null);
assert.ok(spots.length > 0);
for (const spot of spots) {
  // Markers sit on the pivot bar, not the confirmation bar.
  assert.strictEqual(spot.value, pivots.signal[spot.index]);
  for (let j = spot.index - strength; j <= spot.index + strength; j += 1) {
    if (j === spot.index) continue;
    assert.ok(pivots.signal[j] < spot.value);
  }
}

const spec = window.ChartIndicatorConfig.SPECS
  .find((item) => item.key === 'lmacd');
assert.ok(spec);
assert.deepStrictEqual(window.ChartIndicatorConfig.defaults().lmacd, {
  fast: 3, slow: 10, signal: 16,
  signalPivotStrength: 2, macdPivotStrength: 1,
});
""" % (json.dumps(str(indicators)), json.dumps(str(config)))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_linda_macd_alerts_bundle_exposes_masks(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        bundle = ROOT / "viewer/static/chart-alerts.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
vm.runInThisContext(fs.readFileSync(%s, 'utf8'));
const alerts = ChartAlerts;
assert.ok(alerts && typeof alerts.alertMaskDates === 'function');
const bars = Array.from({ length: 600 }, (_, i) => {
  const close = 100 + Math.sin(i / 7) * 18 + Math.sin(i / 23) * 9 + i * 0.02;
  return { d: `2026-${String(i + 1).padStart(3, '0')}`, o: close,
    h: close + 3.5, l: close - 3.5, c: close, a: close, v: 100000 };
});
for (const key of ['lmacd.signalHighPivot', 'lmacd.macdLowPivot',
  'lmacd.seqHigherLows', 'lmacd.antiActive',
  'lmacd.histogramFlippedBullish', 'lmacd.histogramFlippedBearish',
  'lmacd.firstCrossRecent', 'lmacd.any']) {
  assert.ok(alerts.alertMaskDates(bars, [key]).length > 0, key);
}
assert.deepStrictEqual(alerts.alertMaskDates(bars, ['lmacd.setupActive']), []);
assert.deepStrictEqual(alerts.alertMaskDates(bars, ['lmacd.histogramRising']), []);
assert.deepStrictEqual(alerts.alertMaskDates(bars, ['lmacd.unknown']), []);
""" % json.dumps(str(bundle))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_linda_macd_line_colors_and_width(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        colors = ROOT / "viewer/static/chart-colors.js"
        app = ROOT / "viewer/static/app.js"
        script = """
const assert = require('assert');
global.window = {};
require(%s);
const C = window.ScreenerChartColors;
assert.ok(C && typeof C.chartColors === 'function');
const dark = C.chartColors('dark');
const light = C.chartColors('light');
assert.strictEqual(dark.lmacdLine, '#2fbf71');
assert.strictEqual(dark.lmacdSignal, '#0e74fa');
assert.strictEqual(light.lmacdLine, '#15803d');
assert.strictEqual(light.lmacdSignal, '#1d4ed8');
""" % json.dumps(str(colors))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        app_src = app.read_text(encoding="utf-8")
        self.assertIn('colors.lmacdLine || colors.macdLine', app_src)
        self.assertIn('colors.lmacdSignal || colors.macdSignal', app_src)
        self.assertRegex(
            app_src, r'colors\.lmacdLine \|\| colors\.macdLine, lineWidth: 1')
        self.assertRegex(
            app_src, r'colors\.lmacdSignal \|\| colors\.macdSignal, lineWidth: 2')

    def test_stocks_alert_table_jump_nav_is_wired(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
function fn(name) {
  const start = src.indexOf('function ' + name + '(');
  const rest = src.slice(start);
  let end = rest.indexOf('\\nfunction ');
  const asyncNext = rest.indexOf('\\nasync function ');
  if (asyncNext !== -1 && (end === -1 || asyncNext < end)) end = asyncNext;
  return end < 0 ? rest : rest.slice(0, end);
}
const ctx = {
  STOCK_LMACD_PIVOT_WINDOW: 15,
  STOCK_CAM_TABS: {},
  htmlEsc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
      "'": '&#39;' }[c])),
};
vm.createContext(ctx);
for (const name of ['stockNumber', 'stockRs', 'stockGroups',
  'stockLmacdSignalLow', 'stockLmacdAntiDistance',
  'stockGroupId', 'stockChartGroupId', 'stockJumpHtml',
  'stockCammoSpec', 'stockCammoInterval', 'isCammoTab']) {
  vm.runInContext(fn(name), ctx);
}
const rows = [
  { symbol: 'AAA', rsRating: 90, signals: { lmacd: {
    histogramFlippedBullish: true } } },
  { symbol: 'BBB', rsRating: 80, signals: { lmacd: {
    histogramFlippedBullish: true } } },
  { symbol: 'CCC', rsRating: 70, signals: { lmacd: {
    histogramFlippedBearish: true } } },
];
const groups = ctx.stockGroups('lmacd', rows);
assert.strictEqual(groups.length, 2);
assert.strictEqual(ctx.stockGroupId(1), 'stock-group-1');
const markup = ctx.stockJumpHtml(groups);
assert.ok(markup.includes('data-stock-jump="stock-group-0"'));
assert.ok(markup.includes('data-stock-jump="stock-group-1"'));
assert.ok(markup.includes('Histogram flipped bullish'));
assert.ok(markup.includes('Histogram flipped bearish'));
assert.ok(markup.includes('<small>2</small>'));
assert.ok(markup.includes('<small>1</small>'));
assert.ok(!markup.includes('Histogram rising'));
assert.strictEqual(ctx.stockChartGroupId(1), 'stock-chart-group-1');
const chartMarkup = ctx.stockJumpHtml(groups, ctx.stockChartGroupId);
assert.ok(chartMarkup.includes('data-stock-jump="stock-chart-group-0"'));
assert.ok(chartMarkup.includes('data-stock-jump="stock-chart-group-1"'));
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        app_src = app.read_text(encoding="utf-8")
        html = (ROOT / "viewer/static/index.html").read_text(encoding="utf-8")
        css = (ROOT / "viewer/static/style.css").read_text(encoding="utf-8")
        self.assertIn('id="stocks-jump"', html)
        self.assertIn('id="stocks-jump-rows"', html)
        self.assertIn('id="view-stocks"', html)
        self.assertNotIn('stocks-list-layout', html)
        self.assertIn('data-stock-jump', app_src)
        self.assertIn('scrollIntoView({ behavior: "auto"', app_src)
        self.assertNotIn('behavior: reduceMotion ? "auto" : "smooth"', app_src)
        self.assertIn('stockChartGroupId', app_src)
        self.assertIn('id="${stockChartGroupId(index)}"', app_src)
        self.assertIn('showStocksJump(groups)', app_src)
        self.assertIn('showStocksJump(sections, stockChartGroupId)', app_src)
        self.assertIn('.stocks-jump { position: fixed', css)
        self.assertIn('right: 12px', css)
        self.assertIn('bottom: 12px', css)

    def test_live_bar_row_normalizes_stream_bars(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        app = ROOT / "viewer/static/app.js"
        script = """
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(%s, 'utf8');
const start = src.indexOf('function liveBarRow(');
const end = src.indexOf('\\nfunction ', start + 1);
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end), ctx);
assert.deepEqual(
  ctx.liveBarRow([1765569600.7, 10, 15, 9, 12, 12, 100]),
  [1765569600, 10, 15, 9, 12, 12, 100],
);
assert.deepEqual(
  ctx.liveBarRow(['2026-12-12T20:00Z', 10, 15, 9, 12, 12, 100]),
  [Math.floor(Date.parse('2026-12-12T20:00Z') / 1000), 10, 15, 9, 12, 12, 100],
);
assert.strictEqual(ctx.liveBarRow(null), null);
assert.strictEqual(ctx.liveBarRow([1765569600, 'bad', 15, 9, 12]), null);
""" % json.dumps(str(app))
        out = subprocess.run([node, "-e", script], capture_output=True,
                             text=True, cwd=str(ROOT), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_screener_alert_lookback_options_include_sixty(self):
        app_src = (ROOT / "viewer/static/app.js").read_text(encoding="utf-8")
        self.assertIn("[1, 2, 3, 5, 10, 20, 30, 60]", app_src)
        self.assertIn('const lookbackUnit = "bar";', app_src)
        self.assertNotIn('lookbackUnit = filters.timeframe === "weekly"', app_src)


if __name__ == "__main__":
    unittest.main()
