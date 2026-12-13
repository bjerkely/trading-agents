/* Trading Agents (multiuser) - zero-dependency frontend.
   Requires a session; /api/me 401 -> redirected to /login. */
"use strict";

const $ = (id) => document.getElementById(id);
const htmlEsc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let ME = null, RUNS = [], CURRENT = null, VIEW_TAB = "runs";
let RUN_TAB = null, PIPE_TAB = "graph", suppressHash = false, SCOPE = "all";
let ADMIN = null, ADMIN_TAB = "users", ADMIN_EDITING = null, ADMIN_ERROR = "";
let ADMIN_LOADING = false;
let ADMIN_EVENTS = null, ADMIN_EVENT_ERROR = "", ADMIN_EVENT_LOADING = false;
let ADMIN_EVENT_FILTERS = { actor: "", action: "", q: "" };
let FORMULA_META = null;
let FORMULA_TARGET = "screen";
let CHART_MARKERS = [];
let CHART_MARKERS_LOADED = false;
let JOURNAL = {
  date: "", body: "", savedBody: "", savedAt: 0,
  loaded: false, loading: false, saving: false, dirty: false,
  error: "", saveTimer: 0, savePromise: null, token: 0, mode: "write",
};
let JOURNAL_BOUND = false;
const JOURNAL_SAVE_MS = 700;
const MARKER_NAME_MAX = 40;

const SCREEN_DEFAULTS = {
  sectors: [], sections: [], themes: [], watchlists: [],
  alerts: [], alertMode: "all", lookback: 1,
  timeframe: "daily",
  formula: "", formula_kind: "bool", formulaMin: 0,
  ep9Window: "", ep9Mode: "all", ep9Volume: 9000000, ep9Move: 4,
  ep9MinPrice: 3, ep9MinCount: null, ep9Partial: false,
  minPrice: null, maxPrice: null,
  minMarketCap: null, maxMarketCap: null,
  minChg1d: null, maxChg1d: null,
  minChg1w: null, maxChg1w: null,
  minChg1m: null, maxChg1m: null,
  minChg3m: null, maxChg3m: null,
  minChg6m: null, maxChg6m: null,
  minChg1y: null, maxChg1y: null,
  minRsRating: null, maxRsRating: null,
  minRsiRoc: null, maxRsiRoc: null,
};
const SCREEN_ALERT_GROUPS = {
  macd: { label: "MACD", alerts: [
    ["macd.bull", "Bullish crossover"], ["macd.bear", "Bearish crossover"],
    ["macd.accel", "Accelerating"], ["macd.decel", "Decelerating"],
    ["macd.bullDiv", "Bullish divergence"],
    ["macd.bearDiv", "Bearish divergence"]] },
  dss: { label: "DSS", alerts: [
    ["dss.bull", "Bullish crossover"], ["dss.bear", "Bearish crossover"],
    ["dss.overbought", "Overbought"], ["dss.oversold", "Oversold"]] },
  rt: { label: "RT", alerts: [
    ["rt.buy", "Buy"], ["rt.sell", "Sell"],
    ["rt.pullback", "Pullback"], ["rt.extreme", "Extreme"]] },
};
function screenAlertGroups() {
  return SCREEN_ALERT_GROUPS;
}
function alertRowsFromKeys(keys) {
  const groups = screenAlertGroups();
  return (keys || []).map((key) => ({
    indicator: String(key).split(".")[0],
    alert: String(key),
  })).filter((row) => groups[row.indicator]);
}
const SCREEN_HIGHLIGHT_CACHE = new Map();
const SCREEN_ALERT_MASK_CACHE = new Map();
const SCREEN_ALERT_LABELS = {
  "macd.bull": "MACD↑", "macd.bear": "MACD↓",
  "macd.accel": "MACD+", "macd.decel": "MACD−",
  "macd.bullDiv": "MACD divB", "macd.bearDiv": "MACD divS",
  "dss.bull": "DSS↑", "dss.bear": "DSS↓",
  "dss.overbought": "DSS OB", "dss.oversold": "DSS OS",
  "avwap.inside": "AVWAP in", "avwap.above": "AVWAP↑",
  "avwap.below": "AVWAP↓", "avwap.gapAtr2": "AVWAP 2×ATR",
  "efvr.priceRange": "EFFvR range", "efvr.narrowRange": "EFFvR narrow",
  "efvr.scoreCross": "EFFvR cross", "efvr.hold": "EFFvR hold",
  "efvr.accumulation": "EFFvR accum", "efvr.greatest": "EFFvR high",
  "efvr.greenDot": "EFFvR green", "efvr.redDot": "EFFvR red",
  "efvr.pocketPivot": "EFFvR PP", "efvr.cvLow": "EFFvR CV",
  "efvr.scoreSma": "EFFvR SMA",
  "rt.buy": "RT buy", "rt.sell": "RT sell",
  "rt.pullback": "RT pull", "rt.extreme": "RT ext",
  "zvr.dryOut": "ZVR dry", "zvr.light": "ZVR light",
  "zvr.high": "ZVR high", "zvr.extreme": "ZVR ext",
  "zvr.highDry": "ZVR H→D", "zvr.highLight": "ZVR H→L",
  "zvr.highVolumeWindow": "ZVR HVW", "zvr.dryOutInARow": "ZVR dry×2",
  "guppy2.vcpUp": "GUP2 VCP↑", "guppy2.vcpDown": "GUP2 VCP↓",
  "guppy2.consolidation": "GUP2 CONS", "guppy2.flag": "GUP2 FLAG",
  "guppy2.bullMomentum": "GUP2 MOM", "guppy2.pullback": "GUP2 PB",
  "guppy2.allUp": "GUP2 ALL",
  "atr.crawl": "ATR crawl", "atr.almostCrawl": "ATR almost",
  "atr.pullback": "ATR pull", "atr.any": "ATR any",
  "kst.crossAboveSignal": "KST ↑sig", "kst.crossBelowSignal": "KST ↓sig",
  "kst.crossAboveZero": "KST ↑0", "kst.crossBelowZero": "KST ↓0",
  "kst.histPosAccelerating": "KST +accel", "kst.histPosDecelerating": "KST +decel",
  "kst.histNegAccelerating": "KST −accel", "kst.histNegDecelerating": "KST −decel",
  "kst.pivotHigh": "KST piv↑", "kst.pivotLow": "KST piv↓",
  "kst.any": "KST any",
  "cam.buy": "CAM BUY", "cam.sell": "CAM SELL",
  "cam.stickyBuy": "CAM sticky↑", "cam.stickySell": "CAM sticky↓",
  "lmacd.histogramFlippedBullish": "LMACD flip↑",
  "lmacd.histogramFlippedBearish": "LMACD flip↓",
  "lmacd.signalHighPivot": "LMACD sig↑", "lmacd.signalLowPivot": "LMACD sig↓",
  "lmacd.macdHighPivot": "LMACD piv↑", "lmacd.macdLowPivot": "LMACD piv↓",
  "lmacd.seqHigherLows": "LMACD HLs",
  "lmacd.bearDivergence": "LMACD div↓", "lmacd.bullDivergence": "LMACD div↑",
  "lmacd.antiActive": "LMACD ANTI",
  "lmacd.firstCrossRecent": "LMACD 1st✕", "lmacd.any": "LMACD any",
  "ravi.hmaLowHigh": "RAVI LH",
  "guppy.uptrend": "Guppy UT",
  "ttm.high": "TTM high", "ttm.mid": "TTM mid", "ttm.low": "TTM low",
  "ttm.started": "TTM start", "ttm.fired": "TTM fire",
  "ttm.active": "TTM act", "ttm.sqzActive": "TTM SQZ",
  "ttm.aClass": "TTM A",
  "ttm.bullishMomentumThenSqueeze": "TTM mom↑",
  "ttm.bearishMomentumThenSqueeze": "TTM mom↓",
  "ttm.bullishMomentumSqueezeFired": "TTM fire↑",
  "ttm.bearishMomentumSqueezeFired": "TTM fire↓",
  "ttm.bullishDivergence": "TTM div↑",
  "ttm.bearishDivergence": "TTM div↓",
};
const SCREEN_SIGNAL_RAIL = [
  { id: "rt", label: "RT", kind: "alerts", group: "rt" },
  { id: "roc", label: "ROC", kind: "number", options: [
    ["strong", "Strong > 70", { minRsiRoc: 70, maxRsiRoc: null }],
    ["neutral", "Neutral 30–70", { minRsiRoc: 30, maxRsiRoc: 70 }],
    ["weak", "Weak < 30", { minRsiRoc: null, maxRsiRoc: 30 }],
  ] },
  { id: "rs", label: "RS", kind: "number", options: [
    ["strong", "Strong ≥ 80", { minRsRating: 80, maxRsRating: null }],
    ["mid", "Mid 20–79", { minRsRating: 20, maxRsRating: 79 }],
    ["weak", "Weak < 20", { minRsRating: null, maxRsRating: 19.99 }],
  ] },
  { id: "macd", label: "MACD", kind: "alerts", group: "macd" },
  { id: "dss", label: "DSS", kind: "alerts", group: "dss" },
];
const SCREEN_TIMEFRAMES = [["1M", "1M"], ["3M", "3M"], ["6M", "6M"],
  ["1Y", "1Y"]];
const SCREEN_INDICATOR_DEFS = [
  ["macd", "MACD"], ["dss", "DSS"],
  ["rsiRoc", "RSI_ROC"], ["ttm", "TTM Squeeze"], ["rs", "RS"],
];

function indicatorParamSpecs() {
  return window.ChartIndicatorConfig?.SPECS || [];
}

function defaultIndicatorParams() {
  return window.ChartIndicatorConfig?.defaults?.() || {};
}

function normalizeIndicatorParams(raw) {
  const config = window.ChartIndicatorConfig;
  return config?.normalize ? config.normalize(raw) : {};
}
const SCREEN_CHART_VIZ_DEFS = [["off", "Candles"]];
/* ---------------- advanced chart ---------------- */
const ADVANCED_KEY = "rea-advanced-chart";
const ADVANCED_LAYOUTS_KEY = "rea-chart-layouts";
const ADVANCED_RANGES = [["1D", "1D"], ["5D", "5D"], ["1M", "1M"],
  ["3M", "3M"], ["6M", "6M"], ["1Y", "1Y"], ["5Y", "5Y"], ["ALL", "All"]];
const ADVANCED_TYPES = [["candles", "Candles"], ["renko", "Renko"]];
const ADVANCED_VIZ_DEFS = [["off", "Default"]];
const ADVANCED_DEFAULT = {
  chartType: "candles", chartViz: "off", volume: true, highlight: false,
  renko: { mode: "atr", value: 1 },
};
let ADVANCED = null;
let SPLITS = [];
const SYMBOL_META_CACHE = new Map();
let splitCrosshairLock = false;
const MAX_SPLITS = 3;

function cloneSplitLayout(split) {
  return {
    symbol: split.symbol || "",
    interval: split.interval,
    range: split.range,
    chartType: split.chartType,
    chartViz: split.chartViz,
    volume: split.volume !== false,
    highlight: split.highlight === true,
    indicators: { ...(split.indicators || {}) },
    renko: { ...(split.renko || {}) },
  };
}

function normalizeSplitLayout(raw = {}, options = {}) {
  const source = raw || {};
  return {
    symbol: String(source.symbol || options.symbol || "").trim().toUpperCase(),
    interval: normalizeInterval(
      source.interval ?? options.interval ?? SCREEN.interval),
    range: normalizeAdvancedRange(source.range ?? options.tf ?? SCREEN.tf),
    chartType: source.chartType === "renko" ? "renko" : "candles",
    chartViz: "off",
    volume: source.volume !== false,
    highlight: source.highlight === true,
    indicators: (() => {
      const supported = { ...SCREEN.chartIndicators };
      const rawIndicators = options.indicators ?? source.indicators ?? {};
      for (const key of Object.keys(supported)) {
        if (key in rawIndicators) supported[key] = Boolean(rawIndicators[key]);
      }
      return supported;
    })(),
    renko: { ...ADVANCED_DEFAULT.renko, ...(source.renko || {}) },
  };
}

function savedSplitList(saved) {
  if (!saved || typeof saved !== "object") return [];
  if (Array.isArray(saved.splits) && saved.splits.length) {
    return saved.splits.filter((item) => item && typeof item === "object");
  }
  if (saved.layout && typeof saved.layout === "object") return [saved.layout];
  if (saved.interval || saved.range || saved.indicators
      || saved.chartType) return [saved];
  return [];
}

function loadAdvancedSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(ADVANCED_KEY) || "null");
    if (raw && typeof raw === "object") return raw;
  } catch { /* use defaults */ }
  return {};
}

function syncTopToActiveSplit() {
  if (!ADVANCED?.splits?.length) return null;
  const index = Math.max(0, Math.min(ADVANCED.splits.length - 1,
    Number(ADVANCED.active) || 0));
  const split = {
    symbol: String(ADVANCED.symbol || ADVANCED.splits[index]?.symbol || "")
      .trim().toUpperCase(),
    interval: normalizeInterval(ADVANCED.interval),
    range: normalizeAdvancedRange(ADVANCED.range),
    chartType: ADVANCED.chartType === "renko" ? "renko" : "candles",
    chartViz: ADVANCED.chartViz || "off",
    volume: ADVANCED.volume !== false,
    highlight: ADVANCED.highlight === true,
    indicators: { ...(ADVANCED.indicators || {}) },
    renko: { ...(ADVANCED.renko || {}) },
  };
  ADVANCED.splits[index] = split;
  ADVANCED.active = index;
  return split;
}

function syncTopFromSplit(index) {
  if (!ADVANCED?.splits?.length) return;
  const safe = Math.max(0, Math.min(ADVANCED.splits.length - 1, index));
  const split = ADVANCED.splits[safe];
  Object.assign(ADVANCED, cloneSplitLayout(split));
  ADVANCED.active = safe;
  ADVANCED.symbol = split.symbol || "";
}

function saveAdvancedSettings() {
  if (!ADVANCED) return;
  syncTopToActiveSplit();
  try {
    localStorage.setItem(ADVANCED_KEY, JSON.stringify({
      splits: ADVANCED.splits.map(cloneSplitLayout),
      active: ADVANCED.active,
      link: ADVANCED.link !== false,
      templateName: ADVANCED.templateName || "",
      chartAlerts: ADVANCED.chartAlerts === true,
      indicatorParams: normalizeIndicatorParams(ADVANCED.indicatorParams),
    }));
  } catch { /* storage is best effort */ }
}

function loadChartLayouts() {
  try {
    const raw = JSON.parse(localStorage.getItem(ADVANCED_LAYOUTS_KEY)
      || "null");
    if (raw && Array.isArray(raw.templates)) {
      return {
        version: 1,
        templates: raw.templates.filter((item) => item && item.id
          && item.name && (item.splits || item.layout)),
        defaultId: raw.defaultId || null,
      };
    }
  } catch { /* use defaults */ }
  return { version: 1, templates: [], defaultId: null };
}

function saveChartLayouts(data) {
  try {
    localStorage.setItem(ADVANCED_LAYOUTS_KEY, JSON.stringify({
      version: 1, templates: data.templates || [],
      defaultId: data.defaultId || null,
    }));
  } catch { /* storage is best effort */ }
}

function chartLayoutSnapshot() {
  if (!ADVANCED) return null;
  syncTopToActiveSplit();
  return {
    splits: ADVANCED.splits.map(cloneSplitLayout),
    active: ADVANCED.active,
    link: ADVANCED.link !== false,
    indicatorParams: normalizeIndicatorParams(ADVANCED.indicatorParams),
  };
}

function chartLayoutIndicatorCount(layout) {
  const splits = layout?.splits || (layout ? [layout] : []);
  return splits.reduce((total, split) => total
    + Object.values(split?.indicators || {}).filter(Boolean).length, 0);
}

function splitShortLabel(split) {
  const interval = split?.interval === "daily" ? "D"
    : split?.interval === "weekly" ? "W" : split?.interval;
  return `${split?.symbol || "?"} ${interval || ""}`.trim();
}

function chartLayoutSummary(layout, drawings) {
  const splits = layout?.splits || (layout ? [layout] : []);
  if (!splits.length) return "";
  if (splits.length > 1) {
    const bits = [`${splits.length} charts`,
      splits.map(splitShortLabel).join(" / ")];
    const count = chartLayoutIndicatorCount(layout);
    bits.push(`${count} indicator${count === 1 ? "" : "s"}`);
    const drawingCount = Array.isArray(drawings)
      ? drawings.reduce((total, item) => total + (item?.items?.length || 0), 0)
      : drawings?.items?.length || 0;
    if (drawingCount) {
      bits.push(`${drawingCount} drawing${drawingCount === 1 ? "" : "s"}`);
    }
    return bits.join(" · ");
  }
  const split = splits[0];
  const bits = [
    split.interval === "daily" ? "D" : split.interval === "weekly" ? "W"
      : split.interval,
    split.range,
    split.chartType === "renko" ? "Renko" : "Candles",
    split.volume ? "Vol" : "",
    `${Object.values(split.indicators || {}).filter(Boolean).length} indicator${
      Object.values(split.indicators || {}).filter(Boolean).length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  const drawingItems = Array.isArray(drawings)
    ? drawings.flatMap((item) => item?.items || [])
    : drawings?.items || [];
  if (drawingItems.length) {
    bits.push(`${drawingItems.length} drawing${
      drawingItems.length === 1 ? "" : "s"}`);
  }
  return bits.join(" · ");
}

function chartDrawingsKey(symbol, interval, chartType) {
  const mode = chartType === "renko" ? "renko" : "time";
  return `rea-chart-drawings:v2:${symbol}:${mode}`;
}

function legacyChartDrawingsKeys(symbol, chartType) {
  const keys = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith("rea-chart-drawings:")
          || key.startsWith("rea-chart-drawings:v2:")) continue;
      const parts = key.slice("rea-chart-drawings:".length).split(":");
      if (parts.length < 3 || parts[0] !== symbol) continue;
      const legacyRenko = parts[parts.length - 1] === "renko";
      if (legacyRenko !== (chartType === "renko")) continue;
      keys.push(key);
    }
  } catch { /* storage is best effort */ }
  return keys;
}

function readChartDrawings(symbol, interval, chartType) {
  try {
    const key = chartDrawingsKey(symbol, interval, chartType);
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
    const merged = [];
    const seen = new Set();
    for (const legacyKey of legacyChartDrawingsKeys(symbol, chartType)) {
      let items = [];
      try { items = JSON.parse(localStorage.getItem(legacyKey) || "[]"); }
      catch { items = []; }
      for (const item of Array.isArray(items) ? items : []) {
        const marker = JSON.stringify(item);
        if (seen.has(marker)) continue;
        seen.add(marker);
        merged.push(item);
      }
    }
    if (merged.length) localStorage.setItem(key, JSON.stringify(merged));
    return merged;
  } catch {
    return [];
  }
}

function writeChartDrawings(symbol, interval, chartType, items) {
  try {
    localStorage.setItem(chartDrawingsKey(symbol, interval, chartType),
      JSON.stringify(items || []));
  } catch { /* storage is best effort */ }
}

/* ---------------- chart markers ---------------- */

function markerSuggestions() {
  const names = [];
  const seen = new Set();
  for (const marker of CHART_MARKERS) {
    const name = String(marker.name || "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function markerNameDatalist() {
  let list = $("chart-marker-names");
  if (!list) {
    list = document.createElement("datalist");
    list.id = "chart-marker-names";
    document.body.appendChild(list);
  }
  list.innerHTML = markerSuggestions()
    .map((name) => `<option value="${htmlEsc(name)}"></option>`).join("");
  return list;
}

function markerWhenLabel(marker) {
  return window.ChartMarkers?.whenFor
    ? window.ChartMarkers.whenFor(marker.interval, marker)
    : String(marker.start_time || "");
}

/** Small inline editor anchored to a freshly drawn marker. */
function requestMarkerName(draft, container) {
  return new Promise((resolve) => {
    markerNameDatalist();
    const box = document.createElement("div");
    box.className = "chart-marker-editor";
    const hint = document.createElement("span");
    hint.className = "chart-marker-editor-hint";
    hint.textContent = `${draft.symbol} · ${
      draft.kind === "region" ? "region" : "bar"} · Enter to save`;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = MARKER_NAME_MAX;
    input.placeholder = "Marker name";
    input.setAttribute("list", "chart-marker-names");
    input.autocomplete = "off";
    input.spellcheck = false;
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Save";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    box.append(hint, input, save, cancel);
    container.appendChild(box);
    const anchorX = Number(draft.x) || 12;
    const anchorY = Number(draft.y) || 12;
    const available = Math.max(220, (container.clientWidth || 320) - 12);
    box.style.maxWidth = `${available}px`;
    box.style.left = `${Math.max(6, Math.min(anchorX + 8, available - 6))}px`;
    box.style.top = `${Math.max(6, anchorY - 4)}px`;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      box.remove();
      resolve(value);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(input.value.trim());
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      }
    });
    save.onclick = () => finish(input.value.trim());
    cancel.onclick = () => finish(null);
    window.setTimeout(() => input.focus(), 0);
  });
}

async function createMarkerFromChart(draft) {
  const name = await requestMarkerName(draft, draft.container);
  if (name === null) return;
  try {
    const data = await api("/api/markers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        symbol: draft.symbol,
        interval: draft.interval,
        chart_type: draft.chartType,
        kind: draft.kind,
        name,
        start_time: draft.start_time,
        end_time: draft.end_time || "",
        range: draft.range || "",
        color: "#f0c36b",
      }),
    });
    CHART_MARKERS = Array.isArray(data.markers) ? data.markers : [];
    CHART_MARKERS_LOADED = true;
    window.ChartMarkers?.setData(CHART_MARKERS);
  } catch (err) {
    window.alert(err.message || String(err));
  }
}

async function loadChartMarkers() {
  const data = await api("/api/markers");
  CHART_MARKERS = Array.isArray(data.markers) ? data.markers : [];
  CHART_MARKERS_LOADED = true;
  window.ChartMarkers?.setData(CHART_MARKERS);
  return CHART_MARKERS;
}

function markAdvancedCustom() {
  if (ADVANCED) ADVANCED.templateName = "";
}

function normalizeAdvancedRange(value) {
  const text = String(value || "").trim().toUpperCase();
  return ADVANCED_RANGES.some(([id]) => id === text) ? text : "1Y";
}

const WATCHLIST_ADVANCED_RANGES = {
  "1W": "5D", "1M": "1M", "3M": "3M", "6M": "6M", "YTD": "1Y", "1Y": "1Y",
};
const WATCHLIST_ADVANCED_INDICATORS = [
  "guppy", "macd", "dss", "efvr", "rt", "ttm", "ravi",
  "rsiRoc", "rs", "zvr", "avwap", "atrPullback", "kst",
];

function watchlistAdvancedRange(value) {
  const key = String(value || "").trim().toUpperCase();
  return WATCHLIST_ADVANCED_RANGES[key] || "1Y";
}

function watchlistAdvancedIndicators(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const out = { stoch: false };
  for (const key of WATCHLIST_ADVANCED_INDICATORS) {
    out[key] = Boolean(source[key]);
  }
  out.kstExtras = source.kstExtras !== false;
  return out;
}

function seedAdvanced(options = {}) {
  const stored = loadAdvancedSettings();
  const layouts = loadChartLayouts();
  const defaultTemplate = layouts.templates.find(
    (item) => item.id === layouts.defaultId) || null;
  const savedList = defaultTemplate
    ? savedSplitList(defaultTemplate)
    : savedSplitList(stored);
  const hasSaved = savedList.length > 0 && !options.single;
  const list = (hasSaved ? savedList : [{}]).slice(0, MAX_SPLITS);
  const splits = list.map((raw, index) => normalizeSplitLayout(raw,
    ((options.forceLayout || !hasSaved) && index === 0) ? options : {}));
  if (!splits.length) splits.push(normalizeSplitLayout({}, options));
  if (options.symbol) splits[0].symbol = options.symbol;
  const sharedSymbol = options.symbol
    || splits.find((split) => split.symbol)?.symbol || "";
  for (const split of splits) split.symbol = sharedSymbol;
  return {
    ...splits[0],
    splits,
    active: 0,
    link: defaultTemplate?.link !== undefined
      ? defaultTemplate.link !== false : stored.link !== false,
    templateName: defaultTemplate ? defaultTemplate.name
      : (stored.templateName || ""),
    indicatorParams: normalizeIndicatorParams(
      defaultTemplate?.indicatorParams ?? stored.indicatorParams),
    drawTool: "cursor",
    navDirection: 1,
    chartAlerts: options.chartAlerts ?? (stored.chartAlerts === true),
    focusTime: options.focusTime || null,
    row: options.row || null,
    meta: options.meta || null,
  };
}

/** ET session date for a chart time (daily dates or intraday epoch seconds). */
function markerDateFor(interval, value) {
  return window.ChartMarkers?.dateFor
    ? window.ChartMarkers.dateFor(interval, value)
    : String(value || "").slice(0, 10);
}

/** Center a chart on a stored marker time when the modal opens from Study. */
function focusChartTime(chart, rawTime, interval) {
  const slice = chart?.__slice || [];
  if (!slice.length || rawTime == null) return;
  const wanted = String(rawTime);
  const intraday = isIntradayTimeframe(interval);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(wanted);
  let index = -1;
  if (intraday && dateOnly) {
    // A date-only jump lands on the first bar of that ET session.
    index = slice.findIndex(
      (bar) => markerDateFor(interval, bar[0]) === wanted);
  } else {
    index = slice.findIndex((bar) => String(bar[0]) === wanted
      || (!intraday && String(bar[0]).slice(0, 10) === wanted.slice(0, 10)));
  }
  if (index < 0) return;
  const span = 40;
  try {
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, index - span),
      to: Math.min(slice.length - 1, index + span),
    });
  } catch { /* keep the default fit */ }
}

/** Seconds for a chart time (ISO date strings or intraday epoch seconds). */
function chartTimeSeconds(value) {
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && value.year) {
    const month = String(value.month).padStart(2, "0");
    const day = String(value.day).padStart(2, "0");
    return Math.floor(Date.parse(
      `${value.year}-${month}-${day}T00:00:00Z`) / 1000);
  }
  const text = String(value || "");
  if (!text) return 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return Math.floor(Date.parse(`${text}T00:00:00Z`) / 1000);
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

const SCREEN_ADR_PERIOD = 20;
const SCREEN_AVWAP_ANCHORS = [
  ["1y-high", "1Y high"], ["1y-low", "1Y low"],
  ["6m-high", "6M high"], ["6m-low", "6M low"],
  ["3m-high", "3M high"], ["3m-low", "3M low"],
  ["year", "First day of year"], ["gap-up", "Gap-up date"],
];

/** Shared Bars / indicator / AVWAP controls for Screener and Stocks. */
function chartIndicatorControlsHtml(state, prefix, options = {}) {
  const showHighlight = options.highlight !== false;
  const indicators = state.chartIndicators || {};
  const chartViz = state.chartViz || "off";
  return `
    <label class="screen-range">Bars
    <select id="${prefix}-chart-viz" aria-label="Bar visualization"
      title="Full-range bars colored by the selected visualization">
      ${SCREEN_CHART_VIZ_DEFS.map(([id, label]) => `<option value="${id}" ${chartViz === id ? "selected" : ""}>${label}</option>`).join("")}
    </select></label>
    <div class="screen-indicators" role="group" aria-label="Chart indicators">
      ${showHighlight ? `<button type="button" class="screen-indicator${state.chartHighlight ? " active" : ""}"
        data-chart-highlight aria-pressed="${Boolean(state.chartHighlight)}"
        title="Highlight historical alert and formula bars">Highlight</button>` : ""}
      <button type="button" class="screen-indicator${state.chartAlerts ? " active" : ""}"
        data-chart-alerts aria-pressed="${Boolean(state.chartAlerts)}"
        title="Show alerts on each indicator pane">Show alerts</button>
      ${SCREEN_INDICATOR_DEFS.filter(([key]) => (
        key !== "kstExtras" || indicators.kst
      )).map(([key, label]) => `
        <button type="button" class="screen-indicator${indicators[key] ? " active" : ""}"
          data-chart-indicator="${key}" aria-pressed="${Boolean(indicators[key])}">${label}</button>`).join("")}
    </div>
    ${indicators.avwap ? `<select id="${prefix}-avwap-anchor"
      class="screen-avwap-anchor" aria-label="AVWAP anchor">
      ${SCREEN_AVWAP_ANCHORS.map(([id, label]) => `<option value="${id}"
        ${(state.avwapAnchor || "1y-high") === id ? "selected" : ""}>${label}</option>`).join("")}
    </select>` : ""}`;
}

function bindChartIndicatorControls(root, state, prefix,
                                    options = {}, onChange = () => {}) {
  const showHighlight = options.highlight !== false;
  const bars = root?.querySelector?.(`#${prefix}-chart-viz`)
    || $(`${prefix}-chart-viz`);
  if (bars) {
    bars.onchange = () => {
      state.chartViz = bars.value;
      if (state.chartViz !== "off") state.chartIndicators.guppy = false;
      onChange();
    };
  }
  if (showHighlight) {
    (root?.querySelectorAll?.("[data-chart-highlight]") || []).forEach((button) => {
      button.onclick = () => {
        state.chartHighlight = !state.chartHighlight;
        onChange();
      };
    });
  }
  (root?.querySelectorAll?.("[data-chart-alerts]") || []).forEach((button) => {
    button.onclick = () => {
      state.chartAlerts = !state.chartAlerts;
      onChange();
    };
  });
  (root?.querySelectorAll?.("[data-chart-indicator]") || []).forEach((button) => {
    button.onclick = () => {
      const key = button.dataset.chartIndicator;
      state.chartIndicators[key] = !state.chartIndicators[key];
      if (key === "guppy" && state.chartIndicators.guppy) state.chartViz = "off";
      onChange();
    };
  });
  const anchor = root?.querySelector?.(`#${prefix}-avwap-anchor`)
    || $(`${prefix}-avwap-anchor`);
  if (anchor) {
    anchor.onchange = () => {
      state.avwapAnchor = anchor.value;
      onChange();
    };
  }
}
let SCREENS = { own: [], shared: [] };
const SCREEN_PAGE_SIZE = 100;
const SCREEN_COLUMNS_KEY = "rea-screen-columns";
const SCREEN_COLUMNS = [
  ["symbol", "Symbol", false],
  ["last", "Last", true],
  ["chg1d", "1D", true],
  ["volume", "Volume", true],
  ["rs", "RS", true],
  ["sector", "Sector", false],
  ["section", "Industry", false],
  ["marketCap", "Mkt cap", true],
  ["chg1w", "1W", true],
  ["chg1m", "1M", true],
  ["chg3m", "3M", true],
  ["chg6m", "6M", true],
  ["chg1y", "1Y", true],
  ["rsiRoc", "RSI_ROC", true],
  ["ravi", "RAVI", true],
  ["adr", "ADR", true],
  ["ep9", "Sugar Baby", true],
  ["efvr", "EFFvR", true],
  ["formula", "Formula", true],
];
const SCREEN_DEFAULT_COLUMNS = ["symbol", "last", "chg1d", "volume", "rs"];

function loadScreenColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(SCREEN_COLUMNS_KEY) || "null");
    if (Array.isArray(saved) && saved.length) {
      const known = new Set(SCREEN_COLUMNS.map(([key]) => key));
      const picked = saved.filter((key) => known.has(key));
      if (picked.length) return new Set(picked);
    }
  } catch { /* ignore corrupt storage */ }
  return new Set(SCREEN_DEFAULT_COLUMNS);
}

function saveScreenColumns(columns) {
  try {
    localStorage.setItem(SCREEN_COLUMNS_KEY, JSON.stringify([...columns]));
  } catch { /* storage is best effort */ }
}
// Phase 1 of the Screener state model: explicit catalog/run lifecycles with
// generation guards. Legacy SCREEN flags stay as renderer compatibility.
const SCREENER_STATE = {
  catalog: { status: "uninitialized", generation: 0, promise: null, error: null },
  run: { status: "idle", generation: 0, controller: null },
};
let SCREEN = {
  activeId: null, owner: null, name: "", readOnly: false,
  filters: { ...SCREEN_DEFAULTS }, meta: null, result: null,
  selection: [], sortKey: "rsRating", sortDir: "desc", status: "",
  query: "",
  view: "list", tf: "1Y", interval: "daily", chartLayout: "pair",
  addSlot: null,
  charts: [], observer: null, bars: new Map(), barRequests: new Map(),
  barsGeneration: 0,
  avwapAnchor: "1y-high", chartViz: "off", chartHighlight: false,
  chartAlerts: false,
  alertRows: [], dirty: false, running: false, signalOpen: null,
  intradayWindow: { interval: null, sessions: 0 },
  page: 1, pageSize: SCREEN_PAGE_SIZE, columns: loadScreenColumns(),
  columnsOpen: false, filtersOpen: true, globalOff: false,
  chartIndicators: {
    guppy: false, efvr: false, macd: false,
    dss: false, stoch: false, rt: false, rsiRoc: false,
    rs: false, zvr: false, ttm: false, ravi: false,
    avwap: false, atrPullback: false, kst: false,
    kstExtras: true,
  },
};
let SCREEN_LISTS = null;
const STOCK_TABS = ["roc", "pocket", "rs", "macd"];
const STOCK_GROUP_LIMIT = 500;
const STOCK_SQZ_MIN_ADR = 4.0;
const STOCK_SQZ_MIN_DOLLAR_VOLUME = 2_000_000;
const STOCK_LMACD_MIN_ADR = 3.5;
const STOCK_LMACD_MIN_DOLLAR_VOLUME = 2_000_000;
const STOCK_ROC_MIN_ADR = 2.5;
const STOCK_ROC_MIN_DOLLAR_VOLUME = 2_000_000;
const STOCK_SQZ_TIMEFRAMES = ["5m", "15m", "30m", "1h", "2h", "195m"];
const STOCK_SQZ_DEFAULT = "1h";
const STOCK_LMACD_PIVOT_WINDOW = 15;
const STOCK_WEEKLY_RS_MIN = 80;
const STOCK_WEEKLY_GROUP = `Strong · RS ≥ ${STOCK_WEEKLY_RS_MIN} · up this week`;
const STOCK_CAM_TABS = {
  cam1h: { interval: "1h", label: "1H", sessions: 5 },
  cam30m: { interval: "30m", label: "30M", sessions: 3 },
  cam15m: { interval: "15m", label: "15M", sessions: 1 },
};
const STOCK_CAM_LTF_TTL = 45_000;
function stockCammoSpec(tab) {
  return STOCK_CAM_TABS[tab] || null;
}
function stockCammoInterval(tab) {
  return stockCammoSpec(tab)?.interval || "";
}
const STOCK_CAM_SCORE_INTERVAL = { "1h": "15m", "30m": "5m", "15m": "5m" };
const STOCK_CAM_SCORE_LOWER = { "1h": "5m", "30m": "", "15m": "" };
/** Intervals that must be fresh before scoring one Cammo tab. */
function stockCammoScoreIntervals(interval) {
  const score = STOCK_CAM_SCORE_INTERVAL[interval] || "";
  const lower = STOCK_CAM_SCORE_LOWER[interval] || "";
  return [lower, score].filter(
    (value, index, list) => value && list.indexOf(value) === index);
}

/** Cammo charts default to 3M daily and 1M on the tab's own intraday TF. */
function stockCammoChartRange(tab, interval) {
  const spec = stockCammoSpec(tab);
  if (!spec) return "";
  return interval === spec.interval ? "1M" : "3M";
}
function stockRoboChartRange(tab, interval) {
  if (tab !== "robo") return "";
  return interval === "daily" ? "3M" : "1M";
}
function isCammoTab(tab) {
  return Boolean(stockCammoSpec(tab));
}
function camLtfSlot() {
  return { states: null, ready: false, sqzReady: false, loading: false,
    error: "", asOf: null, expectedAsOf: null, currentAsOf: null,
    currentCoverage: 0,
    freshCoverage: 0, needsWarm: false, scoreStale: false,
    scoreTarget: null, scoreCoverage: 0, scoreLowerCoverage: 0,
    phase: "", failedAt: 0,
    forcedAt: 0, signature: "", lastBuiltAt: 0, lastBuiltBar: null,
    lastScoreTarget: null, coverage: 0, loadedAt: 0, token: 0 };
}
function roboSlot() {
  return { setups: [], ready: false, loading: false, error: "",
    summary: null, learning: null, fresh: false, costBpsPerSide: null,
    failedAt: 0, loadedAt: 0, token: 0 };
}
let STOCKS = {
  list: [], meta: {}, loaded: false, loading: false, tab: "dashboard",
  universe: "all", timeframe: "daily", lists: {},
  group: "", sector: "", query: "", status: "", view: "list",
  sqzLiquid: true, lmacdLiquid: true, rocLiquid: true,
  rocSqz: {
    on: true, interval: STOCK_SQZ_DEFAULT, states: null, ready: false,
    loading: false, error: "", asOf: null, active: 0, coverage: 0, token: 0,
  },
  camLtf: {
    "1h": camLtfSlot(), "30m": camLtfSlot(), "15m": camLtfSlot(),
  },
  robo: {
    "1h": roboSlot(), "30m": roboSlot(),
  },
  detail: null,
  detailToken: 0, detailChart: null,
  detailInterval: "daily", detailTf: "1Y",
  chartTf: "1Y", chartInterval: "daily", chartLayout: "pair",
  chartViz: "off", chartAlerts: false, avwapAnchor: "1y-high", indicatorTab: null,
  chartIndicators: {
    guppy: false, efvr: false, macd: false,
    dss: false, stoch: false, rt: false, rsiRoc: false,
    rs: false, zvr: false, ttm: false, ravi: false, avwap: false,
    atrPullback: false, kst: false, kstExtras: true,
  },
  charts: [], chartToken: 0, chartObserver: null,
  weekly: { industry: "", sortKey: "chg1w", sortDir: "desc" },
};

const SECTION_LABELS = { sa: "SA", runs: "Stock analysis",
  industries: "Industries", themes: "Themes", watchlists: "Watchlists", news: "News" };

/** Landing tab when the app opens without a route. */
const DEFAULT_VIEW = "watchlists";

const THEME_KEY = "rea-theme";
function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function updateThemeButton() {
  const button = $("theme-toggle");
  if (!button) return;
  const next = currentTheme() === "dark" ? "light" : "dark";
  button.textContent = next === "light" ? "☀ Light" : "☾ Dark";
  button.title = `Switch to ${next} mode`;
  button.setAttribute("aria-label", `Switch to ${next} mode`);
}

function applyTheme(theme, broadcast = true) {
  const next = theme === "light" ? "light" : "dark";
  const changed = currentTheme() !== next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
  updateThemeButton();
  if (changed) {
    if ($("view-screener")?.hidden === false && SCREEN.view === "charts") {
      setupScreenCharts();
    }
    if ($("chart-modal")?.hidden === false) {
      if (typeof SPLITS !== "undefined" && SPLITS.length) {
        SPLITS.forEach((split, index) => {
          try {
            split.window?.document?.documentElement
              ?.setAttribute("data-theme", next);
          } catch { /* cross-window is best effort */ }
          void drawSplit(index);
        });
      } else {
        void openScreenChartModal($("chart-modal-title").textContent);
      }
    }
  }
  if (!broadcast) return;
  for (const id of ["industries-frame", "themes-frame", "watchlists-frame"]) {
    const frame = $(id);
    if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage({ type: "theme", theme: next }, window.location.origin);
    }
  }
}

/* api(path, opts, {background}):
   - 401 on a foreground call -> login screen
   - 401 on a background call (polls) -> banner, NO redirect (the complaint) */
async function api(path, opts, bg) {
  const r = await fetch(path, opts);
  if (r.status === 401) {
    if (ME && ME.mode === "single") {
      showSessionBanner("Request rejected (single-user mode).");
    } else if (!bg) { location.href = "/login"; }
    else showSessionBanner("Your session expired - reload to sign in again.");
    throw new Error("login required");
  }
  if (!r.ok && r.status !== 202 && r.status !== 409) {
    const body = await r.json().catch(() => ({}));
    const err = new Error(body.error || r.statusText);
    err.status = r.status;
    err.payload = body;
    throw err;
  }
  return r.json();
}

function showSessionBanner(text) {
  const b = $("session-banner");
  if (!b) return;
  b.textContent = `${text}  [reload]`;
  b.hidden = false;
  b.onclick = () => location.reload();
}

function apiQ(path) { return api(path, null, true); }

/* ---------------- presence ---------------- */
function onlineTooltip(u) {
  if (u.running) {
    return `${u.username} - ${u.running.status} ${u.running.ticker}`
      + (u.running.date ? ` (${u.running.date})` : "");
  }
  const age = Math.max(0, Math.round(Date.now() / 1000 - (u.last_seen || 0)));
  return `${u.username} - active ${age}s ago`;
}

async function refreshOnline() {
  let data;
  try { data = await apiQ("/api/online"); }
  catch (e) { return; }
  const chip = $("online-chip");
  if (!chip) return;
  const users = data.users || [];
  if (!users.length) {
    chip.hidden = false;
    chip.innerHTML = `<span class="dot off"></span> 0 online`;
    chip.title = "No user activity in the last "
      + Math.round((data.window_seconds || 300) / 60 * 10) / 10 + " min";
    return;
  }
  const parts = users.map((u) => {
    const name = `${htmlEsc(u.username)}${u.self ? " (you)" : ""}`;
    const run = u.running
      ? ` <span class="runmark">&#9881; ${htmlEsc(u.running.ticker)}</span>`
      : "";
    return `<span class="online-user${u.running ? " running" : ""}" `
      + `title="${htmlEsc(onlineTooltip(u))}">${name}${run}</span>`;
  });
  const singleRun = (data.mode === "single" && users[0].running)
    ? ` <span class="runmark">&#9881; ${htmlEsc(users[0].running.ticker)}</span>`
    : "";
  const label = data.mode === "single"
    ? `1 online (you)${singleRun}`
    : `${users.length} online: ` + parts.join(", ");
  chip.hidden = false;
  chip.innerHTML = `<span class="dot"></span> ${label}`;
  chip.title = users.map(onlineTooltip).join("\n");
}

function fmtTok(n) {
  if (n === null || n === undefined) return null;
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

const RATING_RANK = ["Buy", "Overweight", "Hold", "Underweight", "Sell", "Review"];
function ratingChip(rating) {
  const r = RATING_RANK.includes(rating) ? rating : "Review";
  const dot = { Buy: "●", Overweight: "◐", Hold: "○", Underweight: "◑", Sell: "●", Review: "?" }[r];
  return `<span class="rating ${r}">${r} <span style="opacity:.6">${dot}</span></span>`;
}

function perfPct(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  return `${number >= 0 ? "+" : ""}${number.toFixed(2)}%`;
}

function perfTone(value) {
  if (value === null || value === undefined) return "flat";
  return Number(value) > 0 ? "up" : Number(value) < 0 ? "down" : "flat";
}

function verdictTone(value) {
  const text = String(value || "").toLowerCase();
  if (["buy", "overweight"].includes(text)) return "up";
  if (["sell", "underweight"].includes(text)) return "down";
  return "flat";
}

function perfHitBadge(hit) {
  const map = {
    hit: ["hit", "✓ hit"],
    miss: ["miss", "✗ miss"],
    flat: ["flat", "flat"],
    neutral: ["neutral", "neutral"],
    unknown: ["unknown", "—"],
  };
  const [cls, label] = map[hit] || map.unknown;
  return `<span class="perf-hit ${cls}">${label}</span>`;
}

/* ---------------- markdown ---------------- */
const mdCache = {};
function miniMarkdown(md) {
  if (!md) return "<p class='empty'>(missing)</p>";
  if (mdCache[md]) return mdCache[md];
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let para = [], list = null, inCode = false, code = [], table = [];
  const flushP = () => { if (para.length) { out.push("<p>" + para.map(esc).join("<br/>") + "</p>"); para = []; } };
  const flushL = () => { if (list) { out.push(`<${list.o ? "ol" : "ul"}>` + list.items.map(i => `<li>${i}</li>`).join("") + `</${list.o ? "ol" : "ul"}>`); list = null; } };
  const flushT = () => {
    if (table.length) {
      const rows = table.map(r => r.replace(/^\||\|$/g, "").split("|").map(c => c.trim()));
      const th = rows[0];
      const body = rows.slice(1).filter(r => !r.every(c => /^:?-{2,}:?$/.test(c || "---")));
      out.push("<table><thead><tr>" + th.map(c => `<th>${c}</th>`).join("") + "</tr></thead><tbody>" +
        body.map(r => "<tr>" + r.map(c => `<td>${c}</td>`).join("") + "</tr>").join("") + "</tbody></table>");
      table = [];
    }
  };
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) { out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>"); code = []; inCode = false; }
      else { flushP(); flushL(); flushT(); inCode = true; }
      continue;
    }
    if (inCode) { code.push(line); continue; }
    const s = line.trim();
    if (s.startsWith("|") && s.endsWith("|")) { flushP(); flushL(); table.push(s); continue; }
    if (!s) { flushP(); flushL(); flushT(); continue; }
    const h = s.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushP(); flushL(); flushT(); out.push(`<h${h[1].length}>${esc(h[2])}</h${h[1].length}>`); continue; }
    if (/^(-{3,}|\*{3,})$/.test(s)) { flushP(); flushL(); flushT(); out.push("<hr/>"); continue; }
    if (s.startsWith("> ")) { flushP(); flushL(); flushT(); out.push(`<blockquote>${esc(s.slice(2))}</blockquote>`); continue; }
    const li = s.match(/^[-*]\s+(.*)$/), ol = s.match(/^\d+[.)]\s+(.*)$/);
    if (li || ol) {
      flushP(); flushT();
      const o = !!ol;
      if (!list || list.o !== o) { flushL(); list = { items: [], o }; }
      list.items.push(esc((li || ol)[1]));
      continue;
    }
    flushL(); flushT(); para.push(line);
  }
  flushP(); flushL(); flushT();
  if (inCode) out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>");
  const styled = out.map(blk => blk
    .replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/!\[([^\]]*)\]\((\/api\/journal-chart-image\/[A-Za-z0-9._-]+)\)/g,
      (_all, alt, src) =>
        `<img src="${src}" alt="${String(alt).replace(/"/g, "&quot;")}" `
        + `loading="lazy"/>`)).join("\n");
  mdCache[md] = `<div class="markdown">${styled}</div>`;
  return mdCache[md];
}

const sectionsHtml = (sec) => Object.entries(sec || {})
  .map(([k, v]) => `<h3>${k}</h3>` + miniMarkdown(v)).join("");

/* ---------------- hash routing ---------------- */
function setHash(fragment, replace = false) {
  const url = "#" + fragment;
  if (location.hash === url) return;
  suppressHash = true;
  if (replace) history.replaceState(null, "", url);
  else location.hash = url;
  suppressHash = false;
}
function parseHash() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === "sa") {
    return { view: "sa" };
  }
  if (parts[0] === "industries") return { view: "industries" };
  if (parts[0] === "themes") return { view: "themes" };
  if (parts[0] === "stocks") return { view: "stocks" };
  if (parts[0] === "sugarbabies") return { view: "sugarbabies" };
  if (parts[0] === "watchlists") return { view: "watchlists" };
  if (parts[0] === "news") return { view: "news" };
  if (parts[0] === "pipeline") return { view: "pipeline", ptab: parts[1] || "graph" };
  if (parts[0] === "admin") return { view: "admin", atab: parts[1] || "users" };
  if (parts[0] === "screener") return { view: "screener" };
  if (parts[0] === "journal") {
    return { view: "journal", jdate: journalValidDate(parts[1]) ? parts[1] : "" };
  }
  if (parts[0] === "run") return { view: "runs", id: parts[1] ? Number(parts[1]) : null, rtab: parts[2] || null };
  return null;
}
function sectionAllowed(view) {
  if (view === "themes") return sectionAllowed("industries");
  if (view === "sugarbabies") return sectionAllowed("stocks");
  return view === "stocks"
    || (!!ME && (ME.role === "admin" || (ME.sections || []).includes(view)));
}
function firstAllowedView() {
  return ["runs", "sa", "industries", "themes", "stocks", "watchlists", "news"].find(sectionAllowed) || null;
}
function applyHash() {
  const route = parseHash();
  if (!route) return false;
  if (!["pipeline", "admin", "screener", "journal"].includes(route.view) && !sectionAllowed(route.view)) {
    const fallback = firstAllowedView();
    if (fallback && fallback !== route.view) { setHash(`/${fallback}`); return true; }
    return true;
  }
  if (route.view === "journal") {
    switchView("journal");
    return true;
  }
  if (route.view === "screener") {
    switchView("screener");
    return true;
  }
  if (route.view === "admin") {
    if (!ME || ME.role !== "admin") return true;
    switchView("admin");
    ADMIN_TAB = ["users", "sharing", "watchlists", "tabs", "events", "system"]
      .includes(route.atab) ? route.atab : "users";
    for (const b of document.querySelectorAll(".atab"))
      b.classList.toggle("active", b.dataset.atab === ADMIN_TAB);
    if (ADMIN) renderAdmin(); else void loadAdmin();
    return true;
  }
  if (route.view === "sa") {
    switchView("sa");
    return true;
  }
  if (route.view === "industries") {
    switchView("industries");
    return true;
  }
  if (route.view === "themes") {
    switchView("themes");
    return true;
  }
  if (route.view === "stocks") {
    switchView("stocks");
    return true;
  }
  if (route.view === "sugarbabies") {
    switchView("sugarbabies");
    return true;
  }
  if (route.view === "watchlists") {
    switchView("watchlists");
    return true;
  }
  if (route.view === "news") {
    switchView("news");
    return true;
  }
  if (route.view === "pipeline") {
    switchView("pipeline");
    PIPE_TAB = ["graph", "spec", "verify", "drift", "fidelity"].includes(route.ptab)
      ? route.ptab : "graph";
    for (const b of document.querySelectorAll(".ptab"))
      b.classList.toggle("active", b.dataset.ptab === PIPE_TAB);
    loadPipelineTab(PIPE_TAB);
    return true;
  }
  switchView("runs");
  if (route.id) { selectRun(route.id, route.rtab); return true; }
  return false;
}

/* ---------------- runs ---------------- */
async function loadRuns() {
  try {
    const data = await apiQ("/api/runs");
    RUNS = data.runs || [];
    renderRuns();
  } catch (err) {
    const list = $("run-items");
    if (list) list.innerHTML = `<div class='empty'>${htmlEsc(err.message || err)}</div>`;
  }
}

function renderRuns() {
  const list = SCOPE === "mine" ? RUNS.filter(r => r.owner === ME.username) : RUNS;
  $("run-items").innerHTML = list.length ? list.map(r => {
    const statusBadge = r.status !== "done"
      ? ` <span class="src">${r.status}${r.error ? ": " + r.error.slice(0, 40) : ""}</span>` : "";
    const owner = (ME.mode !== "single" && r.owner)
      ? ` <span class="src owner">by ${htmlEsc(r.owner)}</span>` : "";
    const prof = r.profile ? ` <span class="src accent">${r.profile}</span>` : "";
    const tki = fmtTok(r.tokens_in), tko = fmtTok(r.tokens_out);
    const tok = (tki || tko) ? ` <span class="src">${tki || "?"}↑ ${tko || "?"}↓</span>` : "";
    const src = r.has_artifacts ? ` <span class="src">${(r.sources || []).join("+")}</span>` : "";
    return `<div class="run-item" data-id="${r.id}">
      <div class="t">${r.ticker} <span class="d">${r.date || ""}</span></div>
      <div class="d">${r.status === "done" ? ratingChip(r.rating || "Review") : ""}
        ${statusBadge}${owner}${prof}${tok}${src}</div>
    </div>`;
  }).join("") : "<div class='empty'>No runs yet - use 'New analysis…'.</div>";
  for (const el of document.querySelectorAll(".run-item"))
    el.onclick = () => { setHash(`/run/${el.dataset.id}`); selectRun(el.dataset.id); };
}

function setScope(scope) {
  SCOPE = scope;
  $("scope-all").classList.toggle("active", scope === "all");
  $("scope-mine").classList.toggle("active", scope === "mine");
  renderRuns();
}

function validRunId(id) {
  const s = String(id);
  return /^\d+$/.test(s) || s.startsWith("art:");
}

function runPerformanceHtml(run) {
  const p = run.performance || {};
  if (p.error) return `<span class="src">Performance: ${htmlEsc(p.error)}</span>`;
  const tone = perfTone(p.returnPct);
  const sessions = typeof p.sessions === "number"
    ? `${p.sessions} session${p.sessions === 1 ? "" : "s"}` : "";
  const prices = typeof p.baselineClose === "number"
    ? `$${Number(p.baselineClose).toFixed(2)} → $${Number(p.lastClose).toFixed(2)}`
    : "";
  return `
    <span class="verdict-chip ${verdictTone(p.verdict)}">${htmlEsc(p.verdict || "?")}</span>
    ${p.action && p.action !== "?" ? `<span class="verdict-chip action ${verdictTone(p.action)}">${htmlEsc(p.action)}</span>` : ""}
    ${p.mixed ? '<span class="verdict-chip mixed">mixed</span>' : ""}
    <span>Since ${htmlEsc(p.baselineDate || "?")}: <b class="${tone}">${perfPct(p.returnPct)}</b></span>
    ${sessions ? `<span class="src">${htmlEsc(sessions)}</span>` : ""}
    ${prices ? `<span class="src">${htmlEsc(prices)}</span>` : ""}
    ${perfHitBadge(p.hit)}
    ${typeof p.maxDrawdownPct === "number" ? `<span class="src">max DD ${perfPct(p.maxDrawdownPct)}</span>` : ""}
    ${p.verdictSummary ? `<span class="run-perf-summary" title="${htmlEsc(p.verdictSummary)}">${htmlEsc(p.verdictSummary)}</span>` : ""}
  `;
}

function performanceHtml(run) {
  const p = run.performance;
  if (!p) return "<p class='empty'>No performance data.</p>";
  if (p.error) return `<p class='empty'>${htmlEsc(p.error)}</p>`;
  const marks = p.milestones || {};
  const milestones = ["1", "5", "10", "20"]
    .filter((key) => typeof marks[key] === "number")
    .map((key) => `+${key}d <b class="${perfTone(marks[key])}">${perfPct(marks[key])}</b>`)
    .join(" · ") || "—";
  const rows = [
    ["Verdict", `${htmlEsc(p.verdict || "?")}${p.action && p.action !== "?" ? ` · action ${htmlEsc(p.action)}` : ""}${p.mixed ? " · mixed" : ""}`],
    ["Call", perfHitBadge(p.hit)],
    ["Baseline", `${htmlEsc(p.baselineDate || "?")} close $${Number(p.baselineClose).toFixed(2)}`],
    ["Latest", `${htmlEsc(p.lastDate || "?")} close $${Number(p.lastClose).toFixed(2)}`],
    ["Return since analysis", `<b class="${perfTone(p.returnPct)}">${perfPct(p.returnPct)}</b>`],
    ["Sessions", String(p.sessions ?? "—")],
    ["Milestones", milestones],
    ["Max run-up", perfPct(p.maxRunUpPct)],
    ["Max drawdown", perfPct(p.maxDrawdownPct)],
    ["Source", htmlEsc(p.source || "—")],
  ];
  if (p.pending) rows.push(["Status", "analysis date is after the latest bar"]);
  return `<div class="perf-detail">
    <table class="perf-table"><tbody>
      ${rows.map(([key, value]) => `<tr><th>${key}</th><td>${value}</td></tr>`).join("")}
    </tbody></table>
    ${p.verdictSummary ? `<p class="perf-summary">${htmlEsc(p.verdictSummary)}</p>` : ""}
  </div>`;
}

async function selectRun(id, preferredTab) {
  if (!validRunId(id)) {          // stale single-user-era state -> clean it up
    localStorage.removeItem("viewer.lastRun");
    localStorage.removeItem("viewer.lastRun." + ME.username);
    if (!suppressHash) setHash("/run", true);
    return;
  }
  let run;
  try { run = await api(`/api/runs/${id}`); }
  catch (e) { $("run-content") && ($("run-content").innerHTML = ""); return; }
  CURRENT = run;
  localStorage.setItem("viewer.lastRun." + ME.username, String(id));
  $("run-empty").hidden = true;
  $("run-detail").hidden = false;
  for (const el of document.querySelectorAll(".run-item"))
    el.classList.toggle("active", String(el.dataset.id) === String(id));
  $("run-title").textContent = `${run.ticker} · ${run.date || run.id}`;
  const ratingSpan = $("run-rating");
  ratingSpan.textContent = run.rating || "?";
  ratingSpan.className = `rating ${run.rating || "Review"}`;
  ratingSpan.hidden = run.status !== "done";
  const ownerChip = $("run-owner");
  if (ME.mode !== "single" && run.owner) {
    ownerChip.hidden = false;
    ownerChip.textContent = `by ${run.owner}`;
  } else {
    ownerChip.hidden = true;
  }

  const perfStrip = $("run-performance");
  if (perfStrip) {
    if (run.status === "done" && run.performance) {
      perfStrip.hidden = false;
      perfStrip.innerHTML = runPerformanceHtml(run);
    } else {
      perfStrip.hidden = true;
      perfStrip.innerHTML = "";
    }
  }

  const chart = run.chart || {};
  const tvBtn = $("tv-btn"), tvInd = $("tv-indicators");
  if (chart.url) {
    tvBtn.hidden = false; tvBtn.href = chart.url;
    tvBtn.textContent = `📈 TradingView ${chart.symbol || ""}`;
    tvInd.hidden = false; tvInd.textContent = chart.label || "";
  } else { tvBtn.hidden = true; tvInd.hidden = true; }

  if (run.status && run.status !== "done") {
    $("run-subtabs").innerHTML = "";
    const title = run.status === "failed" ? "Analysis failed"
      : `Analysis ${run.status}`;
    const retry = run.status === "failed"
      ? `<button id="retry-btn" class="navbtn accent">&#8635; Retry analysis</button>`
      : "";
    $("run-content").innerHTML =
      `<div class="run-failed"><h3>${title}</h3>` +
      `<p>${htmlEsc(run.error || "no error message recorded")}</p>` +
      `${retry}</div>`;
    if (run.status === "failed") $("retry-btn").onclick = () => retryRun(run);
    return;
  }

  const tabs = [];
  const S = run.sections || {};
  if (S.portfolio && S.portfolio.decision) tabs.push(["decision", "Decision", S.portfolio.decision]);
  if (S.complete_report) tabs.push(["complete", "Complete report", S.complete_report]);
  if (S.flat_reports && S.flat_reports.final_trade_decision)
    tabs.push(["decision", "Decision", S.flat_reports.final_trade_decision]);
  for (const [k, v] of Object.entries(S.flat_reports || {}))
    if (!["final_trade_decision", "complete_report"].includes(k)) tabs.push([`r:${k}`, k, v]);
  if (S.analysts && Object.keys(S.analysts).length) tabs.push(["analysts", "Analysts", null]);
  if (S.research && Object.keys(S.research).length) tabs.push(["debate", "Research debate", null]);
  if (S.trading && Object.keys(S.trading).length) tabs.push(["trader", "Trader", null]);
  if (S.risk && Object.keys(S.risk).length) tabs.push(["risk", "Risk", null]);
  if (run.raw_state) tabs.push(["raw", "Raw JSON", null]);
  if (run.status === "done" && run.performance) tabs.push(["performance", "Performance", null]);
  if (run.chart) tabs.push(["chart", "Chart", null]);
  if (!tabs.length) tabs.push(["none", "(artifacts not found for this run)", [null]]);

  RUN_TAB = preferredTab && tabs.some(t => t[0] === preferredTab) ? preferredTab : tabs[0][0];
  const bar = $("run-subtabs"); bar.innerHTML = "";
  for (const [key, label] of tabs.map(t => [t[0], t[1]])) {
    const b = document.createElement("button");
    b.textContent = label; b.dataset.tab = key;
    b.onclick = () => { RUN_TAB = key; setHash(`/run/${id}/${key}`, true); loadRunTab(run, tabs); };
    bar.appendChild(b);
  }
  loadRunTab(run, tabs);
}

function loadRunTab(run, tabs) {
  for (const b of $("run-subtabs").children)
    b.classList.toggle("active", b.dataset.tab === RUN_TAB);
  const content = $("run-content");
  const hit = tabs.find(t => t[0] === RUN_TAB);
  if (!hit) { content.innerHTML = "<p class='empty'>(missing)</p>"; return; }
  const [key, , md] = hit;
  if (key === "analysts") content.innerHTML = sectionsHtml(run.sections.analysts);
  else if (key === "debate") content.innerHTML = sectionsHtml(run.sections.research);
  else if (key === "risk") content.innerHTML = sectionsHtml(run.sections.risk);
  else if (key === "trader") content.innerHTML = sectionsHtml(run.sections.trading);
  else if (key === "raw") content.innerHTML = "<pre class='job-log'>" +
    JSON.stringify(run.raw_state, null, 2).replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</pre>";
  else if (key === "performance") content.innerHTML = performanceHtml(run);
  else if (key === "chart") renderChartTab(content, run.chart);
  else content.innerHTML = miniMarkdown(md);
}

/* ---------------- pipeline (admin) ---------------- */
async function loadPipelineTab(name) {
  const c = $("pipeline-content");
  let art;
  try { art = await api("/api/pipeline"); }
  catch (e) { c.innerHTML = `<p class='empty'>${e.message}</p>`; return; }
  if (name === "graph") {
    c.innerHTML = "";
    const note = document.createElement("p");
    note.className = "graph-src";
    note.textContent = `graph source: ${art.graph.source}`;
    const box = document.createElement("div");
    box.className = "mermaid-box";
    const pre = document.createElement("pre");
    pre.className = "mermaid";
    pre.textContent = art.graph.mermaid || "graph TD; EMPTY((no graph))";
    box.appendChild(pre);
    c.appendChild(note); c.appendChild(box);
    if (window.mermaid) {
      try {
        window.mermaid.initialize({ startOnLoad: false, securityLevel: "loose" });
        await window.mermaid.run();
      } catch (e) { note.textContent += " — mermaid render failed: " + (e && e.message || e); }
    } else note.textContent += " — mermaid CDN unreachable; showing source";
  } else if (name === "spec") {
    const roles = Object.entries(art.spec.roles || {});
    c.innerHTML = `<h3>${roles.length} roles · ${art.spec.n_edges} edges · invariants: ` +
      (art.spec.invariants || []).join(", ") + "</h3>" +
      `<div class="role-grid">` + roles.map(([n, r]) => `
        <div class="role-card"><h4>${n}</h4>
          <span class="chip plain">${r.role_kind}</span><span class="chip plain">tier: ${r.llm_tier}</span>
          <div>writes: ${(r.writes_state || []).join(", ") || "—"}</div>
          <div>reads: ${(r.reads_state || []).length} keys · module: ${r.factory_module || "—"}</div>
          <ul>${Object.keys(r.tools || {}).map(t => `<li>${t}</li>`).join("")}</ul>
        </div>`).join("") + "</div>";
  } else {
    const doc = (art.docs || {})[name] || "(file not found)";
    c.innerHTML = `<div class="markdown">${miniMarkdown(doc)}</div>`;
  }
}

/* ---------------- TradingView chart tab ---------------- */
function loadTvJs(cb) {
  if (window.TradingView) return cb();
  const s = document.createElement("script");
  s.src = "https://s3.tradingview.com/tv.js";
  s.onload = cb; s.onerror = () => cb(new Error("tv.js unreachable"));
  document.head.appendChild(s);
}

function renderChartTab(container, chart) {
  container.innerHTML =
    "<p class='graph-src' id='native-chart-status'>loading exact-period chart…</p>" +
    "<div id='tvchart'></div>";
  const link = document.createElement("p");
  link.className = "graph-src";
  link.innerHTML = `📈 <a href="${chart.url}" target="_blank" rel="noopener">open on tradingview.com ↗</a>`;
  container.appendChild(link);
  fetch(`/api/chart/${CURRENT.id}`)
    .then(r => r.json()).then((data) => {
      if (data.error || !window.LightweightCharts) renderWidgetFallback(data.error || "charting library unavailable");
      else renderNativeChart(data);
    })
    .catch((e) => renderWidgetFallback(String(e)));
}

function renderWidgetFallback(reason) {
  const status = $("native-chart-status");
  if (status) status.textContent = `native chart unavailable (${reason}) — widget below applies the same indicator types at default parameters.`;
  const chart = CURRENT.chart || {};
  loadTvJs((err) => {
    if (err) {
      const box = $("tvchart");
      box.innerHTML = `<p class='empty'>tv.js unreachable (${err.message}) — use the link above.</p>`;
      return;
    }
    new window.TradingView.widget({ container_id: "tvchart", symbol: chart.symbol,
      interval: "D", theme: "dark", autosize: true, studies: chart.studies || [] });
  });
}

function renderNativeChart(data) {
  const status = $("native-chart-status");
  if (status) status.innerHTML = `${data.exchange || ""} · ${data.symbol} · daily — exact studies: ` +
    data.overlays.concat(data.panes).map(s => s.label).join(", ");
  const L = window.LightweightCharts;
  const chart = L.createChart($("tvchart"), {
    layout: { background: { color: "#161b22" }, textColor: "#d6dee8" },
    grid: { vertLines: { color: "#242b34" }, horzLines: { color: "#242b34" } },
    autoSize: true,
  });
  const candle = chart.addSeries(L.CandlestickSeries,
    { upColor: "#2ea86b", downColor: "#d95f5f", wickUpColor: "#2ea86b", wickDownColor: "#d95f5f",
      priceLineVisible: false, lastValueVisible: false });
  candle.setData(data.candles);
  const PALETTE = ["#4da3ff", "#f0c36b", "#c792ea", "#7ce8d8", "#ff9f6e"];
  data.overlays.forEach((o, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    const add = (arr, w) => { if (arr && arr.length) { const s = chart.addSeries(L.LineSeries, { color, lineWidth: w }); s.setData(arr); } };
    add(o.line, 2); add(o.line2, 1); add(o.line3, 1);
  });
  data.panes.forEach((p) => {
    const paneIdx = p.kind === "MACD" ? 2 : 1;
    if (p.line) chart.addSeries(L.LineSeries, { color: "#4da3ff" }, paneIdx).setData(p.line);
    if (p.line2) chart.addSeries(L.LineSeries, { color: "#f0c36b" }, paneIdx).setData(p.line2);
    if (p.hist) chart.addSeries(L.HistogramSeries, { color: "#60a5fa" }, paneIdx)
      .setData(p.hist.map(d => ({ time: d.time, value: d.value,
        color: d.value >= 0 ? "#60a5fa" : "#fb923c" })));
  });
}

/* ---------------- new analysis ---------------- */
function setRunEnabled(allowed) {
  const b = $("new-run-link");
  b.disabled = !allowed;
  b.title = allowed ? "" : "start the viewer with --allow-run to enable";
}
function openModal() { $("run-modal").hidden = false; }
function closeModal() { $("run-modal").hidden = true; }

async function loadProfiles() {
  try {
    const { profiles } = await api("/api/profiles");
    const sel = $("nr-profile");
    sel.innerHTML = Object.entries(profiles).map(([name, p]) =>
      `<option value="${name}">${p.label}</option>`).join("");
    sel.value = "quality";
    const update = () => {
      const p = profiles[sel.value];
      $("nr-rationale").textContent = p ? `quick: ${p.quick} · deep: ${p.deep} — ${p.rationale}` : "";
    };
    sel.onchange = update; update();
  } catch (e) { /* optional */ }
}

async function retryRun(run) {
  const analysts = (run.analysts && run.analysts.length)
    ? run.analysts : ["market", "news"];
  const profile = run.profile || "quality";
  if (!confirm(`Re-run ${run.ticker} on ${run.date} with profile "${profile}"? ` +
               `~29 LLM calls, ~166k tokens, ~2 min. Failed runs are not ` +
               `counted against your quota.`)) return;
  try {
    await api("/api/run", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker: run.ticker, date: run.date,
                             analysts, profile }),
    });
  } catch (e) { alert("rejected: " + e.message); return; }
  openModal();
  pollJob();
}

async function submitRun() {
  const ticker = $("nr-ticker").value.trim();
  const date = $("nr-date").value;
  const profile = $("nr-profile").value;
  const analysts = [...document.querySelectorAll("#run-modal .analysts input:checked")].map(el => el.value);
  if (!confirm(`Run ${ticker} on ${date} with profile "${profile}"? ` +
               `~29 LLM calls, ~166k tokens, ~2 min.`)) return;
  openModal();
  try {
    await api("/api/run", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker, date, analysts, profile }) });
  } catch (e) { alert("rejected: " + e.message); return; }
  pollJob();
}

function finishJobUi(job) {
  const log = $("job-log");
  log.textContent += `\n\n→ status: ${job.status} (exit ${job.exit_code}, ` +
    `${job.elapsed_s}s, ${fmtTok(job.tokens_in) || "?"}↑ ${fmtTok(job.tokens_out) || "?"}↓)`;
  if (job.status === "done") {
    localStorage.setItem("viewer.lastRun." + ME.username, String(job.run_id));
    setHash(`/run/${job.run_id}`);
    loadRuns().then(() => selectRun(String(job.run_id)));
  } else loadRuns();
  loadUsage();
}

async function pollJob() {
  const log = $("job-log");
  const { job } = await apiQ("/api/jobs/current");
  if (!job) { log.textContent = "(no job yet)"; return; }
  log.textContent = job.log_tail.join("\n");
  log.scrollTop = log.scrollHeight;
  if (job.status !== "running") { finishJobUi(job); return; }
  if (window.EventSource) {
    try {
      const es = new EventSource(`/api/jobs/stream?run_id=${job.run_id}`);
      es.onmessage = (ev) => {
        log.textContent += "\n" + ev.data;
        log.scrollTop = log.scrollHeight;
      };
      es.addEventListener("done", (ev) => {
        es.close();
        try { finishJobUi(JSON.parse(ev.data)); } catch (e) { finishJobUi(job); }
      });
      es.addEventListener("error", () => { es.close();
        if (log.dataset.esfail !== "1") { log.dataset.esfail = "1"; setTimeout(pollJob, 1200); } });
      return;
    } catch (e) { /* fall through to polling */ }
  }
  setTimeout(pollJob, 1500);
}

async function checkJobChip() {
  try {
    const st = await apiQ("/api/jobs/current");
    setRunEnabled(st.allowed !== false && !quotaReached);
    const chip = $("job-chip");
    const active = !!(st.job && (st.job.status === "running" || st.job.status === "queued"));
    chip.hidden = !active;
    chip.textContent = `job ${st.job?.status}…`;
  } catch (e) { /* noop */ }
}

let quotaReached = false;

async function loadUsage() {
  try {
    const u = await apiQ("/api/usage");
    const chip = $("usage-chip");
    const tok = fmtTok(u.tokens_in + u.tokens_out) || "0";
    const hours = u.window_hours || 5;
    if (u.unlimited) chip.textContent = `runs ${u.runs} (${hours}h) · ${tok} tok`;
    else chip.textContent = `runs ${u.runs}/${u.quota} (${hours}h) · ${tok} tok`;
    chip.classList.toggle("warn", !u.unlimited && u.runs >= 0.8 * u.quota);
    chip.title = u.failed
      ? `${u.failed} failed run(s) in this window - not counted against quota`
      : "";
    chip.hidden = false;
    quotaReached = !u.unlimited && u.runs >= u.quota;
    $("nr-run").disabled = quotaReached;
    $("nr-run").title = quotaReached
      ? `quota reached - resets as runs age out of the ${hours}-hour window` : "";
  } catch (e) { /* noop */ }
}

/* ---------------- news ---------------- */
const NEWS_MAX = 10;
const NEWS_TICKER_RE = /^[A-Z][A-Z0-9.\-=]{0,11}$/;
const NEWS_SOURCE_LABELS = {
  yahoo: "Yahoo", finviz: "Finviz", google: "Google", massive: "Massive",
  google_news: "Google News", yahoo_earnings: "Yahoo Earnings",
};
const NEWS = {
  initialized: false,
  loading: false,
  tickers: [],
  sources: ["yahoo", "finviz", "google", "massive"],
  filter: "headlines",
  articles: [],
  positiveTickers: [],
  sourceStatus: null,
  activeSources: [],
  marketWide: false,
  updated: null,
  error: null,
  notice: "",
  autoAdd: localStorage.getItem("rea-news-auto-add") !== "0",
  autoAddRunning: false,
  archive: [],
  archiveLoaded: false,
  snapshots: { headlines: null, earnings: null },
  requestId: 0,
};

function newsHasLoaded() {
  return Boolean(NEWS.snapshots[NEWS.filter]);
}

function newsLoadSnapshot(filter) {
  const snap = NEWS.snapshots[filter];
  NEWS.articles = snap ? snap.articles || [] : [];
  NEWS.positiveTickers = snap ? snap.positiveTickers || [] : [];
  NEWS.sourceStatus = snap ? snap.sourceStatus || null : null;
  NEWS.activeSources = snap ? snap.activeSources || [] : [];
  NEWS.marketWide = snap ? Boolean(snap.marketWide) : false;
  NEWS.updated = snap ? snap.updated || null : null;
  NEWS.error = snap ? snap.error || null : null;
  NEWS.notice = snap ? snap.notice || "" : "";
}

function newsStoreSnapshot(filter, data) {
  NEWS.snapshots[filter] = {
    articles: data.articles || [],
    positiveTickers: data.positiveTickers || [],
    sourceStatus: data.sourceStatus || null,
    activeSources: data.activeSources || [],
    marketWide: Boolean(data.marketWide),
    updated: data.updated || null,
    error: data.error || null,
    notice: data.notice || "",
  };
  if (NEWS.filter === filter) newsLoadSnapshot(filter);
}

function newsInvalidate(filter) {
  NEWS.snapshots[filter] = null;
  if (NEWS.filter === filter) newsLoadSnapshot(filter);
}

function newsMarkSaved(urls, saved) {
  const snap = NEWS.snapshots.earnings;
  if (snap) {
    for (const article of snap.articles || []) {
      if (urls.has(article.url)) article.saved = saved;
    }
  }
  if (NEWS.filter === "earnings") {
    for (const article of NEWS.articles || []) {
      if (urls.has(article.url)) article.saved = saved;
    }
  }
}

function newsTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function newsPublished(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
}

function newsEmpty(text) {
  return `<div class="news-empty">${htmlEsc(text)}</div>`;
}

function newsStatusHtml() {
  const isEarnings = NEWS.filter === "earnings";
  if (NEWS.error) return `<span class="news-error-text">${htmlEsc(NEWS.error)}</span>`;
  if (!isEarnings) {
    if (!NEWS.tickers.length) return "Add a ticker or load your watchlists.";
    if (!NEWS.sources.length) return "Select at least one source.";
  }
  if (NEWS.loading) {
    return isEarnings ? "Fetching market earnings…" : "Fetching headlines…";
  }
  if (!newsHasLoaded()) {
    return isEarnings
      ? "Not loaded — press Refresh to fetch the market-wide feed."
      : "Not loaded — press Refresh to fetch headlines.";
  }
  if (!NEWS.sourceStatus) return "Ready.";
  const sources = isEarnings && NEWS.activeSources.length
    ? NEWS.activeSources : NEWS.sources;
  const parts = sources.map((source) => {
    const status = NEWS.sourceStatus?.[source] || { ok: 0, empty: 0, error: 0 };
    const errors = status.error ? ` · ${status.error} error${status.error === 1 ? "" : "s"}` : "";
    return `<span class="news-ledger">${NEWS_SOURCE_LABELS[source] || source} ${status.ok} ok${errors}</span>`;
  });
  return parts.join("");
}

function renderNews() {
  const count = $("news-count");
  const updated = $("news-updated");
  const refresh = $("news-refresh");
  if (!count || !updated || !refresh) return;
  const isEarnings = NEWS.filter === "earnings";

  count.textContent = isEarnings
    ? "market-wide"
    : `${NEWS.tickers.length} / ${NEWS_MAX} tickers`;
  updated.textContent = NEWS.loading
    ? "Fetching…"
    : NEWS.updated ? `Updated ${newsTime(NEWS.updated)}` : "";
  refresh.disabled = NEWS.loading
    || (!isEarnings && (!NEWS.tickers.length || !NEWS.sources.length));
  const subtitle = $("news-subtitle");
  if (subtitle) {
    subtitle.textContent = isEarnings
      ? "Market-wide earnings highlights and surprises · press Refresh to load"
      : "Per-ticker headlines from Yahoo Finance, Finviz and Google Finance · press Refresh to load";
  }
  for (const tab of document.querySelectorAll(".news-tab")) {
    const active = tab.dataset.newsFilter === NEWS.filter;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
  const autoWrap = $("news-auto-wrap");
  if (autoWrap) autoWrap.hidden = !isEarnings;
  const autoBox = $("news-auto-add");
  if (autoBox) autoBox.checked = NEWS.autoAdd;
  const notice = $("news-notice");
  if (notice) {
    notice.hidden = !NEWS.notice;
    notice.textContent = NEWS.notice;
  }
  const marketNote = $("news-market-note");
  if (marketNote) marketNote.hidden = !isEarnings;
  const savedSection = $("news-saved-section");
  if (savedSection) savedSection.hidden = !isEarnings;
  for (const id of ["news-add-form", "news-watchlists", "news-sources",
                    "news-count", "news-tickers"]) {
    const node = $(id);
    if (node) node.hidden = isEarnings;
  }

  const input = $("news-ticker-input");
  if (input) input.disabled = isEarnings || NEWS.tickers.length >= NEWS_MAX;

  for (const box of document.querySelectorAll("#news-sources input")) {
    box.checked = NEWS.sources.includes(box.value);
  }

  $("news-tickers").innerHTML = NEWS.tickers.length
    ? NEWS.tickers.map((symbol) => `
      <button type="button" class="news-ticker" data-news-symbol="${htmlEsc(symbol)}"
              title="Remove ${htmlEsc(symbol)}">
        ${htmlEsc(symbol)}${sugarMark(symbol)} <span aria-hidden="true">✕</span>
      </button>`).join("")
    : '<span class="news-empty-inline">No tickers selected.</span>';

  $("news-status").innerHTML = newsStatusHtml();

  if (NEWS.loading) {
    $("news-feed").innerHTML =
      `<div class="news-loading"><span class="spinner"></span> ${isEarnings ? "Fetching market earnings…" : "Fetching headlines…"}</div>`;
    return;
  }
  if (NEWS.error) {
    $("news-feed").innerHTML = newsEmpty(NEWS.error);
    return;
  }
  if (!isEarnings && !NEWS.tickers.length) {
    $("news-feed").innerHTML = newsEmpty(
      "No tickers selected. Use your watchlists or add a ticker above.",
    );
    return;
  }
  if (!isEarnings && !NEWS.sources.length) {
    $("news-feed").innerHTML = newsEmpty("Select at least one news source.");
    return;
  }
  if (!newsHasLoaded()) {
    $("news-feed").innerHTML = newsEmpty(
      isEarnings
        ? "Market-wide earnings feed is not loaded. Press Refresh to fetch it."
        : "News is not loaded. Add tickers if needed, then press Refresh.",
    );
    return;
  }
  if (!NEWS.articles.length) {
    $("news-feed").innerHTML = newsEmpty(
      isEarnings
        ? "No high-signal earnings headlines right now. Try Refresh."
        : "No headlines returned. Check the source status or try Refresh.",
    );
    return;
  }

  $("news-feed").innerHTML = NEWS.articles.map((article) => {
    const source = String(article.source || "");
    const label = NEWS_SOURCE_LABELS[source] || source || "News";
    const sourceClass = source.replace(/[^a-z]/gi, "").toLowerCase();
    const tickers = (article.tickers || [])
      .map((ticker) => `<span class="news-ticker-badge">${htmlEsc(ticker)}</span>`)
      .join("");
    const published = article.published
      ? `<span class="news-published">${htmlEsc(newsPublished(article.published))}</span>`
      : "";
    const badges = (article.badges || [])
      .map((badge) => `<span class="news-badge">${htmlEsc(badge)}</span>`)
      .join("");
    const publisher = article.publisher && article.publisher !== label
      ? `<span class="news-publisher">${htmlEsc(article.publisher)}</span>` : "";
    const saved = article.saved
      ? '<span class="news-saved-pill">Saved to Earnings</span>' : "";
    return `<article class="news-item${article.saved ? " saved" : ""}">
      <div class="news-item-top">
        <span class="news-source news-source-${sourceClass}">${htmlEsc(label)}</span>
        ${publisher}
        ${saved}
        <span class="news-item-tickers">${tickers}</span>
        ${badges}
        ${published}
      </div>
      <a class="news-title" href="${htmlEsc(article.url)}"
         target="_blank" rel="noopener noreferrer">${htmlEsc(article.title)}</a>
    </article>`;
  }).join("");
}

async function fetchNews(refresh = false) {
  const filter = NEWS.filter;
  const isEarnings = filter === "earnings";
  if (!isEarnings && (!NEWS.tickers.length || !NEWS.sources.length)) {
    NEWS.loading = false;
    renderNews();
    return;
  }
  const requestId = ++NEWS.requestId;
  NEWS.loading = true;
  NEWS.error = null;
  NEWS.notice = "";
  renderNews();
  try {
    const params = new URLSearchParams();
    if (!isEarnings) {
      params.set("tickers", NEWS.tickers.join(","));
      params.set("sources", NEWS.sources.join(","));
    }
    params.set("filter", filter);
    if (refresh) params.set("refresh", "1");
    const data = await api(`/api/news?${params.toString()}`);
    if (requestId !== NEWS.requestId) return;
    newsStoreSnapshot(filter, {
      articles: Array.isArray(data.articles) ? data.articles : [],
      positiveTickers: Array.isArray(data.positiveTickers)
        ? data.positiveTickers : [],
      sourceStatus: data.sourceStatus || null,
      activeSources: Array.isArray(data.sources) ? data.sources : NEWS.sources,
      marketWide: !!data.marketWide,
      updated: data.fetchedAt || null,
      error: null,
    });
    NEWS.loading = false;
    if (NEWS.filter === filter) renderNews();
    if (isEarnings) {
      if (NEWS.autoAdd) await autoAddEarnings();
      else await loadEarningsArchive();
      if (NEWS.filter === filter) renderNews();
    }
  } catch (err) {
    if (requestId !== NEWS.requestId) return;
    newsStoreSnapshot(filter, {
      articles: [],
      positiveTickers: [],
      sourceStatus: null,
      activeSources: isEarnings ? NEWS.activeSources : NEWS.sources,
      marketWide: isEarnings,
      updated: null,
      error: err.message || String(err),
    });
    NEWS.loading = false;
    if (NEWS.filter === filter) renderNews();
  } finally {
    if (requestId === NEWS.requestId && NEWS.filter === filter) {
      NEWS.loading = false;
    }
  }
}

async function autoAddEarnings() {
  if (NEWS.autoAddRunning) return;
  NEWS.autoAddRunning = true;
  try {
    const data = await api("/api/news/earnings/auto-add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (Array.isArray(data.savedUrls) && data.savedUrls.length) {
      newsMarkSaved(new Set(data.savedUrls), true);
    }
    if (NEWS.filter === "earnings" && Array.isArray(data.added) && data.added.length) {
      const symbols = data.added.map((item) => item.symbol).join(", ");
      NEWS.notice = `Saved ${data.added.length} positive earnings item`
        + `${data.added.length === 1 ? "" : "s"} to Earnings: ${symbols}`;
    }
    await loadEarningsArchive();
    if (NEWS.filter === "earnings") renderNews();
  } catch (err) {
    if (NEWS.filter === "earnings") {
      NEWS.notice = `Auto-save unavailable: ${err.message || String(err)}`;
    }
    await loadEarningsArchive();
    if (NEWS.filter === "earnings") renderNews();
  } finally {
    NEWS.autoAddRunning = false;
  }
}

async function loadEarningsArchive() {
  try {
    const data = await api("/api/news/earnings/archive?limit=100", null, true);
    NEWS.archive = Array.isArray(data.articles) ? data.articles : [];
    NEWS.archiveLoaded = true;
    renderEarningsArchive();
  } catch (err) {
    NEWS.archive = [];
    NEWS.archiveLoaded = false;
    const list = $("news-saved-list");
    if (list) {
      list.innerHTML = `<div class="news-empty">Archive unavailable: ${htmlEsc(err.message || String(err))}</div>`;
    }
  }
}

function renderEarningsArchive() {
  const list = $("news-saved-list");
  const count = $("news-saved-count");
  if (!list) return;
  if (count) count.textContent = `${NEWS.archive.length} saved`;
  if (!NEWS.archive.length) {
    list.innerHTML = '<div class="news-empty">No saved earnings news yet. Auto-added articles will appear here.</div>';
    return;
  }
  list.innerHTML = NEWS.archive.map((item) => {
    const tickers = (item.tickers || [])
      .map((ticker) => `<span class="news-ticker-badge">${htmlEsc(ticker)}</span>`)
      .join("");
    const note = item.note
      ? `<span class="news-badge">${htmlEsc(item.note)}</span>` : "";
    const source = item.publisher || item.source || "Saved";
    const added = item.added_at
      ? `<span class="news-published">saved ${htmlEsc(newsPublished(new Date(item.added_at * 1000).toISOString()))}</span>`
      : "";
    return `<article class="news-item saved archive-item">
      <div class="news-item-top">
        <span class="news-source">${htmlEsc(source)}</span>
        ${note}
        <span class="news-item-tickers">${tickers}</span>
        ${added}
        <button class="news-archive-remove" type="button"
                data-archive-id="${item.id}" title="Remove from saved news">Remove</button>
      </div>
      <a class="news-title" href="${htmlEsc(item.url)}" target="_blank"
         rel="noopener noreferrer">${htmlEsc(item.title)}</a>
      ${item.published ? `<div class="news-archive-meta">published ${htmlEsc(newsPublished(item.published))}</div>` : ""}
    </article>`;
  }).join("");
}

async function removeArchivedNews(id) {
  try {
    const item = NEWS.archive.find((entry) => Number(entry.id) === Number(id));
    await api("/api/news/earnings/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "remove", id }),
    });
    if (item) {
      newsMarkSaved(new Set([item.url]), false);
    }
    await loadEarningsArchive();
    renderNews();
  } catch (err) {
    NEWS.notice = `Could not remove saved news: ${err.message || String(err)}`;
    renderNews();
  }
}

async function loadNewsWatchlists() {
  try {
    const data = await apiQ("/api/watchlists");
    const seen = new Set();
    const symbols = [];
    for (const list of data.watchlists || []) {
      for (const symbol of list.symbols || []) {
        const clean = String(symbol).toUpperCase();
        if (!seen.has(clean) && symbols.length < NEWS_MAX) {
          seen.add(clean);
          symbols.push(clean);
        }
      }
    }
    NEWS.tickers = symbols;
    NEWS.error = null;
    newsInvalidate("headlines");
    NEWS.notice = "Watchlists loaded — press Refresh to fetch news.";
    renderNews();
  } catch (err) {
    NEWS.error = err.message || String(err);
    renderNews();
  }
}

async function initNewsView() {
  if (NEWS.initialized) {
    renderNews();
    return;
  }
  NEWS.initialized = true;
  renderNews();
  await loadNewsWatchlists();          // local watchlists only, no news fetch
  void loadEarningsArchive();          // local archive only, no news fetch
}

function addNewsTicker(symbol) {
  const clean = String(symbol || "").trim().toUpperCase();
  if (!NEWS_TICKER_RE.test(clean)) {
    alert("Enter a valid ticker");
    return false;
  }
  if (NEWS.tickers.includes(clean)) {
    alert(`${clean} is already in the news feed`);
    return false;
  }
  if (NEWS.tickers.length >= NEWS_MAX) {
    alert(`News supports up to ${NEWS_MAX} tickers`);
    return false;
  }
  NEWS.tickers.push(clean);
  NEWS.tickers.sort();
  newsInvalidate("headlines");
  NEWS.notice = "Ticker added — press Refresh to fetch news.";
  renderNews();
  return true;
}

function removeNewsTicker(symbol) {
  NEWS.tickers = NEWS.tickers.filter((item) => item !== symbol);
  newsInvalidate("headlines");
  NEWS.notice = "Ticker removed — press Refresh to update.";
  renderNews();
}

/* ---------------- situational awareness ---------------- */
const SA = {
  data: null, loading: false, error: null,
  requestedAsOf: null, generation: 0,
};
const SA_SNAPSHOT_HISTORY = 5;
const DATA_FRESHNESS = {
  latestSession: null,
  latestFetchedAt: null,
  latestGeneratedAt: null,
  expectedSession: null,
  marketData: null,
  coverage: { requested: null, withData: null, failed: null, stale: null },
  tabs: {
    sa: { asOf: null, version: null },
    stocks: { asOf: null, version: null },
    screener: { asOf: null, version: null },
  },
};

function dataIsStale(asOf, version, latestSession, latestFetchedAt) {
  if (asOf && latestSession && asOf < latestSession) return true;
  const tabTime = Date.parse(version || "");
  const fetchTime = Date.parse(latestFetchedAt || "");
  return Number.isFinite(tabTime) && Number.isFinite(fetchTime)
    && tabTime < fetchTime;
}

function freshnessTime(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "?";
  return date.toLocaleString([], {
    month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function setTabFreshness(view, asOf, version) {
  const tab = DATA_FRESHNESS.tabs[view];
  if (!tab) return;
  tab.asOf = asOf || null;
  tab.version = version || null;
  renderFreshnessBadges();
}

function renderFreshnessBadges() {
  for (const [view, id] of [
    ["sa", "sa-freshness"],
    ["stocks", "stocks-freshness"],
    ["screener", "screen-freshness"],
  ]) {
    const badge = $(id);
    const tab = DATA_FRESHNESS.tabs[view];
    if (!badge || !tab) continue;
    const stale = dataIsStale(
      tab.asOf, tab.version,
      DATA_FRESHNESS.latestSession, DATA_FRESHNESS.latestFetchedAt,
    );
    if (!stale) {
      badge.hidden = true;
      badge.textContent = "";
      badge.removeAttribute("title");
      continue;
    }
    let text;
    if (tab.asOf && DATA_FRESHNESS.latestSession
        && tab.asOf < DATA_FRESHNESS.latestSession) {
      text = `STALE · ${tab.asOf} · latest ${DATA_FRESHNESS.latestSession}`;
    } else {
      text = `STALE · loaded ${freshnessTime(tab.version)} · latest ${
        freshnessTime(DATA_FRESHNESS.latestFetchedAt)}`;
    }
    badge.hidden = false;
    badge.textContent = text;
    badge.title = "This tab is showing older data than the latest fetch. Run Refresh data.";
  }
}

function renderDataRefreshWhen() {
  const label = $("data-refresh-when");
  if (!label) return;
  const button = $("data-refresh");
  if (!button || button.hidden) {
    label.hidden = true;
    return;
  }
  label.hidden = false;
  const at = DATA_FRESHNESS.latestFetchedAt;
  if (!at || Number.isNaN(Date.parse(at))) {
    label.textContent = DATA_REFRESHING ? "Refreshing…" : "Not refreshed yet";
    label.classList.remove("warn");
    label.title = "No industry data refresh has completed yet.";
    return;
  }
  const coverage = DATA_FRESHNESS.coverage || {};
  const failed = Number.isFinite(Number(coverage.failed))
    ? Number(coverage.failed) : 0;
  const stale = Number.isFinite(Number(coverage.stale))
    ? Number(coverage.stale) : 0;
  const expected = DATA_FRESHNESS.expectedSession;
  const session = DATA_FRESHNESS.latestSession;
  const lagging = Boolean(expected && session && session < expected);
  const requested = coverage.requested;
  const withData = coverage.withData;
  const bad = failed + stale;
  const warn = lagging
    || (requested != null && Number(requested) > 0
        && bad > Number(requested) * 0.05);
  label.textContent = `Refreshed ${freshnessTime(at)}`
    + (DATA_REFRESHING ? " · updating…" : "");
  label.classList.toggle("warn", warn);
  const lines = [`Last successful data refresh: ${new Date(at).toLocaleString()}`];
  if (session) {
    lines.push(`Data session: ${session}${
      lagging ? ` (expected ${expected})` : ""}`);
  } else if (lagging) {
    lines.push(`Expected session: ${expected}`);
  }
  if (requested != null && withData != null
      && Number.isFinite(Number(requested)) && Number.isFinite(Number(withData))) {
    lines.push(`Symbols: ${Number(withData).toLocaleString()} / ${
      Number(requested).toLocaleString()}`);
  }
  if (failed) lines.push(`${failed.toLocaleString()} symbol${failed === 1 ? "" : "s"} failed`);
  if (stale) lines.push(`${stale.toLocaleString()} symbol${stale === 1 ? "" : "s"} stale`);
  lines.push("Run Refresh data to update.");
  label.title = lines.join("\n");
}

async function loadDataFreshness() {
  try {
    const data = await apiQ("/api/data-freshness");
    DATA_FRESHNESS.latestSession = data.latestSession || null;
    DATA_FRESHNESS.latestFetchedAt = data.latestFetchedAt || null;
    DATA_FRESHNESS.latestGeneratedAt = data.latestGeneratedAt || null;
    DATA_FRESHNESS.expectedSession = data.expectedSession || null;
    DATA_FRESHNESS.marketData = data.marketData || null;
    DATA_FRESHNESS.coverage = data.coverage || DATA_FRESHNESS.coverage;
    renderFreshnessBadges();
    renderDataRefreshWhen();
  } catch {
    /* freshness is best effort */
    renderDataRefreshWhen();
  }
  maybeLoadCamLtfStates();
  maybeLoadRobo();
}

function saPct(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  return `${number >= 0 ? "+" : ""}${number.toFixed(digits)}%`;
}

function saNum(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return Number(value).toFixed(digits);
}

function saTone(value) {
  if (value === null || value === undefined) return "flat";
  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

const SA_SPARK_SERIES = new Map();
const SA_SPARK_CHARTS = new Map();
let SA_SPARK_SEQ = 0;

/** Register sparkline data and return its lightweight-charts host. */
function saSparkPlaceholder(values, tone = "") {
  const numeric = (values || []).filter((value) => Number.isFinite(value));
  if (numeric.length < 2) return '<span class="sa-spark-empty">—</span>';
  const id = `sa-spark-${++SA_SPARK_SEQ}`;
  SA_SPARK_SERIES.set(id, { values: numeric, tone });
  return `<div class="sa-spark${tone ? ` ${tone}` : ""}" data-sa-spark="${id}"`
    + ' aria-hidden="true"></div>';
}

function saSpark(history, key, tone = "") {
  return saSparkPlaceholder(
    (history || []).map((point) => Number(point[key])), tone);
}

function disposeSaSparks() {
  for (const chart of SA_SPARK_CHARTS.values()) {
    try { chart.remove(); } catch { /* already gone */ }
  }
  SA_SPARK_CHARTS.clear();
  SA_SPARK_SERIES.clear();
}

/** Render the registered sparklines into their placeholders. */
function mountSaSparks(root) {
  const L = window.LightweightCharts;
  const hosts = root?.querySelectorAll?.("[data-sa-spark]") || [];
  if (!L || !hosts.length) {
    SA_SPARK_SERIES.clear();
    return;
  }
  const colors = window.ScreenerChartColors?.chartColors?.(currentTheme()) || {};
  for (const host of hosts) {
    const entry = SA_SPARK_SERIES.get(host.dataset.saSpark);
    if (!entry) continue;
    const chart = L.createChart(host, {
      autoSize: true,
      layout: {
        background: { color: "transparent" },
        textColor: colors.text,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      rightPriceScale: { visible: false },
      timeScale: { visible: false },
      crosshair: { mode: L.CrosshairMode.Hidden },
      handleScroll: false,
      handleScale: false,
    });
    const series = chart.addSeries(L.LineSeries, {
      color: entry.tone === "down" ? colors.down : colors.up,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    series.setData(entry.values.map((value, index) => ({
      time: index + 1,
      value,
    })));
    chart.timeScale().fitContent();
    SA_SPARK_CHARTS.set(host, chart);
  }
  SA_SPARK_SERIES.clear();
}

function saSparkNet(history) {
  const values = (history || []).map(
    (point) => Number(point.mmUp) - Number(point.mmDown));
  const last = values.filter((value) => Number.isFinite(value)).at(-1);
  return saSparkPlaceholder(values, last >= 0 ? "up" : "down");
}

function saMaPill(label, above) {
  return `<span class="sa-ma-pill ${above ? "above" : "below"}">${label} ${above ? "▲" : "▼"}</span>`;
}

function saSectorRows(rows) {
  if (!rows || !rows.length) return '<div class="sa-muted">No sector data.</div>';
  const max = Math.max(...rows.map((row) => Math.abs(row.chg5d || 0)), 0.01);
  return rows.map((row) => {
    const change = row.chg5d;
    const width = Math.min(100, Math.abs(change || 0) / max * 100);
    return `<div class="sa-sector-row">
      <span class="sa-sector-name">${htmlEsc(row.ticker)} <small>${htmlEsc(row.name)}</small></span>
      <span class="sa-sector-bar"><i class="${saTone(change)}" style="width:${width.toFixed(1)}%"></i></span>
      <b class="${saTone(change)}">${saPct(change)}</b>
    </div>`;
  }).join("");
}

function syncSaHeader() {
  const eyebrow = $("sa-eyebrow");
  const title = $("sa-title");
  const subtitle = $("sa-subtitle");
  if (eyebrow) eyebrow.textContent = "Situational Awareness · US market";
  if (title) title.textContent = "Swing horizon · 3–5 days";
  if (subtitle) {
    subtitle.textContent = SA.data
      ? "Rules-based read of US breadth, trend, follow-through and sector leadership for the next 3–5 sessions."
      : SA.error
        ? "SA snapshot unavailable. Check the error below."
        : "Building a market assessment from US stock breadth and index structure…";
  }
}

function ensureSaData() {
  renderSa(SA.data);
  if (!SA.data && !SA.loading) {
    void loadSa(false);
  } else if (SA.data) {
    void loadCouncilLatest();
    void loadSaHistory();
    void loadCouncilLimits();
  }
}

function renderSa(data) {
  const content = $("sa-content");
  disposeSaSparks();
  const button = $("sa-refresh");
  const dateInput = $("sa-date");
  const latestButton = $("sa-latest");
  const session = $("sa-session");
  if (button) button.disabled = SA.loading;
  if (dateInput) {
    if (data?.range) {
      dateInput.min = data.range.minDate || "";
      dateInput.max = data.range.maxDate || "";
    }
    // Do not snap the picker back to the old session while a historical
    // request is in flight. Only replace the value after the response.
    if (!SA.loading) {
      dateInput.value = SA.error && SA.requestedAsOf
        ? SA.requestedAsOf
        : data?.asOf || "";
    }
  }
  if (latestButton) latestButton.hidden = !data || data.isLatest;
  if (session) {
    session.textContent = data && !data.isLatest
      ? `session ${data.asOf}` : data ? "latest session" : "";
  }
  if (!content) return;
  if (!data) {
    content.innerHTML = SA.loading
      ? '<div class="sa-loading"><span class="spinner"></span> Building market assessment…</div>'
      : SA.error
        ? `<div class="sa-error">SA data unavailable: ${htmlEsc(SA.error)}</div>`
        : '<div class="sa-loading"><span class="spinner"></span> Loading situational awareness…</div>';
    return;
  }
  const a = data.assessment || {};
  const t = data.trend || {};
  const b = data.breadth || {};
  const sectors = data.sectors || {};
  const industry = sectors.industryBreadth || {};
  const history = data.history || [];
  const thrust = b.lastThrust;
  const regime = a.regime || "range";
  const score = Number(a.score || 0);
  const playbook = (a.playbook || []).map((item) => `<li>${htmlEsc(item)}</li>`).join("");
  const notes = (data.notes || []).map((item) => `<li>${htmlEsc(item)}</li>`).join("");
  const leaders = (sectors.leaders || []).slice(0, 5);
  const laggards = (sectors.laggards || []).slice(0, 5);
  const leaderRows = leaders.map((row) => `<div class="sa-mini-row"><span>${htmlEsc(row.ticker)} <small>${htmlEsc(row.name)}</small></span><b class="${saTone(row.chg5d)}">${saPct(row.chg5d)}</b></div>`).join("");
  const laggardRows = laggards.map((row) => `<div class="sa-mini-row"><span>${htmlEsc(row.ticker)} <small>${htmlEsc(row.name)}</small></span><b class="${saTone(row.chg5d)}">${saPct(row.chg5d)}</b></div>`).join("");
  const maPills = [
    saMaPill("10D", t.above10),
    saMaPill("20D", t.above20),
    saMaPill("50D", t.above50),
    saMaPill("200D", t.above200),
  ].join("");
  const thrustText = thrust
    ? `${thrust.direction} ${thrust.up}/${thrust.down} · ${thrust.daysAgo === 0 ? "today" : `${thrust.daysAgo}d ago`}`
    : "No 300+ day in the last 10 sessions";

  content.innerHTML = `
    <section class="sa-hero sa-regime-${htmlEsc(regime)}">
      <div class="sa-hero-main">
        <div class="sa-regime-row">
          <span class="sa-regime-badge">${htmlEsc(a.label || "Range-bound")}</span>
          <span class="sa-confidence">${htmlEsc(a.confidence || "Medium")} confidence</span>
          <span class="sa-confidence">${Number(data.universe?.withData || 0).toLocaleString()} names</span>
        </div>
        <h2>${htmlEsc(a.posture || "Selective")}</h2>
        <p>${htmlEsc(a.fiveDay || "Insufficient data for a market scenario.")}</p>
        <div class="sa-hero-meta">
          <span>Long-term: ${htmlEsc(a.longTerm || "—")}</span>
          ${a.dominantTheme ? `<span>Theme: ${htmlEsc(a.dominantTheme.name)} ${saPct(a.dominantTheme.chg5d)} 5D</span>` : ""}
        </div>
      </div>
      <div class="sa-score-ring" style="--score:${Math.max(0, Math.min(100, score))}">
        <div><strong>${Math.round(score)}</strong><span>SA score</span></div>
      </div>
    </section>

    <div class="sa-verdicts">
      <div class="sa-verdict"><span>Breakouts likely</span><strong class="sa-verdict-${htmlEsc(String(a.breakouts || "No").toLowerCase())}">${htmlEsc(a.breakouts || "No")}</strong></div>
      <div class="sa-verdict"><span>Breakdowns likely</span><strong class="sa-verdict-${htmlEsc(String(a.breakdowns || "No").toLowerCase())}">${htmlEsc(a.breakdowns || "No")}</strong></div>
      <div class="sa-verdict"><span>Risk posture</span><strong>${htmlEsc(a.risk || "—")}</strong></div>
      <div class="sa-verdict"><span>Last breadth thrust</span><strong>${htmlEsc(thrustText)}</strong></div>
    </div>

    <div class="sa-grid">
      <section class="sa-card">
        <div class="sa-card-head"><h3>Market trend</h3><span>SPY</span></div>
        <div class="sa-big">${saNum(t.close)}</div>
        <div class="sa-return-row">
          <span>1D <b class="${saTone(t.chg1d)}">${saPct(t.chg1d)}</b></span>
          <span>5D <b class="${saTone(t.chg5d)}">${saPct(t.chg5d)}</b></span>
          <span>20D <b class="${saTone(t.chg20d)}">${saPct(t.chg20d)}</b></span>
          <span>1Y <b class="${saTone(t.chg1y)}">${saPct(t.chg1y)}</b></span>
        </div>
        ${saSpark(history, "spy", "up")}
        <div class="sa-ma-pills">${maPills}</div>
        <div class="sa-kv"><span>Drawdown from 52w high</span><b>${saPct(t.drawdownPct)}</b></div>
        <div class="sa-kv"><span>14-day ATR</span><b>${saPct(t.atrPct)}</b></div>
      </section>

      <section class="sa-card">
        <div class="sa-card-head"><h3>Breadth</h3><span>T2108-style</span></div>
        <div class="sa-big">${saNum(b.t2108, 1)}<small>% above 40D MA</small></div>
        <div class="sa-progress"><i style="width:${Math.max(0, Math.min(100, Number(b.t2108 || 0)))}%"></i></div>
        <div class="sa-return-row">
          <span>Above 20D <b>${saNum(b.above20, 1)}%</b></span>
          <span>Above 50D <b>${saNum(b.above50, 1)}%</b></span>
          <span>Above 200D <b>${saNum(b.above200, 1)}%</b></span>
        </div>
        ${saSpark(history, "t2108", "up")}
        <div class="sa-kv"><span>20% study up</span><b class="up">${saNum(b.up20, 2)}%</b><span>down</span><b class="down">${saNum(b.down20, 2)}%</b></div>
        <div class="sa-kv"><span>Up 3 days</span><b>${saNum(b.follow3, 1)}%</b><span>Up 5 days</span><b>${saNum(b.follow5, 1)}%</b></div>
      </section>

      <section class="sa-card">
        <div class="sa-card-head"><h3>Market Monitor</h3><span>4%+ moves</span></div>
        <div class="sa-mm-row">
          <div><span>Up</span><b class="up">${Number(b.mmUp || 0).toLocaleString()}</b></div>
          <div><span>Down</span><b class="down">${Number(b.mmDown || 0).toLocaleString()}</b></div>
          <div><span>Net</span><b class="${saTone(b.mmNet)}">${Number(b.mmNet || 0).toLocaleString()}</b></div>
        </div>
        ${saSparkNet(history)}
        <div class="sa-kv"><span>300+ up days / 10</span><b>${b.upThrustDays10 || 0}</b><span>300+ down days / 10</span><b>${b.downThrustDays10 || 0}</b></div>
        <div class="sa-kv"><span>Advancers</span><b class="up">${Number(b.adv || 0).toLocaleString()}</b><span>Decliners</span><b class="down">${Number(b.dec || 0).toLocaleString()}</b></div>
      </section>

      <section class="sa-card">
        <div class="sa-card-head"><h3>What works now</h3><span>3–5 day horizon</span></div>
        <ul class="sa-playbook">${playbook}</ul>
        <div class="sa-kv"><span>Risk</span><b>${htmlEsc(a.risk || "—")}</b></div>
      </section>

      <section class="sa-card sa-card-wide">
        <div class="sa-card-head"><h3>Sector leadership</h3><span>5-day return</span></div>
        <div class="sa-sectors">${saSectorRows(sectors.sectors || [])}</div>
        <div class="sa-kv"><span>Industries above 20D MA</span><b>${saNum(industry.above20Pct, 1)}%</b><span>above 50D</span><b>${saNum(industry.above50Pct, 1)}%</b></div>
      </section>

      <section class="sa-card">
        <div class="sa-card-head"><h3>Industry leaders</h3><span>5D</span></div>
        ${leaderRows || '<div class="sa-muted">No data.</div>'}
      </section>

      <section class="sa-card">
        <div class="sa-card-head"><h3>Industry laggards</h3><span>5D</span></div>
        ${laggardRows || '<div class="sa-muted">No data.</div>'}
      </section>
    </div>

    <details class="sa-notes">
      <summary>Method &amp; data notes</summary>
      <ul>${notes}</ul>
      <p>Assessment is a rules-based summary of local market breadth and index structure, not investment advice. Swing horizon: 3–5 sessions.</p>
    </details>
  `;
  mountSaSparks(content);
  syncSaHeader();
  renderCouncil();
}

async function loadSa(refresh = false, asOf = null) {
  if (SA.loading) return;
  const generation = ++SA.generation;
  SA.loading = true;
  SA.error = null;
  SA.requestedAsOf = asOf;
  if (COUNCIL.timer) {
    clearTimeout(COUNCIL.timer);
    COUNCIL.timer = null;
  }
  COUNCIL.running = false;
  renderSa(SA.data);
  try {
    const params = new URLSearchParams();
    if (asOf) params.set("as_of", asOf);
    if (refresh) params.set("refresh", "1");
    const suffix = params.toString() ? `?${params.toString()}` : "";
    const data = await api(`/api/sa${suffix}`);
    if (generation !== SA.generation) return;
    SA.data = data;
    setTabFreshness("sa", data.asOf || data.range?.maxDate, data.dataVersion);
    COUNCIL.latestRequested = false;
    COUNCIL.payload = null;
    COUNCIL.error = null;
    void loadCouncilLatest();
    void loadCouncilLimits();
    void loadSaHistory();
  } catch (err) {
    if (generation !== SA.generation) return;
    SA.error = err.message || String(err);
  } finally {
    if (generation === SA.generation) {
      SA.loading = false;
      renderSa(SA.data);
    }
  }
}

function invalidateSaCaches() {
  SA.generation += 1;
  SA.loading = false;
  SA.data = null;
  SA.error = null;
  setTabFreshness("sa", null, null);
}

async function refreshSaAll() {
  invalidateSaCaches();
  await loadSa(true, SA.requestedAsOf);
}

/* ---------------- SA AI council ---------------- */
const COUNCIL = {
  payload: null,
  running: false,
  error: null,
  timer: null,
  latestRequested: false,
  limits: null,
  history: null,
};
const COUNCIL_ROLE_NAMES = {
  trend: "Trend / Technical",
  breadth: "Breadth",
  sector: "Sector / Theme",
  risk: "Risk / Positioning",
  devil: "Devil's Advocate",
};

function councilRoleName(key) {
  return COUNCIL_ROLE_NAMES[key] || key;
}

function councilTone(stance) {
  const value = String(stance || "").toLowerCase();
  return value === "bullish" ? "up" : value === "bearish" ? "down" : "flat";
}

function councilStatus(payload) {
  if (!payload) return "No council run for this snapshot yet.";
  if (payload.error) return `Council failed: ${payload.error}`;
  if (payload.status === "done") return payload.cached ? "Council complete · cached" : "Council complete";
  if (payload.status === "failed") return `Council failed: ${payload.error || "unknown error"}`;
  if (payload.status === "queued") return "Council queued…";
  const progress = payload.progress || {};
  const stage = progress.stage || "running";
  const labels = {
    round1: "Round 1 · independent analysis",
    round2: "Round 2 · debate",
    chair: "Chair synthesis",
  };
  return labels[stage] || "Council debating…";
}

function renderCouncilProgress(payload) {
  const progress = payload?.progress || {};
  const roles = progress.roles || {};
  const keys = Object.keys(COUNCIL_ROLE_NAMES);
  return `<div class="sa-council-progress">
    <span class="spinner"></span>
    <span>${htmlEsc(councilStatus(payload))}</span>
    <span class="sa-council-role-chips">${keys.map((key) => {
      const state = roles[key];
      return `<span class="sa-council-role-chip ${state === "done" ? "done" : state === "error" ? "error" : ""}">${htmlEsc(councilRoleName(key))}</span>`;
    }).join("")}</span>
  </div>`;
}

function councilOutcomePct(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  return `${number >= 0 ? "+" : ""}${number.toFixed(2)}%`;
}

function renderCouncilOutcome(outcome, payload) {
  if (!outcome) return "";
  const spy = outcome.spy || {};
  const forward = spy.forward || {};
  const verdict = outcome.verdict || "pending";
  const sector = outcome.sector;
  const rows = Object.entries(forward).map(([key, value]) =>
    `<span><b>+${htmlEsc(key)}d</b> ${councilOutcomePct(value)}</span>`).join("");
  return `<div class="sa-council-outcome ${verdict}">
    <div class="sa-council-outcome-head">
      <h3>Realized outcome</h3>
      <span class="sa-outcome-badge ${verdict}">${htmlEsc(verdict)}</span>
      <span class="sa-confidence">SPY 5d ${councilOutcomePct(forward["5"])}</span>
      ${sector ? `<span class="sa-confidence">${htmlEsc(sector.name || sector.ticker)} ${councilOutcomePct(sector.returnPct)}</span>` : ""}
    </div>
    <div class="sa-council-forward">${rows || "<span>forward returns unavailable</span>"}</div>
    <div class="sa-council-forward">
      <span>max run-up ${councilOutcomePct(spy.maxRunUpPct)}</span>
      <span>max drawdown ${councilOutcomePct(spy.maxDrawdownPct)}</span>
      <span>score aligned: ${outcome.scoreAligned === true ? "yes" : outcome.scoreAligned === false ? "no" : "—"}</span>
    </div>
  </div>`;
}

function renderCouncilRetro(retro) {
  if (!retro) return "";
  if (retro.error) {
    return `<div class="sa-council-retro"><h3>Retro</h3><div class="sa-muted">Retro failed: ${htmlEsc(retro.error)}</div></div>`;
  }
  const list = (items, empty) => (items || []).length
    ? `<ul>${items.map((item) => `<li>${htmlEsc(item)}</li>`).join("")}</ul>`
    : `<div class="sa-muted">${empty}</div>`;
  return `<div class="sa-council-retro">
    <h3>Retro · what the process should learn</h3>
    ${retro.calibration ? `<p>${htmlEsc(retro.calibration)}</p>` : ""}
    <div class="sa-council-retro-grid">
      <div><b>What worked</b>${list(retro.whatWorked, "—")}</div>
      <div><b>What missed</b>${list(retro.whatMissed, "—")}</div>
      <div><b>Lessons</b>${list(retro.lessons, "—")}</div>
    </div>
  </div>`;
}

function renderCouncilFinal(payload) {
  const result = payload.result;
  if (!result) return '<div class="sa-muted">Council finished without a parsed result.</div>';
  const chair = result.chair || {};
  const councilors = result.councilors || [];
  const votes = result.votes || {};
  const rules = SA.data?.assessment;
  const model = result.models || payload.model || {};
  const roleCards = councilors.map((item) => {
    const analysis = item.round2 || item.round1;
    const stance = analysis?.stance || "neutral";
    return `<article class="sa-councilor">
      <div class="sa-councilor-head">
        <h4>${htmlEsc(item.name || councilRoleName(item.key))}</h4>
        ${analysis ? `<span class="sa-stance ${councilTone(stance)}">${htmlEsc(stance)}</span>` : '<span class="sa-stance down">failed</span>'}
      </div>
      ${analysis ? `
        <div class="sa-councilor-meta">Score ${analysis.score} · confidence ${analysis.confidence}</div>
        <p>${htmlEsc(analysis.keyPoint || "—")}</p>
        ${analysis.rebuttal ? `<div class="sa-councilor-rebuttal">${htmlEsc(analysis.rebuttal)}</div>` : ""}
        <details><summary>Risks &amp; playbook</summary>
          <div class="sa-councilor-lists">
            <div><b>Risks</b><ul>${(analysis.risks || []).map((x) => `<li>${htmlEsc(x)}</li>`).join("") || "<li>—</li>"}</ul></div>
            <div><b>Playbook</b><ul>${(analysis.playbook || []).map((x) => `<li>${htmlEsc(x)}</li>`).join("") || "<li>—</li>"}</ul></div>
          </div>
        </details>
      ` : `<div class="sa-councilor-error">${htmlEsc(item.error || "Councilor failed")}</div>`}
    </article>`;
  }).join("");
  const voteBar = `${votes.bullish || 0} bull · ${votes.neutral || 0} neutral · ${votes.bearish || 0} bear`;
  return `
    <div class="sa-council-summary">
      <div class="sa-council-verdict">
        <div class="sa-council-verdict-top">
          <span class="sa-stance ${councilTone(chair.stance)}">${htmlEsc(chair.stance || "neutral")}</span>
          <b>${Number(chair.score || 0)} / 100</b>
          <span class="sa-confidence">confidence ${Number(chair.confidence || 0)}</span>
          ${rules ? `<span class="sa-confidence">rules SA: ${rules.score} · ${htmlEsc(rules.label)}</span>` : ""}
        </div>
        <p>${htmlEsc(chair.threeFiveDay || "No summary returned.")}</p>
        <div class="sa-council-votes">${htmlEsc(voteBar)}</div>
      </div>
      <div class="sa-chair-card">
        <h3>Chair synthesis</h3>
        <p>${htmlEsc(chair.rationale || "")}</p>
        <div class="sa-chair-block"><b>Risk</b><span>${htmlEsc(chair.risk || "—")}</span></div>
        <div class="sa-chair-block"><b>Dissent</b><span>${htmlEsc(chair.dissent || "—")}</span></div>
        <div class="sa-chair-block"><b>Would change if</b><span>${(chair.conditions || []).map((x) => htmlEsc(x)).join(" · ") || "—"}</span></div>
      </div>
    </div>
    <div class="sa-councilors">${roleCards}</div>
    <div class="sa-council-meta">
      <span>${htmlEsc(model.analyst || "—")} councilors</span>
      <span>${htmlEsc(model.chair || "—")} chair</span>
      <span>${Number(result.tokensIn || 0).toLocaleString()}↑ / ${Number(result.tokensOut || 0).toLocaleString()}↓ tokens</span>
      <span>${Number(result.elapsedSeconds || 0).toFixed(1)}s</span>
      <span>as of ${htmlEsc(result.asOf || payload.asOf || "—")}</span>
      ${payload.createdBy ? `<span>run by ${htmlEsc(payload.createdBy)}</span>` : ""}
      <span><a href="/api/sa/export/council/${encodeURIComponent(payload.id)}?format=md">markdown</a></span>
      <span><a href="/api/sa/export/council/${encodeURIComponent(payload.id)}?format=json">json</a></span>
    </div>
    ${payload.outcome ? renderCouncilOutcome(payload.outcome, payload) : ""}
    ${payload.retro ? renderCouncilRetro(payload.retro) : ""}
    <details class="sa-council-transcript">
      <summary>Full council debate</summary>
      ${councilors.map((item) => `
        <h4>${htmlEsc(item.name || councilRoleName(item.key))}</h4>
        <pre>${htmlEsc(JSON.stringify({ round1: item.round1, round2: item.round2, error: item.error }, null, 2))}</pre>
      `).join("")}
      <h4>Chair</h4>
      <pre>${htmlEsc(JSON.stringify(chair, null, 2))}</pre>
    </details>
  `;
}

function councilLimitText(limits) {
  if (!limits) return "";
  const used = Number(limits.usedToday || 0);
  const daily = Number(limits.dailyLimit || 2);
  const session = Number(limits.usedForSession || 0);
  const sessionLimit = Number(limits.sessionLimit || 2);
  if (limits.reason === "close") return `${used}/${daily} today · 2nd unlocks after 16:00 ET`;
  if (limits.reason === "daily") return `${used}/${daily} today · resets at ET midnight`;
  if (limits.reason === "session") return `session cap ${session}/${sessionLimit} for ${limits.asOf || "this session"}`;
  return `${used}/${daily} council runs today`;
}

function renderCouncil() {
  const status = $("sa-council-status");
  const result = $("sa-council-result");
  const button = $("sa-council-run");
  const model = $("sa-council-model");
  const quota = $("sa-council-quota");
  if (!status || !result || !button) return;
  const payload = COUNCIL.payload;
  const limits = COUNCIL.limits || payload?.limits || null;
  const canStart = !limits || limits.canStart !== false;
  if (quota) {
    quota.textContent = councilLimitText(limits);
    quota.title = limits?.text || "";
    quota.classList.toggle("blocked", !!limits && !canStart);
  }
  if (button) {
    button.disabled = !SA.data || COUNCIL.running || (!canStart && payload?.status !== "queued" && payload?.status !== "running");
    button.title = !canStart ? (limits?.text || "Council limit reached") : "";
    button.textContent = COUNCIL.running ? "Council running…" : payload?.status === "done" ? "Re-run AI Council" : "Start AI Council";
  }
  if (model) {
    const m = payload?.model || payload?.result?.models;
    model.textContent = m ? `${m.analyst} · chair ${m.chair}` : "deepseek-v4-pro:0813 · chair kimi-k3";
  }
  if (COUNCIL.error) {
    status.textContent = `Council unavailable: ${COUNCIL.error}`;
    result.innerHTML = `<div class="sa-error">${htmlEsc(COUNCIL.error)}</div>`;
    return;
  }
  if (!payload) {
    status.textContent = "No council run for this snapshot yet.";
    result.innerHTML = "";
    return;
  }
  if (payload.status === "queued" || payload.status === "running") {
    status.textContent = "";
    result.innerHTML = renderCouncilProgress(payload);
    return;
  }
  if (payload.status === "failed") {
    status.textContent = "";
    result.innerHTML = `<div class="sa-error">${htmlEsc(payload.error || "Council failed")}</div>`;
    return;
  }
  status.textContent = councilStatus(payload);
  result.innerHTML = renderCouncilFinal(payload);
}

async function pollCouncil(id) {
  if (COUNCIL.timer) clearTimeout(COUNCIL.timer);
  COUNCIL.timer = setTimeout(async () => {
    try {
      const payload = await api(`/api/sa/council/${id}`);
      COUNCIL.payload = payload;
      if (payload.status === "queued" || payload.status === "running") {
        COUNCIL.running = true;
        renderCouncil();
        void pollCouncil(id);
      } else {
        COUNCIL.running = false;
        COUNCIL.error = null;
        void loadCouncilLimits();
        void loadSaHistory();
        renderCouncil();
      }
    } catch (err) {
      COUNCIL.running = false;
      COUNCIL.error = err.message || String(err);
      renderCouncil();
    }
  }, 2500);
}

async function startCouncil(force = false) {
  if (COUNCIL.running || !SA.data) return;
  COUNCIL.running = true;
  COUNCIL.error = null;
  renderCouncil();
  try {
    const payload = await api("/api/sa/council", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force, as_of: SA.data.asOf || undefined }),
    });
    COUNCIL.payload = payload;
    if (payload.limits) COUNCIL.limits = payload.limits;
    if (payload.status === "queued" || payload.status === "running") {
      void pollCouncil(payload.id);
    } else {
      COUNCIL.running = false;
    }
    void loadSaHistory();
    renderCouncil();
  } catch (err) {
    COUNCIL.running = false;
    if (err.status === 429 && err.payload) {
      COUNCIL.limits = err.payload;
    }
    COUNCIL.error = err.message || String(err);
    void loadCouncilLimits();
    renderCouncil();
  }
}

async function loadCouncilLatest() {
  if (COUNCIL.running || COUNCIL.latestRequested || !SA.data) return;
  COUNCIL.latestRequested = true;
  const params = new URLSearchParams();
  if (SA.data.asOf) params.set("as_of", SA.data.asOf);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  try {
    const payload = await api(`/api/sa/council/latest${suffix}`);
    COUNCIL.payload = payload;
    if (payload.limits) COUNCIL.limits = payload.limits;
    COUNCIL.running = payload.status === "queued" || payload.status === "running";
    if (COUNCIL.running) void pollCouncil(payload.id);
    renderCouncil();
  } catch (err) {
    const message = err.message || String(err);
    if (!message.includes("404") && !message.includes("no cached council")) {
      COUNCIL.error = message;
    }
    renderCouncil();
  }
}

async function loadCouncilLimits() {
  if (!SA.data) return;
  try {
    const params = new URLSearchParams();
    if (SA.data.asOf) params.set("as_of", SA.data.asOf);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    COUNCIL.limits = await api(`/api/sa/council/limits${suffix}`, null, true);
    renderCouncil();
  } catch (err) {
    /* limits are advisory in the UI; the server still enforces them */
  }
}

function saHistoryRow(label, meta, attrs, badge) {
  return `<div class="sa-history-row" role="button" tabindex="0" ${attrs}>
    <span class="sa-history-date">${htmlEsc(label)}</span>
    <span class="sa-history-meta">${htmlEsc(meta)}</span>
    ${badge || ""}
  </div>`;
}

function renderSaHistory() {
  const list = $("sa-history-list");
  if (!list) return;
  const data = COUNCIL.history;
  if (!data) return;
  const snapshots = (data.snapshots || []).slice(0, SA_SNAPSHOT_HISTORY);
  const councils = data.councils || [];
  const snapshotRows = snapshots.length
    ? snapshots.map((row) => saHistoryRow(
      row.asOf,
      `rules ${row.score ?? "—"} · ${row.label || row.regime || "—"}`,
      `data-snapshot-date="${htmlEsc(row.asOf)}"`,
      `<span class="sa-history-links"><a href="/api/sa/export/snapshot/${row.id}?format=md">md</a><a href="/api/sa/export/snapshot/${row.id}?format=json">json</a></span>`,
    )).join("")
    : '<div class="sa-muted">No saved snapshots yet.</div>';
  const councilRows = councils.length
    ? councils.map((row) => {
      const outcome = row.outcome;
      const badge = outcome
        ? `<span class="sa-outcome-badge ${outcome.verdict || ""}">${htmlEsc(outcome.verdict || "—")} ${councilOutcomePct(outcome.spy5d)}</span>`
        : `<span class="sa-outcome-badge ${row.status === "failed" ? "miss" : "pending"}">${htmlEsc(row.status)}</span>`;
      const meta = `${row.createdBy || "—"} · ${row.stance || "—"} ${row.score ?? ""}`
        + (row.lessons && row.lessons.length ? ` · ${row.lessons.length} lesson${row.lessons.length === 1 ? "" : "s"}` : "");
      return saHistoryRow(row.asOf || "unknown", meta,
        `data-council-id="${row.id}"`, badge);
    }).join("")
    : '<div class="sa-muted">No council runs yet.</div>';
  list.innerHTML = `<div class="sa-history-grid">
    <div>
      <h3>Rules snapshots <span class="sa-muted">${snapshots.length}</span></h3>
      <div class="sa-history-rows">${snapshotRows}</div>
    </div>
    <div>
      <h3>Council runs <span class="sa-muted">${councils.length}</span></h3>
      <div class="sa-history-rows">${councilRows}</div>
    </div>
  </div>`;
}

async function loadSaHistory() {
  const list = $("sa-history-list");
  try {
    const data = await api("/api/sa/runs?limit=40", null, true);
    COUNCIL.history = data;
    if (data.limits) COUNCIL.limits = data.limits;
    renderSaHistory();
    renderCouncil();
  } catch (err) {
    if (list) {
      list.innerHTML = `<div class="sa-error">History unavailable: ${htmlEsc(err.message || String(err))}</div>`;
    }
  }
}

async function openCouncil(id) {
  try {
    const payload = await api(`/api/sa/council/${id}`);
    const asOf = payload.asOf;
    if (asOf && SA.data?.asOf !== asOf) {
      const latest = SA.data?.range?.maxDate;
      await loadSa(false, asOf === latest ? null : asOf);
    }
    COUNCIL.payload = payload;
    COUNCIL.error = null;
    COUNCIL.running = payload.status === "queued" || payload.status === "running";
    if (COUNCIL.running) void pollCouncil(payload.id);
    renderCouncil();
    document.getElementById("sa-council-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    COUNCIL.error = err.message || String(err);
    renderCouncil();
  }
}

/* ---------------- admin panel ---------------- */
function fmtBytes(n) {
  if (typeof n !== "number") return "—";
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}
function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}
function fmtAge(seconds) {
  if (typeof seconds !== "number") return "";
  if (seconds < 90) return `${Math.round(seconds)}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m ago`;
  return `${Math.round(seconds / 3600)}h ago`;
}

async function loadAdmin() {
  if (ADMIN_LOADING) return;
  ADMIN_LOADING = true;
  ADMIN_ERROR = "";
  try {
    ADMIN = await api("/api/admin/users");
  } catch (e) {
    ADMIN = null;
    ADMIN_ERROR = e.message || String(e);
  } finally {
    ADMIN_LOADING = false;
    renderAdmin();
  }
}

async function adminMutate(target, payload) {
  const path = target
    ? `/api/admin/users/${encodeURIComponent(target)}` : "/api/admin/users";
  const data = await api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  ADMIN = data;
  return data;
}

function renderAdmin() {
  const c = $("admin-content");
  if (!c) return;
  for (const b of document.querySelectorAll(".atab"))
    b.classList.toggle("active", b.dataset.atab === ADMIN_TAB);
  const updated = $("admin-updated");
  if (updated) updated.textContent = ADMIN ? "updated " + new Date().toLocaleTimeString() : "";
  if (!ADMIN) {
    c.innerHTML = ADMIN_ERROR
      ? `<p class='empty'>${htmlEsc(ADMIN_ERROR)}</p>`
      : "<p class='empty'>Loading admin data…</p>";
    return;
  }
  if (ADMIN_TAB === "sharing") c.innerHTML = adminSharingHtml();
  else if (ADMIN_TAB === "watchlists") c.innerHTML = adminWatchlistsHtml();
  else if (ADMIN_TAB === "tabs") c.innerHTML = adminTabsHtml();
  else if (ADMIN_TAB === "events") {
    c.innerHTML = adminEventsHtml();
    if (ADMIN_EVENTS === null && !ADMIN_EVENT_LOADING) void loadAdminEvents();
  }
  else if (ADMIN_TAB === "system") c.innerHTML = adminSystemHtml();
  else c.innerHTML = adminUsersHtml();
}

function adminUsersHtml() {
  const rows = ADMIN.users.map((u) => `
    <tr class="admin-row${u.disabled ? " disabled" : ""}">
      <td><b>${htmlEsc(u.username)}</b>${u.online ? " <span class='dot on'></span>" : ""}</td>
      <td>${htmlEsc(u.role)}</td>
      <td>${htmlEsc(u.workspace)}</td>
      <td>${u.role === "admin" ? "unlimited"
        : `${u.quota_runs ?? 5} / ${u.quota_window_hours ?? 5}h`}</td>
      <td>${u.runs_used}${u.failed_used ? ` <span class="src">(${u.failed_used} failed)</span>` : ""}</td>
      <td>${u.disabled ? "<span class='chip plain'>disabled</span>"
        : "<span class='chip plain'>active</span>"}</td>
      <td class="admin-actions">
        <button class="navbtn" data-admin-edit="${htmlEsc(u.username)}">Edit</button>
        <button class="navbtn" data-admin-toggle="${htmlEsc(u.username)}"
                data-disabled="${u.disabled ? 1 : 0}">${u.disabled ? "Enable" : "Disable"}</button>
      </td>
    </tr>`).join("");
  return `
    <section class="admin-card">
      <h3>Add account</h3>
      <p class="src">New accounts get every view and shared analyses; adjust access in Sharing.</p>
      <form id="admin-add-form" class="admin-form">
        <label>Username <input name="username" required maxlength="32" autocomplete="off" placeholder="e.g. omer"/></label>
        <label>Password <input name="password" type="password" required autocomplete="new-password"/></label>
        <label>Role <select name="role">
          <option value="user">user</option><option value="admin">admin</option>
        </select></label>
        <label>Runs / window <input name="quota_runs" type="number" min="0" step="1" value="5"/></label>
        <label>Window hours <input name="quota_window_hours" type="number" min="1" step="1" value="5"/></label>
        <button type="submit">Create account</button>
        <span class="admin-error" id="admin-add-error"></span>
      </form>
    </section>
    <section class="admin-card">
      <h3>Accounts <span class="src">${ADMIN.users.length}</span></h3>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>User</th><th>Role</th><th>Group</th><th>Quota</th>
            <th>Used</th><th>Status</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

function adminSharingHtml() {
  const users = ADMIN.users;
  const groupOptions = ADMIN.groups.map((g) =>
    `<option value="${htmlEsc(g.name)}"></option>`).join("");
  const cards = users.map((u) => {
    const isAdmin = u.role === "admin";
    const sectionBoxes = ADMIN.sections.map((key) => `
      <label class="admin-check"><input type="checkbox" data-section="${key}"
        ${u.sections.includes(key) ? "checked" : ""} ${isAdmin ? "disabled" : ""}/>
        ${SECTION_LABELS[key] || key}</label>`).join("");
    const mode = Array.isArray(u.share_analyses) ? "selected" : u.share_analyses;
    const selected = new Set(Array.isArray(u.share_analyses) ? u.share_analyses : []);
    const memberBoxes = users.filter((o) => o.username !== u.username).map((o) => `
      <label class="admin-check"><input type="checkbox" data-share-user="${htmlEsc(o.username)}"
        ${selected.has(o.username) ? "checked" : ""}/> ${htmlEsc(o.username)}</label>`).join("");
    return `
      <section class="admin-card admin-share" data-user="${htmlEsc(u.username)}">
        <header class="admin-share-head">
          <b>${htmlEsc(u.username)}</b>
          <span class="chip plain">${htmlEsc(u.role)}</span>
          ${u.disabled ? "<span class='chip plain'>disabled</span>" : ""}
          ${isAdmin ? "<span class='src'>admins always have full access</span>" : ""}
        </header>
        <div class="admin-sections">${sectionBoxes}</div>
        <div class="admin-share-row">
          <label>Analyses
            <select data-share-mode ${isAdmin ? "disabled" : ""}>
              <option value="all" ${mode === "all" ? "selected" : ""}>All users</option>
              <option value="own" ${mode === "own" ? "selected" : ""}>Own only</option>
              <option value="selected" ${mode === "selected" ? "selected" : ""}>Selected users</option>
            </select>
          </label>
          <div class="admin-share-users" data-share-users
               ${mode === "selected" && !isAdmin ? "" : "hidden"}>${memberBoxes}</div>
          <label>Shared data group
            <input data-workspace list="admin-groups" value="${htmlEsc(u.workspace)}"/>
          </label>
        </div>
        <div class="admin-share-actions">
          <button class="navbtn accent" type="button"
                  data-share-save="${htmlEsc(u.username)}">Save sharing</button>
          <span class="admin-error" data-share-status></span>
        </div>
        <p class="src">Group members share watchlists, notes and the earnings archive.
          Changing the group changes which lists this account sees; existing data
          stays with the old group.</p>
      </section>`;
  }).join("");
  return `<datalist id="admin-groups">${groupOptions}</datalist>
    <p class="src">Control which views each account may open, whose analyses it can
      read, and which shared-data group it belongs to.</p>${cards}`;
}

function adminWatchlistsHtml() {
  const lists = ADMIN.watchlists || [];
  if (!lists.length) {
    return `<section class="admin-card">
      <h3>Watchlist sharing</h3>
      <p class="src">No watchlists stored yet. Open the Watchlists view once as a user
        to create that workspace's default lists, then return here.</p>
    </section>`;
  }
  const rows = lists.map((list) => {
    const candidates = ADMIN.users.filter((u) => !u.disabled && u.workspace !== list.owner);
    const checks = candidates.length
      ? candidates.map((u) => `
          <label class="admin-check"><input type="checkbox" data-wl-viewer="${htmlEsc(u.username)}"
            ${list.shared_with.includes(u.username) ? "checked" : ""}/> ${htmlEsc(u.username)}</label>`).join("")
      : "<span class='src'>no other accounts</span>";
    return `<tr data-wl-owner="${htmlEsc(list.owner)}" data-wl-slot="${list.slot}">
      <td>${htmlEsc(list.owner)}</td>
      <td><span class="admin-wl-dot" style="background:${htmlEsc(list.color)}"></span>${htmlEsc(list.name)}</td>
      <td>${list.symbols}</td>
      <td><div class="admin-share-users">${checks}</div></td>
      <td class="admin-actions">
        <button class="navbtn" data-wl-save="1">Save</button>
        <span class="admin-error" data-wl-status></span>
      </td></tr>`;
  }).join("");
  return `<section class="admin-card">
    <h3>Watchlist sharing</h3>
    <p class="src">Grant read-only access to individual watchlists. Recipients see the
      symbols, charts and notes but cannot rename, clear or edit the list. Accounts in
      the owner's shared-data group already see it.</p>
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Owner</th><th>Watchlist</th><th>Symbols</th>
          <th>Shared with</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </section>`;
}

async function adminMutateWatchlists(payload) {
  const data = await api("/api/admin/watchlists", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  ADMIN = data;
  return data;
}

function adminTabsHtml() {
  const tabs = ADMIN.stocks_tabs || [];
  if (!tabs.length) {
    return `<section class="admin-card">
      <h3>Stocks tabs</h3>
      <p class="src">No stocks tabs registered.</p>
    </section>`;
  }
  const groups = new Map();
  for (const tab of tabs) {
    const key = tab.group || "signals";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tab);
  }
  const rows = [...groups.entries()].map(([key, items]) => {
    const body = items.map((tab) => {
      const adminMode = tab.mode !== "public";
      const locked = Boolean(tab.locked);
      return `<tr data-tab-row="${htmlEsc(tab.id)}">
        <td><b>${htmlEsc(tab.label)}</b>
          <div class="src">${htmlEsc(tab.description || "")}</div></td>
        <td>
          <label class="admin-check"><input type="radio"
            name="tab-mode-${htmlEsc(tab.id)}" data-tab-mode value="admin"
            ${adminMode ? "checked" : ""} ${locked ? "disabled" : ""}/> Admin only</label>
          <label class="admin-check"><input type="radio"
            name="tab-mode-${htmlEsc(tab.id)}" data-tab-mode value="public"
            ${adminMode ? "" : "checked"} ${locked ? "disabled" : ""}/> Public</label>
        </td>
        <td class="admin-actions">
          ${locked
            ? "<span class='chip plain'>always public</span>"
            : `<button class="navbtn" data-tab-save="${htmlEsc(tab.id)}">Save</button>`}
          <span class="admin-error" data-tab-status></span>
        </td></tr>`;
    }).join("");
    return `<tr class="admin-group-row"><td colspan="3"><b>${
      htmlEsc(items[0].groupLabel || key)}</b></td></tr>${body}`;
  }).join("");
  return `<section class="admin-card">
    <h3>Stocks tabs</h3>
    <p class="src">Admins always see every Stocks tab. Choose which tabs public
      users may open; Dashboard stays public because it is the fallback. Hidden
      tabs also reject their data endpoints for public users.</p>
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Tab</th><th>Visible to</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </section>`;
}

async function loadAdminEvents() {
  ADMIN_EVENT_LOADING = true;
  ADMIN_EVENT_ERROR = "";
  renderAdmin();
  try {
    const qs = new URLSearchParams();
    if (ADMIN_EVENT_FILTERS.actor) qs.set("actor", ADMIN_EVENT_FILTERS.actor);
    if (ADMIN_EVENT_FILTERS.action) qs.set("action", ADMIN_EVENT_FILTERS.action);
    if (ADMIN_EVENT_FILTERS.q) qs.set("q", ADMIN_EVENT_FILTERS.q);
    const data = await api(`/api/admin/events?${qs.toString()}`);
    ADMIN_EVENTS = { events: data.events || [], retentionDays: data.retentionDays };
  } catch (e) {
    ADMIN_EVENT_ERROR = e.message || String(e);
    ADMIN_EVENTS = { events: [], retentionDays: 60 };
  } finally {
    ADMIN_EVENT_LOADING = false;
    renderAdmin();
  }
}

function adminEventsHtml() {
  const data = ADMIN_EVENTS;
  const loading = ADMIN_EVENT_LOADING;
  const rows = (data?.events || []).map((event) => {
    const detail = JSON.stringify(event.detail || {}, null, 2);
    const created = event.createdAt
      ? new Date(event.createdAt * 1000).toLocaleString() : "—";
    return `
      <tr>
        <td class="mono">${htmlEsc(created)}</td>
        <td><b>${htmlEsc(event.actor || "—")}</b>
          ${event.workspace && event.workspace !== event.actor
            ? `<div class="src">${htmlEsc(event.workspace)}</div>` : ""}</td>
        <td class="mono">${htmlEsc(event.action)}</td>
        <td>${htmlEsc(event.target || "—")}</td>
        <td><span class="chip ${event.outcome === "ok" ? "" : "plain"}">${htmlEsc(event.outcome || "ok")}</span></td>
        <td><details><summary>details</summary><pre class="events-detail">${htmlEsc(detail)}</pre></details></td>
      </tr>`;
  }).join("");
  const filters = ADMIN_EVENT_FILTERS;
  return `
    <section class="admin-card">
      <h3>Event log</h3>
      <p class="src">Retention: ${htmlEsc(data?.retentionDays ?? 60)} days.
        EP fundamental scans and screener scans are not logged.</p>
      <form id="events-filter-form" class="events-filter">
        <input name="actor" placeholder="actor" value="${htmlEsc(filters.actor)}" />
        <input name="action" placeholder="action (e.g. watchlist.bulk)" value="${htmlEsc(filters.action)}" />
        <input name="q" placeholder="search target/details" value="${htmlEsc(filters.q)}" />
        <button class="navbtn" type="submit">Filter</button>
        <button class="navbtn" type="button" data-events-clear>Clear</button>
      </form>
      ${ADMIN_EVENT_ERROR ? `<p class="empty">${htmlEsc(ADMIN_EVENT_ERROR)}</p>` : ""}
      ${loading && !data ? "<p class='empty'>Loading events…</p>" : ""}
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Outcome</th><th>Details</th></tr></thead>
          <tbody>${rows || "<tr><td colspan='6' class='empty'>No events recorded.</td></tr>"}</tbody>
        </table>
      </div>
    </section>`;
}

function adminSystemHtml() {
  const s = ADMIN.system;
  const market = s.market_data;
  const stats = [
    ["Mode", s.mode],
    ["Viewer", `${s.host}:${s.port}`],
    ["Uptime", fmtDuration(s.uptime_seconds)],
    ["Accounts", `${s.enabled} enabled / ${s.accounts} total`],
    ["Admins", s.admins],
    ["Online now", s.online],
    ["Active jobs", s.active_jobs],
    ["Database", fmtBytes(s.db_bytes)],
    ["Data root", s.data_root],
    ["Run analysis", s.allow_run ? "enabled" : "disabled"],
    ["Presence window", `${Math.round(s.online_window)}s`],
    ["Python", s.python],
  ].map(([label, value]) => `
    <div class="admin-stat"><span>${htmlEsc(label)}</span>
      <b>${htmlEsc(value)}</b></div>`).join("");
  const tunnel = s.public_url
    ? `<a href="${htmlEsc(s.public_url)}" target="_blank" rel="noopener">${htmlEsc(s.public_url)}</a>
       <span class="src">${htmlEsc(fmtAge(s.public_url_age))}</span>`
    : `<span class="src">no tunnel URL recorded</span>`;
  return `
    <section class="admin-card">
      <h3>Market data</h3>
      <p class="src">Global source for price history, charts, screeners and industry refreshes. Massive is the default.</p>
      <form id="admin-market-data-form" class="admin-form">
        <label>Data source <select name="source">${(market?.sources || []).map((source) =>
          `<option value="${htmlEsc(source.id)}"${source.id === market.source ? " selected" : ""}>${htmlEsc(source.label)}</option>`).join("")}</select></label>
        <button type="submit">Save data source</button>
        <span id="admin-market-data-status" role="status"></span>
      </form>
      ${market?.error ? `<p class="admin-error">${htmlEsc(market.error)}</p>` : '<p class="src">Provider configured. API keys stay on the server.</p>'}
      <p class="src">Each source has separate caches. After switching, run the dashboard Refresh to build that source’s industry data. News and fundamentals sources are unchanged.</p>
    </section>
    <section class="admin-card">
      <h3>Runtime</h3>
      <div class="admin-stats">${stats}</div>
    </section>
    <section class="admin-card">
      <h3>Public access</h3>
      <p class="admin-tunnel">${tunnel}</p>
      <p class="src">Reported by scripts/serve_tunnel.sh via .caches/logs/tunnel.url;
        quick-tunnel URLs change on every restart.</p>
    </section>`;
}

function openAdminEdit(username) {
  const user = (ADMIN.users || []).find((u) => u.username === username);
  if (!user) return;
  ADMIN_EDITING = username;
  $("admin-modal-title").textContent = `Edit ${username}`;
  $("admin-edit-role").value = user.role;
  $("admin-edit-quota").value = user.quota_runs ?? "";
  $("admin-edit-window").value = user.quota_window_hours ?? "";
  $("admin-edit-password").value = "";
  $("admin-edit-error").textContent = "";
  $("admin-modal").hidden = false;
  $("admin-edit-role").focus();
}
function closeAdminModal() {
  $("admin-modal").hidden = true;
  ADMIN_EDITING = null;
}

async function submitAdminEdit(event) {
  event.preventDefault();
  if (!ADMIN_EDITING) return;
  const payload = { action: "update", role: $("admin-edit-role").value };
  const quota = $("admin-edit-quota").value;
  const windowH = $("admin-edit-window").value;
  payload.quota_runs = quota === "" ? null : Number(quota);
  payload.quota_window_hours = windowH === "" ? null : Number(windowH);
  const password = $("admin-edit-password").value;
  if (password) payload.password = password;
  try {
    await adminMutate(ADMIN_EDITING, payload);
    closeAdminModal();
    renderAdmin();
  } catch (e) {
    $("admin-edit-error").textContent = e.message || String(e);
  }
}

async function onAdminSubmit(event) {
  const form = event.target;
  if (form.id === "admin-market-data-form") {
    event.preventDefault();
    const button = form.querySelector("button");
    const status = $("admin-market-data-status");
    button.disabled = true;
    try {
      ADMIN = await api("/api/admin/market-data", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: form.elements.source.value }),
      });
      clearMarketCaches();
      invalidateSaCaches();
      // Discard old-provider data already mounted inside the embedded apps.
      for (const id of ["industries-frame", "themes-frame", "watchlists-frame"]) {
        const frame = $(id);
        if (frame?.dataset.loaded === "1") frame.src = frame.src;
      }
      renderAdmin();
      $("admin-market-data-status").textContent = "Saved. Refresh dashboard data if needed.";
    } catch (e) {
      status.textContent = e.message || String(e);
      button.disabled = false;
    }
    return;
  }
  if (form.id === "events-filter-form") {
    event.preventDefault();
    ADMIN_EVENT_FILTERS = {
      actor: String(form.elements.actor?.value || "").trim(),
      action: String(form.elements.action?.value || "").trim(),
      q: String(form.elements.q?.value || "").trim(),
    };
    ADMIN_EVENTS = null;
    void loadAdminEvents();
    return;
  }
  if (form.id !== "admin-add-form") return;
  event.preventDefault();
  const data = new FormData(form);
  const error = $("admin-add-error");
  error.textContent = "";
  try {
    await adminMutate(null, {
      action: "create",
      username: String(data.get("username") || "").trim(),
      password: String(data.get("password") || ""),
      role: String(data.get("role") || "user"),
      quota_runs: data.get("quota_runs"),
      quota_window_hours: data.get("quota_window_hours"),
    });
    renderAdmin();
  } catch (e) {
    error.textContent = e.message || String(e);
  }
}

async function saveSharing(username) {
  const card = [...document.querySelectorAll(".admin-share")]
    .find((el) => el.dataset.user === username);
  if (!card) return;
  const status = card.querySelector("[data-share-status]");
  status.textContent = "";
  const sections = [...card.querySelectorAll("[data-section]")]
    .filter((input) => input.checked).map((input) => input.dataset.section);
  if (!sections.length) { status.textContent = "select at least one view"; return; }
  const mode = card.querySelector("[data-share-mode]").value;
  let share = mode;
  if (mode === "selected") {
    share = [...card.querySelectorAll("[data-share-user]")]
      .filter((input) => input.checked).map((input) => input.dataset.shareUser);
    if (!share.length) { status.textContent = "select at least one user"; return; }
  }
  const workspace = card.querySelector("[data-workspace]").value.trim();
  try {
    await adminMutate(username, {
      action: "update", sections, share_analyses: share, workspace,
    });
    renderAdmin();
  } catch (e) {
    status.textContent = e.message || String(e);
  }
}

async function onAdminClick(event) {
  const clearEvents = event.target.closest("[data-events-clear]");
  if (clearEvents) {
    ADMIN_EVENT_FILTERS = { actor: "", action: "", q: "" };
    ADMIN_EVENTS = null;
    void loadAdminEvents();
    return;
  }
  const edit = event.target.closest("[data-admin-edit]");
  if (edit) { openAdminEdit(edit.dataset.adminEdit); return; }
  const toggle = event.target.closest("[data-admin-toggle]");
  if (toggle) {
    const name = toggle.dataset.adminToggle;
    const disabled = toggle.dataset.disabled === "1";
    if (!window.confirm(`${disabled ? "Enable" : "Disable"} ${name}?`)) return;
    try {
      await adminMutate(name, { action: disabled ? "enable" : "disable" });
      renderAdmin();
    } catch (e) { window.alert(e.message || String(e)); }
    return;
  }
  const save = event.target.closest("[data-share-save]");
  if (save) { await saveSharing(save.dataset.shareSave); return; }
  const share = event.target.closest("[data-wl-save]");
  if (share) {
    const row = share.closest("tr");
    const status = row.querySelector("[data-wl-status]");
    status.textContent = "";
    const viewers = [...row.querySelectorAll("[data-wl-viewer]")]
      .filter((input) => input.checked).map((input) => input.dataset.wlViewer);
    try {
      await adminMutateWatchlists({
        action: "set",
        owner: row.dataset.wlOwner,
        slot: Number(row.dataset.wlSlot),
        viewers,
      });
      renderAdmin();
    } catch (e) { status.textContent = e.message || String(e); }
    return;
  }
  const tabSave = event.target.closest("[data-tab-save]");
  if (tabSave) {
    const row = tabSave.closest("tr");
    const status = row.querySelector("[data-tab-status]");
    const mode = [...row.querySelectorAll("[data-tab-mode]")]
      .find((input) => input.checked);
    status.textContent = "";
    try {
      ADMIN = await api("/api/admin/tabs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set",
          tab: tabSave.dataset.tabSave,
          mode: mode ? mode.value : "",
        }),
      });
      renderAdmin();
    } catch (e) { status.textContent = e.message || String(e); }
  }
}

function onAdminChange(event) {
  const select = event.target.closest("[data-share-mode]");
  if (!select) return;
  const card = select.closest(".admin-share");
  const box = card && card.querySelector("[data-share-users]");
  if (box) box.hidden = select.value !== "selected";
}

/* ---------------- global shortcuts ---------------- */

function scrollActivePageTop() {
  const chartModal = $("chart-modal");
  if (chartModal && !chartModal.hidden) {
    $("chart-modal-body")?.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  const stockModal = $("stock-detail-modal");
  if (stockModal && !stockModal.hidden) {
    $("stock-detail-body")?.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  const view = [...document.querySelectorAll("main.view")]
    .find((item) => !item.hidden);
  if (!view) return;
  const targets = [
    view, $("screener-main"), $("screen-results"), $("pipeline-content"),
    $("admin-content"), $("sa-content"), $("run-main"), $("run-content"),
    $("news-feed"),
  ];
  for (const target of targets) {
    if (!target) continue;
    target.scrollTo({ top: 0, behavior: "smooth" });
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  const frame = view.querySelector("iframe");
  if (frame && frame.contentWindow) {
    frame.contentWindow.postMessage({ type: "scroll-top" }, window.location.origin);
  }
}

/* ---------------- screener ---------------- */
const INTRADAY_TIMEFRAMES = ["5m", "15m", "30m", "1h", "2h", "195m"];
const INTRADAY_BARS_PER_SESSION = {
  "5m": 78, "15m": 26, "30m": 13, "1h": 7, "2h": 4, "195m": 2,
};
const INTRADAY_RANGE_SESSIONS = {
  // Intraday charts stay inside the warmed window; wider ranges fetch more
  // bars for the visible charts on demand. 130 sessions is the server cap.
  "1D": 1, "5D": 5, "1M": 20, "3M": 60, "6M": 60, "1Y": 60, "5Y": 60,
  "ALL": 60,
};

// All matches load from the server; the results table is paginated so search,
// sorting and selection stay responsive on a full universe.
function isIntradayTimeframe(value) {
  return INTRADAY_TIMEFRAMES.includes(String(value || "").trim().toLowerCase());
}

function normalizeTimeframe(value) {
  const text = String(value || "").trim().toLowerCase();
  if (text === "weekly") return "weekly";
  return isIntradayTimeframe(text) ? text : "daily";
}

function normalizeInterval(value) {
  return normalizeTimeframe(value);
}

/** Chart pane interval: explicit dual-layout pane or the view's fallback. */
function chartPaneInterval(container, fallback) {
  const value = container?.dataset?.screenChartInterval || "";
  return value ? normalizeInterval(value) : fallback;
}

/** Chart axis label for an intraday epoch timestamp (US/Eastern). */
function intradayTimeLabel(time) {
  const date = typeof time === "number" ? new Date(time * 1000) : new Date(time);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    timeZone: "America/New_York",
    month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function intradayAvailable() {
  const live = DATA_FRESHNESS.marketData;
  if (live && typeof live.intraday === "boolean") return live.intraday;
  return SCREEN.meta?.intraday?.available !== false;
}

function intradayReason() {
  const live = DATA_FRESHNESS.marketData;
  if (live && live.intraday === false) {
    return `Intraday timeframes require the Massive market-data source (current: ${
      live.source})`;
  }
  return SCREEN.meta?.intraday?.reason
    || "Intraday timeframes require the Massive market-data source.";
}

/** Sessions to request for the current chart range (intraday only). */
function intradaySessions(range) {
  const sessions = INTRADAY_RANGE_SESSIONS[String(range || "").toUpperCase()] || 5;
  return Math.max(1, Math.min(60, sessions));
}

/** Sessions to request for a chart, reusing the window warmed by the screen. */
function intradayChartSessions(interval, range) {
  const cached = SCREEN.intradayWindow;
  const wanted = intradaySessions(range);
  if (cached && cached.interval === interval && cached.sessions > 0) {
    return Math.max(wanted, cached.sessions);
  }
  return wanted;
}

function timeframeLabel(value) {
  return value === "daily" ? "Daily" : value === "weekly" ? "Weekly" : value;
}

/** Short ET clock for an intraday timestamp (e.g. 15:10). */
function intradayClock(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit",
  });
}

const SCREENER_FILTERS_KEY = "rea-screener-filters";

function filtersShouldStartOpen() {
  try {
    const saved = localStorage.getItem(SCREENER_FILTERS_KEY);
    if (saved === "open") return true;
    if (saved === "closed") return false;
  } catch { /* storage is best effort */ }
  return !window.matchMedia("(max-width: 1100px)").matches;
}

/** Reflect the filter-panel state without re-rendering the screener. */
function syncFiltersUi() {
  const body = $("screener-body");
  body?.classList.toggle("filters-hidden", !SCREEN.filtersOpen);
  const toggle = $("screen-filters-toggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(SCREEN.filtersOpen));
    toggle.textContent = SCREEN.filtersOpen ? "Filters" : "Show filters";
  }
  const rail = $("screen-filters-rail");
  if (rail) rail.setAttribute("aria-expanded", String(SCREEN.filtersOpen));
  const collapse = $("screen-filters-collapse");
  if (collapse) collapse.setAttribute("aria-expanded", String(SCREEN.filtersOpen));
  const backdrop = $("screen-filters-backdrop");
  const narrow = window.matchMedia("(max-width: 1100px)").matches;
  if (backdrop) backdrop.hidden = !(SCREEN.filtersOpen && narrow);
}

function setFiltersOpen(open) {
  SCREEN.filtersOpen = Boolean(open);
  syncFiltersUi();
  try {
    localStorage.setItem(SCREENER_FILTERS_KEY,
      SCREEN.filtersOpen ? "open" : "closed");
  } catch { /* storage is best effort */ }
}

/** Signed percentage; direction must not rely on colour alone. */
function screenPct(value) {
  if (typeof value !== "number") return "—";
  const sign = value >= 0 ? "+" : "−";
  return `<span class="${value >= 0 ? "up" : "down"}">${sign}${
    Math.abs(value).toFixed(2)}%</span>`;
}

function timeframeOptions(current) {
  const wanted = normalizeTimeframe(current);
  const available = intradayAvailable();
  const rows = [
    { id: "daily", label: "Daily" },
    { id: "weekly", label: "Weekly" },
    ...INTRADAY_TIMEFRAMES.map((id) => ({ id, label: id })),
  ];
  return rows.map((row) => {
    const disabled = isIntradayTimeframe(row.id) && !available;
    return `<option value="${row.id}"${row.id === wanted ? " selected" : ""}${
      disabled ? " disabled" : ""}>${row.label}${
      disabled ? " (Massive only)" : ""}</option>`;
  }).join("");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/** Stored and computed watchlists the universe selector can offer. */
function screenWatchlistLists() {
  const lists = typeof SCREEN_LISTS === "undefined" ? [] : SCREEN_LISTS;
  return (lists || []).filter((item) => item && item.key);
}

function screenUniverseWatchlistName(key) {
  const item = screenWatchlistLists().find((entry) => entry.key === key);
  return item?.name || key;
}

function screenWatchlistOptions(selected) {
  const chosen = new Set(selected || []);
  const lists = screenWatchlistLists().slice().sort((a, b) => {
    const rank = (item) => item.shared ? 2 : (Number(item.slot) < 0 ? 1 : 0);
    return rank(a) - rank(b) || Number(a.slot) - Number(b.slot);
  });
  if (!lists.length) {
    return '<option value="" disabled>No watchlists available</option>';
  }
  return lists.map((item) => {
    const count = (item.symbols || []).length;
    const kind = Number(item.slot) < 0 ? " · auto"
      : item.shared ? ` · ${item.owner || "shared"}` : "";
    return `<option value="${htmlEsc(item.key)}"${chosen.has(item.key)
      ? " selected" : ""}>${htmlEsc(item.name || item.key)} · ${count}${htmlEsc(kind)}</option>`;
  }).join("");
}

function screenFiltersFromForm() {
  const form = $("screen-form");
  if (!form) return { ...SCREEN.filters };
  const number = (name) => {
    const raw = String(form.elements[name]?.value ?? "").trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const selected = (name) => [...form.querySelectorAll(`[name="${name}"] option:checked`)]
    .map((option) => option.value);
  SCREEN.alertRows = [...document.querySelectorAll("#screen-alert-rows [data-alert-row]")]
    .map((row) => ({
      indicator: row.querySelector("[data-alert-indicator]")?.value || "",
      alert: row.querySelector("[data-alert-key]")?.value || "",
    }))
    .filter((row) => row.alert);
  return {
    sectors: selected("sectors"),
    sections: selected("sections"),
    themes: selected("themes"),
    watchlists: selected("watchlists"),
    minPrice: number("minPrice"), maxPrice: number("maxPrice"),
    minMarketCap: number("minMarketCap"), maxMarketCap: number("maxMarketCap"),
    minChg1d: number("minChg1d"), maxChg1d: number("maxChg1d"),
    minChg1w: number("minChg1w"), maxChg1w: number("maxChg1w"),
    minChg1m: number("minChg1m"), maxChg1m: number("maxChg1m"),
    minChg3m: number("minChg3m"), maxChg3m: number("maxChg3m"),
    minChg6m: number("minChg6m"), maxChg6m: number("maxChg6m"),
    minChg1y: number("minChg1y"), maxChg1y: number("maxChg1y"),
    minRsRating: number("minRsRating"), maxRsRating: number("maxRsRating"),
    minRsiRoc: number("minRsiRoc"), maxRsiRoc: number("maxRsiRoc"),
    alerts: SCREEN.alertRows.map((row) => row.alert),
    alertMode: String(form.elements.alertMode?.value || "all"),
    lookback: Number(form.elements.lookback?.value || 1),
    timeframe: normalizeTimeframe(
      $("screen-timeframe")?.value ?? SCREEN.filters.timeframe),
    ep9Window: String(form.elements.ep9Window?.value || ""),
    ep9Mode: String(form.elements.ep9Mode?.value || "all"),
    ep9Volume: number("ep9Volume") ?? 9000000,
    ep9Move: number("ep9Move") ?? 4,
    ep9MinPrice: number("ep9MinPrice") ?? 3,
    ep9MinCount: number("ep9MinCount"),
    ep9Partial: Boolean(form.elements.ep9Partial?.checked),
    formula: SCREEN.filters.formula || "",
    formula_kind: SCREEN.filters.formula_kind === "number" ? "number" : "bool",
    formulaMin: Number(form.elements.formulaMin?.value
      ?? SCREEN.filters.formulaMin ?? 0.5),
  };
}

function freshScreenFilters() {
  const out = {};
  for (const [key, value] of Object.entries(SCREEN_DEFAULTS)) {
    out[key] = Array.isArray(value) ? [...value] : value;
  }
  return out;
}

/** Clear filters and detach the selected screen configuration. */
function clearScreenFilters({ run = true } = {}) {
  SCREEN.filters = freshScreenFilters();
  SCREEN.interval = "daily";
  SCREEN.alertRows = [];
  SCREEN.query = "";
  const search = $("screen-search");
  if (search) search.value = "";
  SCREEN.selection = [];
  SCREEN.pickAnchor = null;
  SCREEN.result = null;
  SCREEN.status = "";
  SCREEN.signalOpen = null;
  SCREEN.activeId = null;
  SCREEN.owner = ME?.username || null;
  SCREEN.name = "";
  SCREEN.readOnly = false;
  markScreenDirty();
  renderScreen();
  if (run) void runScreen();
}

function screenNameFromForm() {
  return String($("screen-name")?.value ?? "").trim();
}

function screenExportName() {
  const active = [...(SCREENS.own || []), ...(SCREENS.shared || [])]
    .find((screen) => Number(screen.id) === Number(SCREEN.activeId));
  const typed = screenNameFromForm();
  return sanitizeScreenFilename(
    active?.name || typed || SCREEN.name || "screener");
}

function screenWatchlistName() {
  const raw = screenNameFromForm() || SCREEN.name || "Screen";
  const clean = String(raw || "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Screen";
  const date = SCREEN.result?.asOf || SCREEN.meta?.asOf
    || new Date().toISOString().slice(0, 10);
  const suffix = ` ${date}`;
  const room = Math.max(1, 24 - suffix.length);
  return `${clean.slice(0, room).trim()}${suffix}`.slice(0, 24);
}

/** Slot of the writable watchlist with this exact name, or null. */
function findScreenWatchlistSlot(name) {
  const needle = String(name || "").trim().toLowerCase();
  if (!needle) return null;
  const list = (SCREEN_LISTS || []).find((item) => item
    && !item.readOnly && !item.system
    && String(item.name || "").trim().toLowerCase() === needle);
  return list ? Number(list.slot) : null;
}

/** Create a watchlist, or reuse the one that already has this name. */
async function createScreenWatchlist(name) {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("watchlist name is required");
  try {
    const data = await api("/api/watchlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", name: clean }),
    });
    if (data.watchlists) SCREEN_LISTS = data.watchlists;
    const slot = findScreenWatchlistSlot(clean);
    if (slot == null) throw new Error("watchlist was not created");
    return slot;
  } catch (e) {
    if (!/already exists/i.test(e?.message || "")) throw e;
    const slot = findScreenWatchlistSlot(clean);
    if (slot == null) throw e;
    return slot;
  }
}

function sanitizeScreenFilename(value) {
  const clean = String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[ ._]+|[ ._]+$/g, "");
  return clean || "screener";
}

function normalizeScreenFilters(filters) {
  const out = { ...SCREEN_DEFAULTS };
  for (const key of Object.keys(SCREEN_DEFAULTS)) {
    if (Array.isArray(SCREEN_DEFAULTS[key])) {
      out[key] = Array.isArray(filters?.[key]) ? [...filters[key]] : [];
    } else if (key === "alertMode") {
      out[key] = filters?.[key] === "any" ? "any" : "all";
    } else if (key === "timeframe") {
      out[key] = normalizeTimeframe(filters?.[key]);
    } else if (key === "formula") {
      out[key] = typeof filters?.[key] === "string" ? filters[key] : "";
    } else if (key === "formula_kind") {
      out[key] = filters?.[key] === "number" ? "number" : "bool";
    } else if (key === "ep9Window") {
      out[key] = ["1M", "3M", "6M", "1Y"].includes(filters?.[key]) ? filters[key] : "";
    } else if (key === "ep9Mode") {
      out[key] = ["all", "bull", "bear"].includes(filters?.[key]) ? filters[key] : "all";
    } else if (key === "ep9Partial") {
      out[key] = filters?.[key] === true;
    } else {
      out[key] = typeof filters?.[key] === "number" ? filters[key] : null;
    }
  }
  return out;
}

async function loadScreenerMeta() {
  if (SCREEN.meta) return SCREEN.meta;
  try {
    SCREEN.meta = await apiQ("/api/screener/meta");
    if (SCREEN.meta) {
      setTabFreshness("screener", SCREEN.meta.asOf, SCREEN.meta.generatedAt);
    }
  } catch (e) {
    SCREEN.status = `Snapshot unavailable: ${e.message || e}`;
  }
  return SCREEN.meta;
}

async function loadScreens() {
  try {
    SCREENS = { ...(await api("/api/screens")), loaded: true, error: null };
      return true;
  } catch (e) {
    const message = e.message || String(e);
    if (!SCREENS.loaded) {
      SCREENS = {
        own: [], shared: [], default_id: null, global_config: null,
        loaded: false, error: message,
      };
    } else {
      SCREENS = { ...SCREENS, error: message };
    }
      return false;
  }
}

async function initScreener() {
  const state = SCREENER_STATE.catalog;
  if (state.status === "loading") return state.promise;
  if (state.status === "ready") return;
  const generation = ++state.generation;
  state.status = "loading";
  state.error = null;
  SCREEN.status = "Loading screens…";
  renderScreenStatus();
  const promise = (async () => {
    const [, screens] = await Promise.all([
      loadScreenerMeta(), loadScreens(), loadScreenLists(),
    ]);
    if (generation !== state.generation) return;
    if (!screens) {
      state.status = "failed";
      state.error = SCREENS.error || "Screens unavailable";
      SCREENS.loaded = false;
      SCREEN.status = state.error;
      renderScreenStatus();
      return;
    }
    state.status = "ready";
    SCREENS.loaded = true;
    if (SCREEN.activeId) return;
    // Always begin with a fresh unsaved configuration. Saved and shared
    // screens stay available in the config chips for manual loading.
    resetScreen();
  })();
  state.promise = promise;
  try {
    await promise;
  } finally {
    if (state.promise === promise) state.promise = null;
  }
}

async function loadScreenLists() {
  try {
    const data = await apiQ("/api/watchlists");
    SCREEN_LISTS = data.watchlists || [];
  } catch {
    SCREEN_LISTS = [];
  }
}

function setScreenRunning(running) {
  SCREEN.running = Boolean(running);
  const runButton = $("screen-run");
  const stopButton = $("screen-stop");
  if (runButton) {
    runButton.disabled = Boolean(running);
    runButton.textContent = running ? "Running…" : "Run";
  }
  if (stopButton) stopButton.hidden = !running;
}

function cancelScreenerRun() {
  SCREENER_STATE.run.generation += 1;
  const controller = SCREENER_STATE.run.controller;
  SCREENER_STATE.run.controller = null;
  if (controller) {
    try { controller.abort(); } catch { /* ignore abort failures */ }
  }
  SCREENER_STATE.run.status = "idle";
  setScreenRunning(false);
}

function resetScreen() {
  cancelScreenerRun();
  SCREEN = {
    ...SCREEN,
    activeId: null, owner: ME?.username || null, name: "",
    readOnly: false, result: null, selection: [], status: "",
    view: "list", chartLayout: "pair", charts: [], bars: new Map(), alertRows: [],
    dirty: false, running: false, signalOpen: null, query: "",
    filters: { ...SCREEN_DEFAULTS },
  };
  const asOfInput = $("screen-asof-date");
  if (asOfInput) asOfInput.value = "";
  renderScreen();
  void runScreen();
}

function screenOpenTimeframe(stored, current) {
  const now = normalizeTimeframe(current);
  return isIntradayTimeframe(now) ? now : normalizeTimeframe(stored);
}

function renderScreen() {
  const title = $("screen-title");
  if (!title) return;
  title.textContent = SCREEN.name || "New screen";
  const dirty = $("screen-dirty");
  if (dirty) dirty.hidden = !SCREEN.dirty;
  const meta = SCREEN.meta;
  $("screen-subtitle").textContent = [
    SCREEN.readOnly ? `shared by ${SCREEN.owner}` : "private screen",
    meta ? `${meta.universe} symbols in universe` : "snapshot unavailable",
    meta?.asOf ? `as of ${meta.asOf}` : "",
  ].filter(Boolean).join(" · ");
  const historicalAsOf = SCREEN.result?.historical ? SCREEN.result.asOf : null;
  $("screen-asof").textContent = historicalAsOf
    ? `results ${historicalAsOf}`
    : meta?.asOf ? `snapshot ${meta.asOf}` : "";
  const asOfInput = $("screen-asof-date");
  if (asOfInput) {
    // Keep the typed value: an out-of-range date is a validation error, not
    // something to clear silently.
    if (meta?.asOf) asOfInput.max = meta.asOf;
  }
  applyScreenHistoricalMode();
  syncFiltersUi();
  $("screen-run").textContent = "Run";
  const search = $("screen-search");
  if (search && search.value !== SCREEN.query) search.value = SCREEN.query;
  renderScreenForm();
  renderScreenSignals();
  renderScreenResults();
}

function screenSignalAlerts(config) {
  if (config.kind !== "alerts") return [];
  const groups = screenAlertGroups();
  return [config.group, ...(config.extraGroups || [])]
    .flatMap((id) => groups[id]?.alerts || []);
}

function screenSignalOptionActive(config, option) {
  if (config.kind === "alerts") {
    return (SCREEN.filters.alerts || []).includes(option[0]);
  }
  const apply = option[2] || {};
  return Object.entries(apply).every(([key, value]) => (
    (SCREEN.filters[key] ?? null) === value
  ));
}

function screenSignalGroupActive(config) {
  if (config.kind === "alerts") {
    return screenSignalAlerts(config).some(([key]) => (
      (SCREEN.filters.alerts || []).includes(key)
    ));
  }
  return (config.options || []).some((option) => (
    screenSignalOptionActive(config, option)
  ));
}

function syncScreenTimeframe(target) {
  if (target?.name !== "timeframe") return;
  SCREEN.filters.timeframe = normalizeTimeframe(target.value);
  // The chart starts on the screen's timeframe; the D/W/... buttons can
  // diverge from it afterwards.
  SCREEN.interval = SCREEN.filters.timeframe;
}

function applyScreenSignal(configId, optionId) {
  const config = SCREEN_SIGNAL_RAIL.find((item) => item.id === configId);
  if (!config) return;
  // Commit pending form values (e.g. a just-selected Weekly timeframe) before
  // this re-renders the form from SCREEN.filters.
  SCREEN.filters = screenFiltersFromForm();
  if (config.kind === "alerts") {
    const alerts = new Set(SCREEN.filters.alerts || []);
    if (alerts.has(optionId)) alerts.delete(optionId);
    else alerts.add(optionId);
    SCREEN.filters.alerts = [...alerts];
    SCREEN.alertRows = alertRowsFromKeys(SCREEN.filters.alerts);
  } else {
    const option = (config.options || []).find(([id]) => id === optionId);
    if (!option) return;
    const active = screenSignalOptionActive(config, option);
    for (const [key, value] of Object.entries(option[2] || {})) {
      SCREEN.filters[key] = active ? null : value;
    }
  }
  markScreenDirty();
  renderScreenForm();
  renderScreenSignals();
}

function renderScreenSignals() {
  const el = $("screen-signals");
  if (!el) return;
  el.innerHTML = `<span class="screen-config-label">Indicator alerts</span>` + SCREEN_SIGNAL_RAIL.map((config) => {
    const active = screenSignalGroupActive(config);
    const options = config.kind === "alerts"
      ? screenSignalAlerts(config)
      : (config.options || []);
    const flyout = SCREEN.signalOpen === config.id
      ? `<div class="screen-signal-flyout">
          <div class="screen-signal-options">
            ${options.map((option) => `
              <button type="button"
                class="${screenSignalOptionActive(config, option) ? "active" : ""}"
                data-signal-config="${htmlEsc(config.id)}"
                data-signal-option="${htmlEsc(option[0])}">${htmlEsc(option[1])}</button>`).join("")}
          </div>
        </div>`
      : "";
    return `<div class="screen-signal" data-signal-group="${htmlEsc(config.id)}">
      <button type="button" class="screen-signal-btn${active ? " active" : ""}"
        data-signal-toggle="${htmlEsc(config.id)}">
        <span>${htmlEsc(config.label)}</span>
        ${active ? '<span class="screen-signal-dot"></span>' : ""}
      </button>
      ${flyout}
    </div>`;
  }).join("");
  el.querySelectorAll("[data-signal-toggle]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      const id = button.dataset.signalToggle;
      SCREEN.signalOpen = SCREEN.signalOpen === id ? null : id;
      renderScreenSignals();
    };
  });
  el.querySelectorAll("[data-signal-option]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      applyScreenSignal(button.dataset.signalConfig, button.dataset.signalOption);
      SCREEN.signalOpen = null;
      renderScreenSignals();
    };
  });
}

function renderAlertRows() {
  const container = $("screen-alert-rows");
  if (!container) return;
  const groups = screenAlertGroups();
  const badge = $("screen-alert-badge");
  const count = SCREEN.alertRows.filter((row) => row.alert).length;
  if (badge) {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
  container.innerHTML = SCREEN.alertRows.length
    ? SCREEN.alertRows.map((row, index) => {
      const group = groups[row.indicator];
      const options = group
        ? group.alerts.map(([key, label]) => `
            <option value="${key}" ${row.alert === key ? "selected" : ""}>${label}</option>`).join("")
        : '<option value="">Choose alert…</option>';
      return `<div class="screen-alert-row" data-alert-row="${index}">
        <select data-alert-indicator aria-label="Alert indicator">
          <option value="">Choose indicator…</option>
          ${Object.entries(groups).map(([id, item]) => `
            <option value="${id}" ${row.indicator === id ? "selected" : ""}>${item.label}</option>`).join("")}
        </select>
        <select data-alert-key aria-label="Alert" ${group ? "" : "disabled"}>${options}</select>
        <button type="button" data-alert-remove title="Remove alert">×</button>
      </div>`;
    }).join("")
    : `<span class="src">No indicator alerts — add one to filter on signals.</span>`;
  container.querySelectorAll("[data-alert-row]").forEach((element) => {
    const index = Number(element.dataset.alertRow);
    const indicator = element.querySelector("[data-alert-indicator]");
    const alert = element.querySelector("[data-alert-key]");
    const remove = element.querySelector("[data-alert-remove]");
    if (indicator) {
      indicator.onchange = () => {
        const id = indicator.value;
        SCREEN.alertRows[index] = {
          indicator: id,
          alert: id ? groups[id].alerts[0][0] : "",
        };
        markScreenDirty();
        renderAlertRows();
      };
    }
    if (alert) {
      alert.onchange = () => {
        SCREEN.alertRows[index] = {
          indicator: SCREEN.alertRows[index]?.indicator || "",
          alert: alert.value,
        };
        markScreenDirty();
      };
    }
    if (remove) {
      remove.onclick = () => {
        SCREEN.alertRows.splice(index, 1);
        markScreenDirty();
        renderAlertRows();
      };
    }
  });
  applyScreenHistoricalMode();
}

function formulaInput() { return $("formula-input"); }

function setFormulaError(message = "", position = null) {
  const error = $("formula-error");
  const input = formulaInput();
  if (error) error.textContent = message;
  if (input && position !== null && Number.isFinite(position)) {
    const at = Math.max(0, Math.min(input.value.length, position));
    input.focus();
    input.setSelectionRange(at, Math.min(input.value.length, at + 1));
  }
}

function updateFormulaCount() {
  const input = formulaInput();
  const count = $("formula-count");
  if (input && count) count.textContent = `${input.value.length} chars`;
}

async function loadFormulaMeta() {
  if (FORMULA_META) return FORMULA_META;
  try {
    FORMULA_META = await api("/api/screener/formula/meta");
  } catch (e) {
    FORMULA_META = { variables: [], functions: [], examples: [], maxLength: 1000 };
    setFormulaError(e.message || String(e));
  }
  return FORMULA_META;
}

function renderFormulaReference(query = "") {
  const container = $("formula-reference");
  if (!container) return;
  const meta = FORMULA_META || { variables: [], functions: [] };
  const needle = query.trim().toLowerCase();
  const hit = (item) => !needle
    || String(item.name || item.label || "").toLowerCase().includes(needle)
    || String(item.description || "").toLowerCase().includes(needle);
  const block = (title, items, insert) => {
    const rows = items.filter(hit).map((item) => `
      <button type="button" class="formula-item" data-formula-insert="${htmlEsc(insert(item))}"
        title="${htmlEsc(item.description || "")}">${htmlEsc(item.name || item.label)}
        <small>${htmlEsc(item.description || item.signature || "")}</small></button>`).join("");
    return rows ? `<div class="formula-group"><h4>${title}</h4>${rows}</div>` : "";
  };
  container.innerHTML = [
    block("Prices", meta.variables.filter((item) => ["O", "H", "L", "C", "V", "A"].includes(item.name)),
      (item) => item.name),
    block("Indicators", meta.variables.filter((item) => !["O", "H", "L", "C", "V", "A"].includes(item.name)),
      (item) => item.name),
    block("Functions", meta.functions, (item) => `${item.name}(`),
  ].join("") || '<span class="src">No matches.</span>';
}

function insertFormulaText(text) {
  const input = formulaInput();
  if (!input || input.readOnly) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.value = input.value.slice(0, start) + text + input.value.slice(end);
  const at = start + text.length;
  input.focus();
  input.setSelectionRange(at, at);
  updateFormulaCount();
  if (FORMULA_TARGET !== "global") markScreenDirty();
}

async function openFormulaDialog(target = "screen") {
  const modal = $("formula-modal");
  const input = formulaInput();
  if (!modal || !input) return;
  if (target === "global") await loadScreens();
  FORMULA_TARGET = target;
  const global = target === "global";
  const readOnly = global && !SCREENS.global_config?.can_edit;
  input.value = (global ? SCREENS.global_config?.formula : SCREEN.filters.formula) || "";
  input.readOnly = readOnly;
  $("formula-title").textContent = global ? "Global config" : "Formula";
  $("formula-hint").textContent = global
    ? `ANDed with every screen. ${readOnly ? "Only admins can edit the formula." : "Empty means no global restriction."}`
    : "Condition or score evaluated on the latest daily bar.";
  const enabledWrap = $("formula-enabled-wrap");
  if (enabledWrap) enabledWrap.hidden = !global;
  const enabledBox = $("formula-enabled");
  if (enabledBox) enabledBox.checked = global
    ? SCREENS.global_config?.enabled !== false : false;
  $("formula-apply").textContent = global ? "Save global" : "Apply";
  $("formula-apply").hidden = readOnly;
  $("formula-clear").hidden = readOnly;
  $("formula-examples").disabled = readOnly;
  setFormulaError();
  const status = $("formula-status");
  if (status) status.textContent = "";
  const meta = await loadFormulaMeta();
  if (input) input.maxLength = Number(meta.maxLength) || 1000;
  const examples = $("formula-examples");
  if (examples) {
    examples.innerHTML = `<option value="">Choose…</option>${(meta.examples || []).map((item, index) => `
      <option value="${index}">${htmlEsc(item.label)}</option>`).join("")}`;
  }
  renderFormulaReference($("formula-search")?.value || "");
  updateFormulaCount();
  modal.hidden = false;
  input.focus();
}

function closeFormulaDialog() {
  const modal = $("formula-modal");
  if (modal) modal.hidden = true;
}

async function requestFormulaValidation(text) {
  const res = await fetch("/api/screener/formula/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ formula: text }),
  });
  const payload = await res.json().catch(() => ({}));
  return { ok: res.ok && payload.ok !== false, ...payload };
}

async function validateFormulaDialog() {
  const input = formulaInput();
  if (!input) return false;
  const status = $("formula-status");
  const text = input.value.trim();
  setFormulaError();
  if (!text) {
    if (FORMULA_TARGET === "global") {
      if (status) status.textContent = "No global restriction";
      return { ok: true, kind: "bool" };
    }
    if (status) status.textContent = "Formula is empty";
    return false;
  }
  if (status) status.textContent = "Validating…";
  let result;
  try {
    result = await requestFormulaValidation(text);
  } catch (e) {
    setFormulaError(e.message || String(e));
    if (status) status.textContent = "";
    return false;
  }
  if (!result.ok) {
    setFormulaError(result.error || "Invalid formula", result.position ?? null);
    if (status) status.textContent = "";
    return false;
  }
  const kind = result.kind === "number" ? "number" : "bool";
  if (FORMULA_TARGET === "global" && kind !== "bool") {
    setFormulaError("Global config must be a true/false condition, not a score");
    if (status) status.textContent = "";
    return false;
  }
  if (status) status.textContent = kind === "number"
    ? "Valid score" : "Valid condition";
  return { ok: true, kind };
}

async function applyFormulaDialog() {
  if (FORMULA_TARGET === "global" && !SCREENS.global_config?.can_edit) return;
  if (FORMULA_TARGET === "global" && SCREEN.running) {
    setFormulaError("Wait for the current screen run to finish before saving Global config");
    return;
  }
  const validation = await validateFormulaDialog();
  if (!validation) return;
  const input = formulaInput();
  if (FORMULA_TARGET === "global") {
    const apply = $("formula-apply");
    apply.disabled = true;
    try {
      const data = await api("/api/screens", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "global", formula: input.value.trim() }),
      });
      SCREENS = { ...data, loaded: true };
      SCREEN.globalOff = false;
      SCREEN.result = null;
      SCREEN.selection = [];
      closeFormulaDialog();
      await runScreen();
    } catch (e) {
      setFormulaError(e.message || String(e));
    } finally {
      apply.disabled = false;
    }
    return;
  }
  SCREEN.filters.formula = input ? input.value.trim() : "";
  SCREEN.filters.formula_kind = validation.kind;
  if (validation.kind === "number") {
    SCREEN.filters.formulaMin = Number(SCREEN.filters.formulaMin)
      > 0 ? Number(SCREEN.filters.formulaMin) : 0.5;
  } else {
    SCREEN.filters.formulaMin = 0;
  }
  markScreenDirty();
  closeFormulaDialog();
  renderScreenForm();
}

function initFormulaDialog() {
  const modal = $("formula-modal");
  if (!modal) return;
  $("formula-close").onclick = closeFormulaDialog;
  modal.onclick = (event) => { if (event.target === modal) closeFormulaDialog(); };
  $("formula-validate").onclick = () => void validateFormulaDialog();
  $("formula-apply").onclick = () => void applyFormulaDialog();
  const globalEnabled = $("formula-enabled");
  if (globalEnabled) {
    globalEnabled.onchange = async () => {
      const enabled = globalEnabled.checked;
      try {
        const data = await api("/api/screens", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "global-enabled", enabled }),
        });
        SCREENS = { ...data, loaded: true };
        closeFormulaDialog();
        await runScreen();
      } catch (e) {
        setFormulaError(e.message || String(e));
        globalEnabled.checked = !enabled;
      }
    };
  }
  $("formula-clear").onclick = () => {
    const input = formulaInput();
    if (input && !input.readOnly) input.value = "";
    setFormulaError();
    updateFormulaCount();
  };
  const input = formulaInput();
  if (input) {
    input.addEventListener("input", () => {
      setFormulaError();
      const status = $("formula-status");
      if (status) status.textContent = "";
      updateFormulaCount();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { closeFormulaDialog(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void applyFormulaDialog();
      }
    });
  }
  const examples = $("formula-examples");
  if (examples) {
    examples.onchange = () => {
      const item = (FORMULA_META?.examples || [])[Number(examples.value)];
      if (item) {
        if (input && !input.readOnly) input.value = item.formula;
        setFormulaError();
        updateFormulaCount();
      }
    };
  }
  const search = $("formula-search");
  if (search) search.oninput = () => renderFormulaReference(search.value);
  $("formula-reference").onclick = (event) => {
    const button = event.target.closest("[data-formula-insert]");
    if (button) insertFormulaText(button.dataset.formulaInsert || "");
  };
}

function renderScreenForm() {
  const form = $("screen-form");
  if (!form) return;
  const meta = SCREEN.meta || { sectors: [], sections: [] };
  const filters = SCREEN.filters;
  const options = (values, chosen) => values.map((value) => `
    <option value="${htmlEsc(value)}" ${chosen.includes(value) ? "selected" : ""}>
      ${htmlEsc(value)}</option>`).join("");
  const number = (name, label, placeholder = "") => `
    <label>${label}
      <input name="${name}" type="number" step="any"
             value="${filters[name] ?? ""}" placeholder="${placeholder}"/></label>`;
  const badge = (count) => count
    ? ` <span class="sf-badge">${count}</span>` : "";
  const filled = (names) => names.filter((name) => filters[name] !== null).length;
  const alertCount = SCREEN.alertRows.filter((row) => row.alert).length;
  const lookbackUnit = "bar";
  const configChip = (screen, shared) => `
    <button type="button"
      class="screen-config-chip${SCREEN.activeId === screen.id && SCREEN.readOnly === shared ? " active" : ""}${shared ? " shared" : ""}"
      data-screen-open="${screen.id}" data-screen-shared="${shared ? 1 : 0}"
      title="${shared ? `Shared by ${htmlEsc(screen.owner)}` : "Private configuration"}">
      ${htmlEsc(screen.name)}${shared ? ` <span class="chip-owner">${htmlEsc(screen.owner)}</span>` : ""}
    </button>`;
  const picker = $("screen-picker");
  const timeframeSelect = $("screen-timeframe");
  if (timeframeSelect) {
    timeframeSelect.innerHTML = timeframeOptions(filters.timeframe);
    timeframeSelect.onchange = () => {
      syncScreenTimeframe(timeframeSelect);
      SCREEN.filters = screenFiltersFromForm();
      markScreenDirty();
      renderScreenForm();
      renderScreenSignals();
      renderScreenResults();
    };
  }
  if (picker) {
    picker.innerHTML = `
      <div class="screen-config-row">
        <button type="button" id="screen-reset">Clear filters</button>
      </div>`;
  }
  form.innerHTML = `
    <div class="screen-filter-bar">
      <div class="sf-group sf-global">
        <h4>Global filter
          <span class="sf-global-actions">
            ${SCREENS.global_config?.can_edit ? `<button type="button"
              class="sf-link" id="screen-global-edit"
              title="Edit the global condition applied to every screen">Edit</button>` : ""}
            <label class="sf-toggle"
              title="${SCREENS.global_config?.can_edit
                ? "Apply the admin Global condition to this run"
                : "The Global condition is set by an administrator"}">
              <input type="checkbox" id="screen-global-toggle"
                ${SCREENS.global_config?.enabled !== false
                  && String(SCREENS.global_config?.formula || "").trim()
                  && !SCREEN.globalOff ? "checked" : ""}
                ${SCREENS.global_config?.can_edit ? "" : "disabled"}/> Applied
            </label>
          </span>
        </h4>
        <p class="src">${String(SCREENS.global_config?.formula || "").trim()
          ? htmlEsc(SCREENS.global_config.formula)
          : "No global restriction configured."}</p>
        ${SCREENS.global_config?.can_edit ? "" : `<p class="src">Only admins can edit the global filter.</p>`}
      </div>
      <div class="sf-group"><h4>Universe</h4>
      <details class="sf-pop">
        <summary>Universe${badge(filters.sectors.length + filters.sections.length + filters.themes.length + (filters.watchlists || []).length)}</summary>
        <div class="sf-panel">
          <label>Watchlist
            <select name="watchlists" multiple size="6">${screenWatchlistOptions(filters.watchlists)}</select>
          </label>
          <label>Sector
            <select name="sectors" multiple size="4">${options(meta.sectors || [], filters.sectors)}</select>
          </label>
          <label>Industry
            <select name="sections" multiple size="6">${options(meta.sections || [], filters.sections)}</select>
          </label>
          <label>Theme
            <select name="themes" multiple size="6">${options(meta.themes || [], filters.themes)}</select>
          </label>
        </div>
      </details>
      </div>
      <div class="sf-group"><h4>Price &amp; liquidity</h4>
      <details class="sf-pop">
        <summary>Price${badge(filled(["minPrice", "maxPrice", "minMarketCap", "maxMarketCap"]))}</summary>
        <div class="sf-panel">
          <div class="screen-pair">${number("minPrice", "Min price")}${number("maxPrice", "Max price")}</div>
          <div class="screen-pair">${number("minMarketCap", "Min cap ($)")}${number("maxMarketCap", "Max cap ($)")}</div>
        </div>
      </details>
      </div>
      <div class="sf-group"><h4>Performance &amp; strength</h4>
      <details class="sf-pop">
        <summary>Performance${badge(filled(["minChg1d", "maxChg1d", "minChg1w", "maxChg1w", "minChg1m", "maxChg1m", "minChg3m", "maxChg3m", "minChg6m", "maxChg6m", "minChg1y", "maxChg1y"]))}</summary>
        <div class="sf-panel">
          <div class="screen-pair">${number("minChg1d", "1D min %")}${number("maxChg1d", "1D max %")}</div>
          <div class="screen-pair">${number("minChg1w", "1W min %")}${number("maxChg1w", "1W max %")}</div>
          <div class="screen-pair">${number("minChg1m", "1M min %")}${number("maxChg1m", "1M max %")}</div>
          <div class="screen-pair">${number("minChg3m", "3M min %")}${number("maxChg3m", "3M max %")}</div>
          <div class="screen-pair">${number("minChg6m", "6M min %")}${number("maxChg6m", "6M max %")}</div>
          <div class="screen-pair">${number("minChg1y", "1Y min %")}${number("maxChg1y", "1Y max %")}</div>
        </div>
      </details>
      <details class="sf-pop">
        <summary>Strength${badge(filled(["minRsRating", "maxRsRating", "minRsiRoc", "maxRsiRoc"]))}</summary>
        <div class="sf-panel">
          <div class="screen-pair">${number("minRsRating", "RS min")}${number("maxRsRating", "RS max")}</div>
          <div class="screen-pair">${number("minRsiRoc", "RSI_ROC min")}${number("maxRsiRoc", "RSI_ROC max")}</div>
        </div>
      </details>
      </div>
      <div class="sf-group"><h4>Signals &amp; formulas</h4>
      <details class="sf-pop">
        <summary>Sugar Baby${filters.ep9Window ? ` <span class="sf-badge">${filters.ep9Window}</span>` : ""}</summary>
        <div class="sf-panel">
          <label>EP9 window
            <select name="ep9Window">
              <option value="">Off</option>
              ${[["1M","1M · 21 bars"],["3M","3M · 63 bars"],["6M","6M · 126 bars"],["1Y","1Y · 252 bars"]].map(([value, label]) => `<option value="${value}" ${filters.ep9Window === value ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </label>
          <label>Mode
            <select name="ep9Mode">
              ${[["all","All"],["bull","Bullish"],["bear","Bearish"]].map(([value, label]) => `<option value="${value}" ${filters.ep9Mode === value ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </label>
          <div class="screen-pair">${number("ep9Volume", "Min volume", "9000000")}${number("ep9Move", "Move %", "4")}</div>
          <div class="screen-pair">${number("ep9MinPrice", "Min price", "3")}${number("ep9MinCount", "Min count")}</div>
          <label class="screen-check"><input type="checkbox" name="ep9Partial"
            ${filters.ep9Partial ? "checked" : ""}/> Allow partial windows</label>
        </div>
      </details>
      <details class="sf-pop" id="sf-alerts">
        <summary>Alerts
          <span id="screen-alert-badge" class="sf-badge" ${alertCount ? "" : "hidden"}>${alertCount}</span>
        </summary>
        <div class="sf-panel sf-panel-wide">
          <div class="screen-alert-mode">
            <label>Match
              <select name="alertMode">
                <option value="all" ${filters.alertMode === "all" ? "selected" : ""}>all alerts</option>
                <option value="any" ${filters.alertMode === "any" ? "selected" : ""}>any alert</option>
              </select>
            </label>
            <label>Lookback
              <select name="lookback">
                ${[1, 2, 3, 5, 10, 20, 30, 60].map((days) => `<option value="${days}" ${Number(filters.lookback) === days ? "selected" : ""}>${days === 1 ? `1 ${lookbackUnit} (current)` : `${days} ${lookbackUnit}s`}</option>`).join("")}
              </select>
            </label>
            <button type="button" id="screen-alert-add">＋ Add alert</button>
          </div>
          <div id="screen-alert-rows" class="screen-alert-rows"></div>
          <p class="src">Crossovers use the selected lookback, counting the current
            ${lookbackUnit}; current-state alerts (accelerating, overbought, etc.) are
            always current.</p>
        </div>
      </details>
      <details class="sf-pop" id="sf-formula">
        <summary>Formula${filters.formula ? ` <span class="sf-badge">${filters.formula_kind === "number" ? "ƒx score" : "ƒx"}</span>` : ""}</summary>
        <div class="sf-panel sf-panel-wide">
          <div class="formula-preview">${filters.formula ? htmlEsc(filters.formula) : "No formula — add a condition or score."}</div>
          ${filters.formula_kind === "number" && filters.formula
            ? `<label class="formula-min">Min score
                 <input name="formulaMin" type="number" step="any"
                   value="${filters.formulaMin ?? 0.5}"/></label>`
            : ""}
          <div class="formula-panel-actions">
            <button type="button" id="formula-edit">${filters.formula ? "Edit formula" : "Add formula"}</button>
            ${filters.formula ? '<button type="button" id="formula-remove">Clear</button>' : ""}
          </div>
          <p class="src">${filters.formula_kind === "number"
            ? "Numeric formulas become a score; results are sorted highest first."
            : "The formula is ANDed with the other filters and alerts."} Evaluated on the latest daily bar.</p>
        </div>
      </details>
      </div>
    </div>`;
  form.querySelectorAll("details.sf-pop").forEach((detail) => {
    detail.addEventListener("toggle", () => {
      if (!detail.open) return;
      form.querySelectorAll("details.sf-pop").forEach((other) => {
        if (other !== detail) other.open = false;
      });
    });
  });
  const globalToggle = $("screen-global-toggle");
  if (globalToggle) {
    globalToggle.onchange = () => {
      SCREEN.globalOff = !globalToggle.checked;
      markScreenDirty();
      void runScreen();
    };
  }
  const globalEdit = $("screen-global-edit");
  if (globalEdit) {
    globalEdit.onclick = () => void openFormulaDialog("global");
  }
  const reset = $("screen-reset");
  if (reset) {
    reset.onclick = () => clearScreenFilters();
  }
  const addAlert = $("screen-alert-add");
  if (addAlert) {
    addAlert.onclick = () => {
      SCREEN.alertRows.push({ indicator: "", alert: "" });
      markScreenDirty();
      renderAlertRows();
    };
  }
  const formulaEdit = $("formula-edit");
  if (formulaEdit) formulaEdit.onclick = () => openFormulaDialog();
  const formulaRemove = $("formula-remove");
  if (formulaRemove) {
    formulaRemove.onclick = () => {
      SCREEN.filters.formula = "";
      SCREEN.filters.formula_kind = "bool";
      SCREEN.filters.formulaMin = 0;
      markScreenDirty();
      renderScreenForm();
    };
  }
  renderAlertRows();
  applyScreenHistoricalMode();
}

function screenRowValue(row, key) {
  if (key === "sector") return (row.sectors || [])[0] || "";
  if (key === "section") return (row.sections || [])[0] || "";
  if (key === "raviLow") return row.raviLow ?? null;
  if (key === "raviHeatChange") return row.raviHeatChange ?? null;
  if (key === "efvrSma") return row.efvr?.mid ?? null;
  if (key === "ep9Score") return row.ep9?.score ?? null;
  if (key?.startsWith("ep9_")) {
    const window = key.slice(4);
    return row.ep9?.[`total${window}`] ?? null;
  }
  if (key === "formula") return row.formula_value;
  return row[key];
}

function disposeScreenCharts() {
  if (SCREEN.observer) {
    SCREEN.observer.disconnect();
    SCREEN.observer = null;
  }
  for (const chart of SCREEN.charts || []) {
    try { chart.remove(); } catch { /* container already gone */ }
  }
  SCREEN.charts = [];
}

function screenChartLabelLists(symbol) {
  return (SCREEN_LISTS || []).filter((list) => {
    if (list.system) return false;
    const member = (list.symbols || []).includes(symbol);
    // Always offer the six defaults; custom lists only when already a member.
    return member || (!list.deletable && !list.readOnly);
  });
}

function screenChartLabelChips(symbol, compact = false) {
  return screenChartLabelLists(symbol).map((list) => {
    const member = (list.symbols || []).includes(symbol);
    const note = list.notes?.[symbol];
    const shared = list.readOnly && !list.system && list.owner;
    const title = [
      list.readOnly ? list.name : `${member ? "Remove from" : "Add to"} ${list.name}`,
      shared ? `shared by ${list.owner}` : "",
      note || "",
    ].filter(Boolean).join(" · ");
    const state = list.readOnly ? " readonly" : member ? " active" : "";
    if (compact) {
      return `<button type="button" class="screen-chart-label mini${state}${list.system ? " auto" : ""}"
        style="--label:${htmlEsc(list.color)}" title="${htmlEsc(title)}"
        aria-label="${htmlEsc(title)}" aria-pressed="${member}"
        data-screen-watchlist="${htmlEsc(list.slot)}"
        data-screen-watchlist-symbol="${htmlEsc(symbol)}"${list.readOnly ? " disabled" : ""}>
        <span class="screen-chart-label-dot"></span></button>`;
    }
    return `<button type="button" class="screen-chart-label${state}${list.system ? " auto" : ""}"
      style="--label:${htmlEsc(list.color)}" title="${htmlEsc(title)}"
      aria-label="${htmlEsc(title)}" aria-pressed="${member}"
      data-screen-watchlist="${htmlEsc(list.slot)}"
      data-screen-watchlist-symbol="${htmlEsc(symbol)}"${list.readOnly ? " disabled" : ""}>
      <span class="screen-chart-label-dot"></span>${htmlEsc(list.name)}</button>`;
  }).join("");
}

async function toggleScreenWatchlist(symbol, slot) {
  const list = (SCREEN_LISTS || []).find((item) => Number(item.slot) === slot);
  if (!list || list.readOnly || list.system || SCREEN.watchlistSaving) return;
  const previous = SCREEN_LISTS;
  const writable = previous.filter((item) => !item.readOnly && !item.system);
  const slots = writable
    .filter((item) => (item.symbols || []).includes(symbol))
    .map((item) => Number(item.slot));
  const next = slots.includes(slot)
    ? slots.filter((value) => value !== slot)
    : [...slots, slot];
  SCREEN.watchlistSaving = true;
  SCREEN_LISTS = previous.map((item) => {
    if (item.readOnly || item.system) return item;
    const has = (item.symbols || []).includes(symbol);
    const should = next.includes(Number(item.slot));
    if (has === should) return item;
    return {
      ...item,
      symbols: should
        ? [...(item.symbols || []), symbol]
        : (item.symbols || []).filter((value) => value !== symbol),
    };
  });
  refreshScreenChartLabels();
  try {
    const data = await api("/api/watchlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "memberships", symbol, slots: next }),
    });
    if (data.watchlists) SCREEN_LISTS = data.watchlists;
  } catch (e) {
    SCREEN_LISTS = previous;
    SCREEN.status = e?.message || String(e);
    renderScreenStatus();
  } finally {
    SCREEN.watchlistSaving = false;
    refreshScreenChartLabels();
  }
}

function screenChartLabels(symbol, compact = true) {
  const chips = screenChartLabelChips(symbol, compact);
  return chips
    ? `<div class="screen-chart-labels${compact ? " mini" : ""}">${chips}</div>`
    : "";
}

function refreshScreenChartLabels() {
  document.querySelectorAll(".screen-chart-card").forEach((card) => {
    const chart = card.querySelector("[data-screen-chart]");
    if (!chart) return;
    const chips = screenChartLabelChips(chart.dataset.screenChart, true);
    let row = card.querySelector(".screen-chart-labels");
    if (!chips) {
      if (row) row.remove();
      return;
    }
    if (!row) {
      row = document.createElement("div");
      row.className = "screen-chart-labels mini";
      (card.querySelector(".screen-chart-head-right")
        || card.querySelector("header") || chart.parentElement).appendChild(row);
    }
    row.innerHTML = chips;
  });
  const modalLabels = $("chart-modal-labels");
  const modalTitle = $("chart-modal-title")?.textContent || "";
  if (modalLabels && modalTitle) {
    modalLabels.innerHTML = screenChartLabelChips(modalTitle, true);
  }
  SPLITS.forEach((split, index) => {
    const state = ADVANCED?.splits?.[index];
    if (!split?.labels || !state?.symbol) return;
    split.labels.innerHTML = screenChartLabelChips(state.symbol, true);
    bindSplitWatchlistButtons(split.labels);
  });
}

function chartVizLabel(mode = SCREEN.chartViz) {
  const found = SCREEN_CHART_VIZ_DEFS.find(([id]) => id === mode);
  return found ? found[1] : "Candles";
}

function chartVizBadge() {
  return "";
}

function raviZoneLabel(value) {
  if (value == null) return "";
  if (value < 20) return "COLD";
  if (value < 40) return "COOL";
  if (value < 60) return "NEUTRAL";
  if (value < 80) return "WARM";
  return "HOT";
}

function screenFormulaSpecs() {
  const specs = [];
  const text = String(SCREEN.filters.formula || "").trim();
  if (text) {
    specs.push({
      formula: text,
      minimum: SCREEN.filters.formula_kind === "number"
        ? Number(SCREEN.filters.formulaMin) || 0 : null,
    });
  }
  // The admin Global chip is a persistent liquidity/ADR filter, not a screen
  // signal; including it here would shade most charts and hide the real alert.
  return specs;
}

async function screenFormulaDates(row, formulas, interval = null) {
  const generation = SCREEN.barsGeneration;
  // Highlights shade the chart, so they follow the chart interval rather than
  // the screen's evaluation timeframe.
  const timeframe = normalizeInterval(interval || SCREEN.interval);
  const key = `${SCREEN.activeId ?? "draft"}|${row.symbol}|${timeframe}|`
    + formulas.map((item) => `${item.formula}|${item.minimum ?? "t"}`).join("~");
  if (SCREEN_HIGHLIGHT_CACHE.has(key)) return SCREEN_HIGHLIGHT_CACHE.get(key);
  try {
    const data = await api("/api/screener/highlights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: row.symbol, row, formulas, timeframe }),
    });
    if (generation !== SCREEN.barsGeneration) throw staleMarketDataError();
    const dates = Array.isArray(data.dates) ? data.dates : [];
    SCREEN_HIGHLIGHT_CACHE.set(key, dates);
    return dates;
  } catch (error) {
    if (error?.stale) throw error;
    if (generation === SCREEN.barsGeneration) SCREEN_HIGHLIGHT_CACHE.set(key, []);
    return [];
  }
}

async function screenHighlightFor(row, force = false, interval = null) {
  if ((!force && !SCREEN.chartHighlight) || !row) return null;
  const alerts = [...new Set(SCREEN.filters.alerts || [])];
  const minRsiRoc = SCREEN.filters.minRsiRoc;
  const maxRsiRoc = SCREEN.filters.maxRsiRoc;
  const ep9 = SCREEN.filters.ep9Window ? {
    volume: Number(SCREEN.filters.ep9Volume) || 9000000,
    move: Number(SCREEN.filters.ep9Move) || 4,
    minPrice: Number(SCREEN.filters.ep9MinPrice) || 3,
  } : null;
  const hasRs = SCREEN.filters.minRsRating != null
    || SCREEN.filters.maxRsRating != null;
  const formulas = screenFormulaSpecs();
  const hasSignals = alerts.length
    || minRsiRoc != null || maxRsiRoc != null || Boolean(ep9);
  if (!hasSignals && !formulas.length && !hasRs) return null;

  let alertDates = [];
  if (hasSignals) {
    const maskTimeframe = normalizeInterval(interval ?? SCREEN.interval);
    const weeklyScreen = maskTimeframe === "weekly";
    // Weekly screens evaluate alerts and Weis on weekly bars, but RSI_ROC and
    // EP9 remain daily; compute those masks from the daily series separately.
    const specs = [];
    if (alerts.length) {
      specs.push({
        timeframe: maskTimeframe,
        alerts,
        minRsiRoc: weeklyScreen ? null : minRsiRoc,
        maxRsiRoc: weeklyScreen ? null : maxRsiRoc,
        ep9: weeklyScreen ? null : ep9,
      });
    }
    if (weeklyScreen && (minRsiRoc != null || maxRsiRoc != null || ep9)) {
      specs.push({
        timeframe: "daily", alerts: [],
        minRsiRoc, maxRsiRoc, ep9,
      });
    }
    for (const spec of specs) {
      const key = `${SCREEN.activeId ?? "draft"}|${row.symbol}|${spec.timeframe}|`
        + `${spec.alerts.join(",")}|`
        + `${spec.minRsiRoc ?? ""}|${spec.maxRsiRoc ?? ""}|`
        + `${spec.ep9 ? `${spec.ep9.volume}|${spec.ep9.move}|${spec.ep9.minPrice}` : ""}`;
      let maskDates = [];
      if (SCREEN_ALERT_MASK_CACHE.has(key)) {
        maskDates = SCREEN_ALERT_MASK_CACHE.get(key);
      } else if (window.ChartAlerts?.highlightDates) {
        try {
          const source = await screenBars(row.symbol, spec.timeframe);
          const bars = source.map((bar) => ({
            d: bar[0], o: bar[1], h: bar[2], l: bar[3],
            c: bar[4], a: bar[5] ?? bar[4], v: bar[6],
          }));
          maskDates = window.ChartAlerts.highlightDates(bars, {
            alerts: spec.alerts,
            minRsiRoc: spec.minRsiRoc, maxRsiRoc: spec.maxRsiRoc,
            ep9: spec.ep9,
          }) || [];
        } catch {
          maskDates = [];
        }
        SCREEN_ALERT_MASK_CACHE.set(key, maskDates);
      }
      for (const date of maskDates) alertDates.push(date);
    }
    alertDates = [...new Set(alertDates)];
  }
  const formulaDates = formulas.length
    ? await screenFormulaDates(row, formulas, interval) : [];
  const dates = [...new Set([...alertDates, ...formulaDates])];
  const latest = hasRs || (!window.ChartAlerts?.highlightDates && hasSignals);
  if (!dates.length && !latest) return null;
  return { latest, dates };
}

function screenChartsHtml(rows, selected = new Set(), options = {}) {
  const pickable = options.pickable !== false;
  const chartViz = options.chartViz ?? SCREEN.chartViz;
  // D/LTF keeps one ticker per row: daily on the left, lower timeframe right.
  const dual = options.layout === "dual";
  const dualLtf = options.dualLtf ? String(options.dualLtf) : "1h";
  const dualDailyViz = options.dualDailyViz
    ? String(options.dualDailyViz) : "";
  const dualLtfViz = options.dualLtfViz ? String(options.dualLtfViz) : "";
  const paneInterval = options.interval ? String(options.interval) : "";
  const pct = screenPct;
  const pane = (row, interval, viz = "") => `
      <div class="screen-chart-wrap">
        <span class="screen-chart-watermark" aria-hidden="true">${htmlEsc(row.symbol)}</span>
        <div class="screen-chart" data-screen-chart="${htmlEsc(row.symbol)}"${
          interval ? ` data-screen-chart-interval="${htmlEsc(interval)}"` : ""}${
          viz ? ` data-screen-chart-viz="${htmlEsc(viz)}"` : ""}${
          row.roboId ? ` data-robo-id="${htmlEsc(row.roboId)}"` : ""}></div>
      </div>`;
  const body = (row) => dual
    ? `<div class="screen-chart-dual">
        <div class="screen-chart-pane">
          <div class="screen-chart-pane-head">Daily</div>
          ${pane(row, "daily", dualDailyViz)}
        </div>
        <div class="screen-chart-pane">
          <div class="screen-chart-pane-head">${htmlEsc(dualLtf.toUpperCase())}</div>
          ${pane(row, dualLtf, dualLtfViz)}
        </div>
      </div>`
    : pane(row, paneInterval);
  return `<div class="screen-charts${dual ? " dual" : ""}">` + rows.map((row) => `
    <div class="screen-chart-card${selected.has(row.symbol) ? " selected" : ""}"
         title="Double-click to enlarge">
      <header>
        ${pickable ? `<label class="screen-chart-pick" title="Select ${htmlEsc(row.symbol)}">
          <input type="checkbox" data-screen-pick="${htmlEsc(row.symbol)}"
                 aria-label="Select ${htmlEsc(row.symbol)}"
                 ${selected.has(row.symbol) ? "checked" : ""}/>
        </label>` : ""}
        <a href="https://www.tradingview.com/symbols/${encodeURIComponent(row.symbol)}/"
           target="_blank" rel="noopener">${htmlEsc(row.symbol)}</a>${sugarMark(row.symbol)}
        <span class="src">${htmlEsc((row.sections || [])[0] || "")}</span>
        ${row.camScore != null ? `<span class="screen-chart-score"
              title="Cammo score: 5 × whales + 3 × large Linda dots + 2 × OBV spikes + small green dots">Score ${
                Number(row.camScore) || 0} · W${Number(row.camWhales) || 0} · L${
                Number(row.camLargeDots) || 0} · O${
                Number(row.camObvSpikes) || 0} · S${Number(row.camSmallDots) || 0}</span>` : ""}
        ${row.roboStatus ? `<span class="screen-chart-viz">${
          htmlEsc(row.roboStatus)}</span>` : ""}
        <span class="screen-chart-adr" data-screen-adr="${htmlEsc(row.symbol)}"
              title="Average daily range: mean of 100 × (H − L) / L over the last ${SCREEN_ADR_PERIOD} daily bars">ADR: —</span>
        <span class="screen-chart-catr" data-screen-catr="${htmlEsc(row.symbol)}"
              title="CATR: (close − previous close) / ATR(14) of the previous daily bar">CATR: —</span>
        ${chartViz === "off" ? "" : `<span class="screen-chart-viz" data-screen-viz="${htmlEsc(row.symbol)}"
              title="${chartVizLabel(chartViz)} full-range bars">${chartVizBadge(chartViz)} —</span>`}
        <div class="screen-chart-head-right">
          <span class="screen-chart-quote">${typeof row.last === "number" ? row.last.toFixed(2) : "—"}
            ${pct(row.chg1d)}</span>
          ${screenChartLabels(row.symbol)}
        </div>
        <button type="button" class="screen-chart-advanced"
          data-advanced-chart="${htmlEsc(row.symbol)}"
          title="Open advanced chart" aria-label="Open advanced chart">⤢</button>
      </header>
      ${body(row)}
    </div>`).join("") + `</div>`;
}

function screenSma(slice, period) {
  const out = [];
  let sum = 0;
  for (let index = 0; index < slice.length; index += 1) {
    sum += slice[index][4];
    if (index >= period) sum -= slice[index - period][4];
    if (index >= period - 1) {
      out.push({ time: slice[index][0], value: sum / period });
    }
  }
  return out;
}

function screenEma(slice, period) {
  const values = window.ChartIndicators.ema(slice.map((bar) => bar[4]), period);
  return values
    .map((value, index) => value == null ? null : {
      time: slice[index][0], value,
    })
    .filter(Boolean);
}

function screenDefaultMa(slice, period, interval) {
  return isIntradayTimeframe(interval)
    ? screenEma(slice, period)
    : screenSma(slice, period);
}

function screenAsOfBar(bars, asOf, interval) {
  if (!asOf || !Array.isArray(bars) || !bars.length) return null;
  if (interval !== "weekly") {
    let found = null;
    for (const bar of bars) {
      if (bar[0] <= asOf) found = bar[0];
      else break;
    }
    return found;
  }
  for (const bar of bars) {
    if (bar[0] < asOf) continue;
    const gap = Date.parse(bar[0]) - Date.parse(asOf);
    return Number.isFinite(gap) && gap <= 10 * 86400000 ? bar[0] : null;
  }
  return null;
}

function screenChartCount(bars, tf, interval, asOf = null) {
  if (isIntradayTimeframe(interval)) {
    const perSession = INTRADAY_BARS_PER_SESSION[interval] || 78;
    return Math.min(bars.length, perSession * intradaySessions(tf));
  }
  const rangeBars = interval === "weekly"
    ? { "1D": 1, "5D": 1, "1M": 4, "3M": 13, "6M": 26, "1Y": 52, "5Y": 260 }
    : { "1D": 1, "5D": 5, "1M": 21, "3M": 63, "6M": 126, "1Y": 252,
        "5Y": 1260 };
  const count = rangeBars[tf] ?? bars.length;
  const asOfBar = screenAsOfBar(bars, asOf, interval);
  if (!asOfBar) return count;
  const index = bars.findIndex((bar) => bar[0] === asOfBar);
  if (index < 0) return count;
  return Math.max(count, bars.length - index);
}

/** Fixed Renko brick size for the chart settings. */
function renkoBrickSize(bars, settings = {}) {
  const last = bars.length ? Number(bars[bars.length - 1][4]) : null;
  if (!Number.isFinite(last) || last <= 0) return { size: 0, label: "—" };
  const mode = settings.mode === "percent" || settings.mode === "absolute"
    ? settings.mode : "atr";
  if (mode === "percent") {
    const pct = Number(settings.value) > 0 ? Number(settings.value) : 1;
    return { size: Math.max(0.0001, last * pct / 100), label: `${pct}%` };
  }
  if (mode === "absolute") {
    const value = Number(settings.value) > 0 ? Number(settings.value)
      : Math.max(0.01, last * 0.01);
    return { size: Math.max(0.0001, value), label: value.toFixed(2) };
  }
  const start = Math.max(1, bars.length - 14);
  let total = 0;
  let count = 0;
  for (let i = start; i < bars.length; i += 1) {
    const high = Number(bars[i][2]);
    const low = Number(bars[i][3]);
    const previous = Number(bars[i - 1][4]);
    if (![high, low, previous].every(Number.isFinite)) continue;
    total += Math.max(high - low, Math.abs(high - previous),
      Math.abs(low - previous));
    count += 1;
  }
  const atr = count ? total / count : Math.max(0.01, last * 0.01);
  return { size: Math.max(0.0001, atr), label: `ATR14 ${atr.toFixed(2)}` };
}

/** Close-based Renko bricks as chart bar arrays with strictly increasing times. */
function renkoBars(bars, size) {
  if (!Number.isFinite(size) || size <= 0) return [];
  const out = [];
  let anchor = null;
  for (const bar of bars) {
    const close = Number(bar[4]);
    if (!Number.isFinite(close)) continue;
    const time = chartTimeSeconds(bar[0]);
    if (anchor === null) { anchor = close; continue; }
    let guard = 0;
    while (guard < 5000) {
      guard += 1;
      if (close >= anchor + size) {
        const open = anchor;
        anchor += size;
        out.push([time, open, anchor, open, anchor, anchor, 0]);
      } else if (close <= anchor - size) {
        const open = anchor;
        anchor -= size;
        out.push([time, open, open, anchor, anchor, anchor, 0]);
      } else break;
    }
  }
  for (let index = 1; index < out.length; index += 1) {
    if (out[index][0] <= out[index - 1][0]) {
      out[index][0] = out[index - 1][0] + 1;
    }
  }
  return out;
}

function renkoRangeStart(bars, tf, interval) {
  const count = screenChartCount(bars, tf, interval, null);
  const start = bars[Math.max(0, bars.length - count)];
  return start ? chartTimeSeconds(start[0]) : 0;
}

function formatAdvancedTime(value, interval) {
  if (isIntradayTimeframe(interval)) return intradayTimeLabel(value);
  const seconds = chartTimeSeconds(value);
  if (!seconds) return String(value || "");
  return new Date(seconds * 1000).toLocaleDateString([], {
    timeZone: "UTC", year: "numeric", month: "short", day: "2-digit",
  });
}

function formatCompactVolume(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  if (Math.abs(number) >= 1e9) return `${(number / 1e9).toFixed(2)}B`;
  if (Math.abs(number) >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
  if (Math.abs(number) >= 1e3) return `${(number / 1e3).toFixed(1)}K`;
  return String(Math.round(number));
}

function bindAdvancedLegend(chart, container, slice, symbol, interval, meta = {}) {
  if (!chart || !slice.length) return;
  const el = meta.legendEl || $("chart-modal-legend");
  if (!el) return;
  el.hidden = false;
  const barsByTime = new Map(slice.map((bar) => [String(bar[0]), bar]));
  const render = (time) => {
    const bar = time === undefined ? slice[slice.length - 1]
      : (barsByTime.get(String(time)) || null);
    if (!bar) return;
    const index = slice.indexOf(bar);
    const previous = index > 0 ? Number(slice[index - 1][4]) : null;
    const close = Number(bar[4]);
    const change = previous ? ((close / previous) - 1) * 100 : null;
    const direction = change == null ? ""
      : change >= 0 ? "up" : "down";
    el.innerHTML = `<b>${htmlEsc(symbol)}${sugarMark(symbol)}</b>`
      + `<span>${htmlEsc(formatAdvancedTime(bar[0], interval))}</span>`
      + `<span>O ${close == null ? "—" : Number(bar[1]).toFixed(2)}</span>`
      + `<span>H ${Number(bar[2]).toFixed(2)}</span>`
      + `<span>L ${Number(bar[3]).toFixed(2)}</span>`
      + `<span>C ${Number.isFinite(close) ? close.toFixed(2) : "—"}</span>`
      + (change == null ? ""
        : `<span class="${direction}">${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(2)}%</span>`)
      + (meta.isRenko ? "" : `<span>Vol ${formatCompactVolume(bar[6])}</span>`)
      + (meta.volumeSma ? `<span>Vol SMA30 ${
        formatCompactVolume(meta.volumeSma.get(String(bar[0])))}</span>` : "")
      + (meta.brickLabel ? `<span>Renko ${htmlEsc(meta.brickLabel)}</span>` : "");
  };
  render();
  chart.__setLegendTime = (time) => render(time);
  chart.subscribeCrosshairMove((param) => {
    if (!param || param.time === undefined) { render(); return; }
    render(param.time);
  });
}

function screenHighlightSet(slice, highlight, interval) {
  if (!highlight || (!highlight.latest && !(highlight.dates || []).length)) {
    return null;
  }
  const intraday = isIntradayTimeframe(interval);
  const asTime = (value) => {
    if (!intraday) return value;
    if (typeof value === "number") return value;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : value;
  };
  const visible = new Set(slice.map((bar) => bar[0]));
  const out = new Set();
  if (highlight.latest && slice.length) out.add(slice[slice.length - 1][0]);
  for (const date of highlight.dates || []) {
    const key = asTime(date);
    if (visible.has(key)) {
      out.add(key);
      continue;
    }
    if (interval !== "weekly") continue;
    // Weekly charts: map a daily date to the weekly bar ending on/after it.
    const bar = slice.find((item) => item[0] >= date);
    if (!bar) continue;
    const gap = Date.parse(bar[0]) - Date.parse(date);
    if (Number.isFinite(gap) && gap >= 0 && gap <= 10 * 86400000) {
      out.add(bar[0]);
    }
  }
  return out.size ? out : null;
}

function screenSeriesPoints(full, values, dateSet) {
  return full.map((bar, index) => {
    const value = values[index];
    return dateSet.has(bar[0]) && value != null
      ? { time: bar[0], value } : null;
  }).filter(Boolean);
}

/* Alert groups per indicator pane; mirrors ChartAlerts' alert paths. */
const PANE_ALERT_KEYS = {
  macd: ["macd.bull", "macd.bear", "macd.accel", "macd.decel",
    "macd.bullDiv", "macd.bearDiv"],
  lmacd: ["lmacd.histogramFlippedBullish", "lmacd.histogramFlippedBearish",
    "lmacd.signalHighPivot",
    "lmacd.signalLowPivot", "lmacd.macdHighPivot", "lmacd.macdLowPivot",
    "lmacd.seqHigherLows", "lmacd.bearDivergence", "lmacd.bullDivergence",
    "lmacd.antiActive", "lmacd.firstCrossRecent"],
  dss: ["dss.bull", "dss.bear", "dss.overbought", "dss.oversold"],
  rt: ["rt.buy", "rt.sell", "rt.pullback", "rt.extreme"],
  efvr: ["efvr.priceRange", "efvr.narrowRange", "efvr.scoreCross", "efvr.hold",
    "efvr.accumulation", "efvr.greatest", "efvr.greenDot", "efvr.redDot",
    "efvr.pocketPivot", "efvr.cvLow", "efvr.scoreSma"],
  zvr: ["zvr.dryOut", "zvr.light", "zvr.high", "zvr.extreme", "zvr.highDry",
    "zvr.highLight", "zvr.highVolumeWindow", "zvr.dryOutInARow"],
  ttm: ["ttm.sqzActive", "ttm.high", "ttm.mid", "ttm.low", "ttm.started",
    "ttm.fired", "ttm.active", "ttm.aClass", "ttm.bullishMomentumThenSqueeze",
    "ttm.bearishMomentumThenSqueeze", "ttm.bullishMomentumSqueezeFired",
    "ttm.bearishMomentumSqueezeFired", "ttm.bullishDivergence",
    "ttm.bearishDivergence"],
  kst: ["kst.crossAboveSignal", "kst.crossBelowSignal", "kst.crossAboveZero",
    "kst.crossBelowZero", "kst.histPosAccelerating",
    "kst.histPosDecelerating", "kst.histNegAccelerating",
    "kst.histNegDecelerating", "kst.pivotHigh", "kst.pivotLow", "kst.any"],
  atrPullback: ["atr.crawl", "atr.almostCrawl", "atr.pullback", "atr.any"],
};
const PANE_ALERT_CACHE = new Map();
// Alert states for ZVR/CMF/EFFvR are rebuilt from a prefix per bar. Cap very
// wide ranges so enabling the toggle on an ALL chart never blocks the UI.
const PANE_ALERT_MAX_BARS = 1000;

/** Alert bar times for one indicator pane, warmed by 90 bars of history. */
function paneAlertTimes(symbol, interval, bars, paneKey, slice) {
  const keys = PANE_ALERT_KEYS[paneKey];
  if (!keys || !bars?.length || !window.ChartAlerts?.alertMaskDates) return null;
  const startTime = slice?.[0]?.[0];
  let startIndex = 0;
  if (startTime != null) {
    const found = bars.findIndex(
      (bar) => String(bar[0]) === String(startTime));
    if (found >= 0) startIndex = found;
  }
  const from = Math.max(0, startIndex - 90);
  const begin = Math.max(from, bars.length - PANE_ALERT_MAX_BARS);
  const windowBars = bars.slice(begin);
  if (windowBars.length < 90) return null;
  const key = `${symbol}:${interval}:${paneKey}:${begin}:${bars.length}:${
    SCREEN.barsGeneration || 0}`;
  if (PANE_ALERT_CACHE.has(key)) return PANE_ALERT_CACHE.get(key);
  const adapted = windowBars.map((bar) => ({
    d: bar[0], o: bar[1], h: bar[2], l: bar[3], c: bar[4], v: bar[6],
  }));
  let times = [];
  try {
    times = window.ChartAlerts.alertMaskDates(adapted, keys) || [];
  } catch { /* alerts are decoration; never break the chart */ }
  PANE_ALERT_CACHE.set(key, times);
  if (PANE_ALERT_CACHE.size > 200) {
    PANE_ALERT_CACHE.delete(PANE_ALERT_CACHE.keys().next().value);
  }
  return times;
}

/** RAVI-style full-pane background shading for alert bars. */
function paneAlertPrimitive(times, color) {
  let chart = null;
  const renderer = {
    draw(target) {
      if (!chart || !times.length) return;
      const spacing = chart.timeScale().options().barSpacing || 6;
      const half = Math.max(1, spacing / 2);
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        context.fillStyle = color;
        for (const time of times) {
          const x = chart.timeScale().timeToCoordinate(time);
          if (x == null) continue;
          context.fillRect(x - half, 0, half * 2, mediaSize.height);
        }
        context.restore();
      });
    },
  };
  const view = { zOrder: () => "bottom", renderer: () => renderer };
  return {
    attached(param) { chart = param.chart; },
    detached() { chart = null; },
    updateAllViews() {},
    paneViews() { return [view]; },
  };
}

function attachPaneAlerts(series, times, light = false) {
  if (!series || !times?.length
      || typeof series.attachPrimitive !== "function") return;
  series.attachPrimitive(paneAlertPrimitive(times,
    light ? "rgba(217,119,6,0.08)" : "rgba(245,158,11,0.10)"));
}

function lindaDotMarkers(bars, values, dates, colors, high = 70, low = 30) {
  const markers = [];
  for (let index = 0; index < bars.length; index += 1) {
    const time = bars[index]?.[0];
    if (!time || !dates.has(time)) continue;
    const value = values[index];
    if (value == null || !Number.isFinite(value)) continue;
    const text = String(Math.round(value));
    if (value > high) {
      markers.push({
        time, position: "aboveBar", shape: "circle",
        color: colors.up, text, size: 1,
      });
    } else if (value < low) {
      markers.push({
        time, position: "belowBar", shape: "circle",
        color: colors.down, text, size: 1,
      });
    }
  }
  return markers;
}

function lindaDotsPrimitive(bars, markers) {
  const byTime = new Map(bars.map((bar) => [bar[0], bar]));
  let chart = null;
  let series = null;
  const renderer = {
    draw(target) {
      if (!chart || !series) return;
      const plotWidth = chart.timeScale().width();
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        context.font = "10px ui-monospace, monospace";
        context.textAlign = "center";
        context.textBaseline = "middle";
        for (const marker of markers) {
          const bar = byTime.get(marker.time);
          if (!bar) continue;
          const x = chart.timeScale().timeToCoordinate(marker.time);
          if (x == null || x < 0 || x > plotWidth) continue;
          const above = marker.position === "aboveBar";
          const anchor = series.priceToCoordinate(above ? bar[2] : bar[3]);
          if (anchor == null) continue;
          const dotY = above ? anchor - 8 : anchor + 8;
          const textY = above ? dotY - 9 : dotY + 9;
          if (dotY < 0 || dotY > mediaSize.height
              || textY < 0 || textY > mediaSize.height) continue;
          context.beginPath();
          context.arc(x, dotY, 2.5, 0, Math.PI * 2);
          context.fillStyle = marker.color;
          context.fill();
          context.fillStyle = marker.color;
          context.fillText(marker.text, x, textY);
        }
        context.restore();
      });
    },
  };
  const view = { zOrder: () => "top", renderer: () => renderer };
  const views = [view];
  return {
    attached(param) { chart = param.chart; series = param.series; },
    detached() { chart = null; series = null; },
    updateAllViews() {},
    paneViews() { return views; },
  };
}

function screenAdr(full, period) {
  if (full.length < period) return null;
  let sum = 0;
  for (const bar of full.slice(-period)) {
    const high = bar[2];
    const low = bar[3];
    if (!Number.isFinite(high) || !Number.isFinite(low)
        || low <= 0 || high < low) return null;
    sum += 100 * (high - low) / low;
  }
  return sum / period;
}

function screenCatr(full, period = 14) {
  // Mirror formula.py's Wilder ATR: seed at index `period` from TR[1..period].
  if (full.length <= period + 1) return null;
  const tr = full.map((bar, index) => {
    const high = bar[2];
    const low = bar[3];
    if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
    const previous = index > 0 ? full[index - 1][4] : null;
    if (!Number.isFinite(previous)) return high - low;
    return Math.max(high - low, Math.abs(high - previous), Math.abs(low - previous));
  });
  let atr = null;
  for (let i = 1; i <= period; i += 1) {
    if (!Number.isFinite(tr[i])) return null;
    atr = (atr ?? 0) + tr[i];
  }
  atr /= period;
  for (let i = period + 1; i < full.length - 1; i += 1) {
    if (!Number.isFinite(tr[i])) continue;
    atr = (atr * (period - 1) + tr[i]) / period;
  }
  const previousClose = full[full.length - 2][4];
  const close = full[full.length - 1][4];
  if (!Number.isFinite(atr) || atr <= 0
      || !Number.isFinite(previousClose) || !Number.isFinite(close)) return null;
  return (close - previousClose) / atr;
}

function drawTtmPane(chart, paneIndex, bars, states, dates, theme = "dark",
                     alertTimes = null) {
  const L = window.LightweightCharts;
  const TTM = window.ChartTtm;
  if (!L || !TTM) return;
  const hist = chart.addSeries(L.HistogramSeries, {
    base: 0, priceLineVisible: false, lastValueVisible: false,
    priceFormat: { type: "price", precision: 2, minMove: 0.01 },
  }, paneIndex);
  hist.setData(bars.flatMap((bar, i) => {
    const value = states[i].momentum;
    return dates.has(bar[0]) && value !== null ? [{
      time: bar[0], value, color: TTM.ttmMomentumColor(i ? states[i - 1].momentum : null, value),
    }] : [];
  }));
  attachPaneAlerts(hist, alertTimes, theme === "light");
  const dotsByState = [0, 1, 2, 3].map((state) => {
    const dots = chart.addSeries(L.LineSeries, {
      color: TTM.ttmSqueezeColor(state, theme), lineVisible: false,
      pointMarkersVisible: true, pointMarkersRadius: TTM.ttmDotRadius(6),
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    }, paneIndex);
    dots.setData(bars.flatMap((bar, i) => dates.has(bar[0]) && states[i].squeeze === state
      ? [{ time: bar[0], value: 0 }] : []));
    return dots;
  });
  const timeScale = chart.timeScale();
  const sizeDots = () => {
    const radius = TTM.ttmDotRadius(timeScale.options().barSpacing);
    for (const dots of dotsByState) dots.applyOptions({ pointMarkersRadius: radius });
  };
  timeScale.subscribeVisibleLogicalRangeChange(sizeDots);
  sizeDots();
}

function drawRaviPane(chart, paneIndex, bars, states, dates, colors, palette, light = false) {
  const L = window.LightweightCharts;
  const RAVI = window.ChartRavi;
  if (!L || !RAVI) return;
  const alerts = typeof RAVI.raviAlertSeries === "function"
    ? RAVI.raviAlertSeries(states)
    : states.map(() => ({ active: false }));
  const series = chart.addCustomSeries(RAVI.createRaviSeries(), {
    color: colors.macdLine,
    backgroundUp: palette.withAlpha(colors.up, 0.05),
    backgroundDown: palette.withAlpha(colors.down, 0.05),
    alertBackground: light
      ? "rgba(217,119,6,0.08)" : "rgba(245,158,11,0.10)",
    lineWidth: 3,
    priceLineVisible: false,
    lastValueVisible: false,
    priceFormat: { type: "price", precision: 2, minMove: 0.01 },
  }, paneIndex);
  series.setData(bars.flatMap((bar, i) => {
    if (!dates.has(bar[0])) return [];
    const state = states[i];
    return [{
      time: bar[0],
      value: state.ravi == null ? undefined : state.ravi,
      color: state.gradientColor,
      posState: state.posState,
      alert: alerts[i].active,
    }];
  }));
  series.createPriceLine({
    price: 0, color: colors.zeroLine, lineWidth: 1,
    lineStyle: L.LineStyle.Solid, axisLabelVisible: false,
  });
  const addLine = (key, color) => {
    const line = chart.addSeries(L.LineSeries, {
      color, lineWidth: 2, priceLineVisible: false,
      lastValueVisible: false, crosshairMarkerVisible: false,
    }, paneIndex);
    line.setData(bars.flatMap((bar, i) => (
      dates.has(bar[0]) && states[i][key] != null
        ? [{ time: bar[0], value: states[i][key] }] : []
    )));
  };
  addLine("basis", colors.macdLine);
  addLine("upper", colors.down);
  addLine("lower", colors.up);

  const hmaLine = chart.addSeries(L.LineSeries, {
    color: light ? "rgba(15,23,42,0.55)" : "rgba(255,255,255,0.55)",
    lineWidth: 2, priceLineVisible: false,
    lastValueVisible: false, crosshairMarkerVisible: false,
  }, paneIndex);
  hmaLine.setData(bars.flatMap((bar, i) => (
    dates.has(bar[0]) && states[i].hma != null
      ? [{ time: bar[0], value: states[i].hma }] : []
  )));
  const pivots = [];
  for (let i = 0; i < bars.length; i += 1) {
    if (!dates.has(bars[i][0])) continue;
    if (states[i].hmaPivotHigh != null) {
      pivots.push({
        time: bars[i][0], position: "atPriceMiddle", shape: "arrowDown",
        color: colors.down, size: 0.5, price: states[i].hmaPivotHigh, text: "",
      });
    }
    if (states[i].hmaPivotLow != null) {
      pivots.push({
        time: bars[i][0], position: "atPriceMiddle", shape: "arrowUp",
        color: colors.up, size: 0.5, price: states[i].hmaPivotLow, text: "",
      });
    }
  }
  pivots.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  if (pivots.length && typeof L.createSeriesMarkers === "function") {
    L.createSeriesMarkers(hmaLine, pivots);
  }
}

/**
 * Draw a dashed connector between the two histogram extremes of every
 * confirmed divergence, plus one dot per endpoint. Dots are grouped by
 * direction because lightweight-charts 5.0.9 drops per-point colors.
 */
/**
 * Divergence detection bars: the confirmation bar (the extreme) and the
 * one-bar alert hold. Crossovers and acceleration transitions are not shaded.
 */
function macdEventHighlights(values, bars, dates) {
  const hits = new Map();
  for (const event of values.divergences || []) {
    const base = event.kind === "bull" ? "divBull" : "divBear";
    for (let index = event.confirmIndex; index <= event.confirmIndex + 1; index += 1) {
      const bar = bars[index];
      if (!bar || !dates.has(bar[0])) continue;
      hits.set(bar[0], {
        kind: index === event.confirmIndex ? base : `${base}Hold`,
      });
    }
  }
  const out = [];
  for (const bar of bars) {
    const hit = hits.get(bar[0]);
    if (hit) out.push({ time: bar[0], kind: hit.kind });
  }
  return out;
}

function macdEventColor(kind, colors, palette) {
  if (kind === "divBull") return palette.withAlpha(colors.up, 0.20);
  if (kind === "divBullHold") return palette.withAlpha(colors.up, 0.10);
  if (kind === "divBear") return palette.withAlpha(colors.down, 0.20);
  return palette.withAlpha(colors.down, 0.10);
}

/** Translucent background bands behind the MACD histogram/lines. */
function drawMacdEventBands(chart, paneIndex, bars, values, dates,
                            colors, palette, L) {
  const events = macdEventHighlights(values, bars, dates);
  if (!events.length) return;
  const numbers = [];
  for (const series of [values.macd, values.signal, values.hist]) {
    for (const value of series || []) {
      if (value != null && Number.isFinite(value)) numbers.push(value);
    }
  }
  if (!numbers.length) return;
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  const padding = Math.max((max - min) * 0.15, 1e-6);
  const base = min - padding;
  const top = max + padding;
  const band = chart.addSeries(L.HistogramSeries, {
    base, priceLineVisible: false, lastValueVisible: false,
    autoscaleInfoProvider: () => null,
  }, paneIndex);
  band.setData(events.map((event) => ({
    time: event.time,
    value: top,
    color: macdEventColor(event.kind, colors, palette),
  })));
}

function drawMacdDivergences(chart, paneIndex, events, dates, colors, L) {
  if (!events || !events.length) return;
  const visible = events.filter((event) => (
    dates.has(event.from.d) && dates.has(event.to.d)));
  const dots = { bull: new Map(), bear: new Map() };
  for (const event of visible) {
    const color = event.kind === "bull" ? colors.up : colors.down;
    const connector = chart.addSeries(L.LineSeries, {
      color, lineWidth: 1, lineStyle: L.LineStyle.Dashed,
      priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerVisible: false,
    }, paneIndex);
    connector.setData([
      { time: event.from.d, value: event.from.v },
      { time: event.to.d, value: event.to.v },
    ]);
    const bucket = dots[event.kind];
    for (const point of [event.from, event.to]) {
      bucket.set(point.d, { time: point.d, value: point.v });
    }
  }
  for (const kind of ["bull", "bear"]) {
    const points = [...dots[kind].values()]
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));
    if (!points.length) continue;
    const series = chart.addSeries(L.LineSeries, {
      color: kind === "bull" ? colors.up : colors.down,
      lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 3.2,
      priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerVisible: false,
    }, paneIndex);
    series.setData(points);
  }
}

/** Normalize a live stream bar into the chart's [time, o, h, l, c, a, v] row. */
function liveBarRow(bar) {
  if (!Array.isArray(bar) || bar.length < 5) return null;
  let time = bar[0];
  if (typeof time === "string") {
    const parsed = Date.parse(time);
    if (Number.isNaN(parsed)) return null;
    time = Math.floor(parsed / 1000);
  } else {
    time = Math.floor(Number(time));
  }
  const open = Number(bar[1]), high = Number(bar[2]), low = Number(bar[3]);
  const close = Number(bar[4]), volume = Number(bar[6] ?? 0);
  if (![time, open, high, low, close, volume].every(Number.isFinite)) return null;
  return [time, open, high, low, close, close, volume];
}

async function drawSymbolChart(container, symbol,
                               interval = SCREEN.interval, tf = SCREEN.tf,
                               indicators = SCREEN.chartIndicators,
                               options = {}) {
  if (!symbol || !window.LightweightCharts || !window.ChartIndicators) return null;
  const generation = SCREEN.barsGeneration;
  const intradayChart = isIntradayTimeframe(interval);
  const sessions = intradayChart ? intradayChartSessions(interval, tf) : 0;
  const advanced = Boolean(options.advanced);
  const isRenko = options.chartType === "renko";
  const showVolume = Boolean(options.volume) && !isRenko;
  const barsLimit = Number(options.limit) || 0;
  let bars = options.bars || [];
  const barsPromise = bars.length
    ? Promise.resolve(bars)
    : screenBars(symbol, interval, sessions, barsLimit);
  // Start independent loads before awaiting the price bars. Daily metrics are
  // needed for intraday charts, and the RS pane needs SPY, so request both in
  // parallel with the symbol's own history.
  const dailyPromise = options.skipDailyMetrics
    ? Promise.resolve(null)
    : (interval === "daily" ? barsPromise
      : screenBars(symbol, "daily").catch(() => []));
  let highlightSource = options.highlightPromise;
  if (!highlightSource) {
    try {
      highlightSource = options.highlightLoader
        ? options.highlightLoader()
        : (isRenko ? null : options.highlight);
    } catch {
      highlightSource = null;
    }
  }
  const highlightPromise = Promise.resolve(highlightSource).catch(() => null);
  const rsPromise = indicators.rs && !isRenko
    ? screenBars("SPY", interval, sessions).catch(() => [])
    : Promise.resolve([]);
  try {
    bars = await barsPromise;
  } catch (e) {
    if (e?.stale) return null;
    container.innerHTML = `<p class="empty">${htmlEsc(e.message || e)}</p>`;
    return null;
  }
  if (generation !== SCREEN.barsGeneration) return null;
  if (!bars.length) {
    container.innerHTML = "<p class='empty'>no bars</p>";
    return null;
  }
  const sourceBars = bars;
  let brickLabel = "";
  if (isRenko) {
    const brick = renkoBrickSize(sourceBars, options.renko || {});
    brickLabel = brick.label;
    bars = renkoBars(sourceBars, brick.size);
    if (!bars.length) {
      container.innerHTML = "<p class='empty'>no Renko bricks for this range</p>";
      return null;
    }
  }
  const L = window.LightweightCharts;
  let slice;
  if (isRenko) {
    const start = renkoRangeStart(sourceBars, tf, interval);
    slice = bars.filter((bar) => Number(bar[0]) >= start);
    if (!slice.length) slice = bars.slice(-80);
  } else {
    const count = screenChartCount(bars, tf, interval, options.asOf);
    slice = bars.slice(-count);
  }
  const asOfDate = isRenko ? null : screenAsOfBar(slice, options.asOf, interval);
  const dates = new Set(slice.map((bar) => bar[0]));
  const closes = bars.map((bar) => bar[4]);
  const opens = bars.map((bar) => bar[1]);
  const highs = bars.map((bar) => bar[2]);
  const lows = bars.map((bar) => bar[3]);
  const volumes = bars.map((bar) => bar[6]);
  const CI = window.ChartIndicators;
  const P = normalizeIndicatorParams(options.indicatorParams);
  const chartViz = isRenko ? "off" : (options.chartViz || "off");
  const avwapAnchor = options.avwapAnchor || SCREEN.avwapAnchor;

  const [dailyBars, spyBars, highlightResult] = await Promise.all([
    dailyPromise, rsPromise, highlightPromise,
  ]);
  if (generation !== SCREEN.barsGeneration) return null;
  const card = container.closest?.(".screen-chart-card");
  const metrics = options.metrics || {};
  if (!options.skipDailyMetrics) {
    let adr = null;
    let catr = null;
    try {
      // ADR and CATR are daily, even when the chart shows weekly candles.
      adr = screenAdr(dailyBars || [], SCREEN_ADR_PERIOD);
      catr = screenCatr(dailyBars || [], 14);
    } catch {
      /* metrics stay unavailable */
    }
    const adrChip = metrics.adr
      || card?.querySelector("[data-screen-adr]")
      || (options.active ? $("chart-modal-adr") : null);
    if (adrChip) {
      adrChip.textContent = `ADR: ${adr == null ? "—" : `${adr.toFixed(1)}%`}`;
      adrChip.classList.toggle("low", adr != null && adr < 3);
    }
    const catrChip = metrics.catr
      || card?.querySelector("[data-screen-catr]")
      || (options.active ? $("chart-modal-catr") : null);
    if (catrChip) {
      catrChip.textContent = `CATR: ${catr == null ? "—" : catr.toFixed(1)}`;
    }
  }
  const highlight = isRenko ? null : highlightResult;

  let panes = [];
  if (indicators.zvr && !isRenko) {
    const values = CI.zvr(volumes, P.zvr?.lookback ?? 30);
    if (values.some((value) => value != null)) panes.push({ key: "zvr", values });
  }
  if (indicators.efvr && !isRenko) {
    const efvr = P.efvr || {};
    panes.push({
      key: "efvr",
      values: CI.efvrSeries(
        bars.map((bar) => bar[1]), highs, lows, closes, volumes,
        efvr.volLength ?? 20, efvr.atrLength ?? 14,
        efvr.bandLength ?? 20),
    });
  }
  if (indicators.macd) {
    const macd = P.macd || {};
    const values = CI.macd(closes, macd.fast ?? 12, macd.slow ?? 26,
      macd.signal ?? 9);
    values.divergences = CI.macdDivergences(
      highs, lows, closes, bars.map((bar) => bar[0]), {
        fast: macd.fast ?? 12, slow: macd.slow ?? 26,
        signal: macd.signal ?? 9,
      });
    panes.push({ key: "macd", values });
  }
  if (indicators.lmacd) {
    const lmacd = P.lmacd || {};
    panes.push({ key: "lmacd", values: CI.lindaMacd(closes, lmacd) });
  }
  if (indicators.dss) {
    panes.push({ key: "dss", values: CI.dss(closes, highs, lows) });
  }
  if (indicators.stoch) {
    const stoch = P.stoch || {};
    panes.push({
      key: "stoch",
      values: CI.stochasticOscillator(closes, highs, lows,
        stoch.kPeriod ?? 14, stoch.kSmooth ?? 3, stoch.dSmooth ?? 3),
    });
  }
  if (indicators.rt) {
    panes.push({ key: "rt", values: CI.relativeTimingCore(closes, highs, lows) });
  }
  if (indicators.ttm && window.ChartTtm) {
    panes.push({
      key: "ttm",
      values: window.ChartTtm.ttmSqueeze(closes, highs, lows, P.ttm || {}),
    });
  }
  if (indicators.ravi && window.ChartRavi) {
    panes.push({
      key: "ravi",
      values: window.ChartRavi.raviIndicator(closes, highs, lows),
    });
  }
  if (indicators.rsiRoc) {
    const rsiRoc = P.rsiRoc || {};
    panes.push({
      key: "rsiRoc",
      values: CI.rsi(CI.roc(closes, rsiRoc.rocLength ?? 1),
        rsiRoc.rsiPeriod ?? 3),
    });
  }
  if (indicators.rsi2) {
    panes.push({ key: "rsi2", values: CI.rsi(closes, 2) });
  }
  if (indicators.rs && !isRenko) {
    try {
      if (spyBars.length) {
        const values = CI.relativeStrengthLine(bars, spyBars, slice[0][0]);
        if (values.some((value) => value != null)) {
          panes.push({ key: "rs", values });
        }
      }
    } catch {
      /* RS pane unavailable */
    }
  }

  if (indicators.atrPullback) {
    panes.push({
      key: "atrPullback",
      values: CI.atrPullbackSeries(closes, highs, lows),
    });
  }
  if (indicators.kst) {
    panes.push({ key: "kst", values: CI.kstSeries(closes) });
  }
  const breadthRows = options.breadth || [];
  if (breadthRows.length) {
    const visibleBreadth = new Map();
    let maxStrong = 0;
    let maxWeak = 0;
    for (const row of breadthRows) {
      if (!dates.has(row.d)) continue;
      const strong = Number(row.strong) || 0;
      const weak = Number(row.weak) || 0;
      if (!strong && !weak) continue;
      visibleBreadth.set(row.d, { strong, weak });
      maxStrong = Math.max(maxStrong, strong);
      maxWeak = Math.max(maxWeak, weak);
    }
    if (visibleBreadth.size) {
      panes.push({
        key: "rsiRocBreadth", values: visibleBreadth, maxStrong, maxWeak,
      });
    }
  }
  const ep9DailyRows = options.ep9Daily || [];
  if (ep9DailyRows.length) {
    const visibleEp9 = new Map();
    let maxBull = 0;
    let maxBear = 0;
    for (const row of ep9DailyRows) {
      if (!dates.has(row.d)) continue;
      const bull = Number(row.ep9Bull) || 0;
      const bear = Number(row.ep9Bear) || 0;
      if (!bull && !bear) continue;
      visibleEp9.set(row.d, { bull, bear });
      maxBull = Math.max(maxBull, bull);
      maxBear = Math.max(maxBear, bear);
    }
    if (visibleEp9.size) {
      panes.push({
        key: "ep9Daily", values: visibleEp9, maxBull, maxBear,
      });
    }
  }

  const theme = currentTheme();
  const light = theme === "light";
  const palette = window.ScreenerChartColors;
  const colors = palette.chartColors(theme);
  let camData = null;
  if (chartViz === "cammotrader" && window.ChartCammotrader) {
    camData = window.ChartCammotrader.cammotraderSeries(
      bars.map((bar) => ({
        d: String(bar[0]), o: bar[1], h: bar[2], l: bar[3],
        c: bar[4], a: bar[5] ?? bar[4], v: bar[6] ?? 0,
      })), P.cammotrader || {});
  }
  const guppy = !isRenko && indicators.guppy && chartViz === "off";
  const highlightDates = screenHighlightSet(slice, highlight, interval);
  let highlightBand = null;
  if (!isRenko && (highlightDates || asOfDate)) {
    const lows = slice.map((bar) => bar[3]).filter((value) => Number.isFinite(value));
    const highs = slice.map((bar) => bar[2]).filter((value) => Number.isFinite(value));
    if (lows.length && highs.length) {
      const minLow = Math.min(...lows);
      const maxHigh = Math.max(...highs);
      const range = Math.max(maxHigh - minLow, 1e-6);
      highlightBand = {
        base: minLow - range * 0.25,
        top: maxHigh + range * 0.25,
      };
    }
  }
  if (generation !== SCREEN.barsGeneration) return null;
  const height = options.height || (
    (options.priceHeight || 380) + panes.length * (options.paneHeight || 92)
    + (showVolume ? 70 : 0));
  if (options.advanced) container.style.height = "";
  else container.style.height = `${height}px`;
  const chart = L.createChart(container, {
    layout: { background: { color: light ? "#ffffff" : "#161b22" },
      textColor: colors.text },
    grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
    rightPriceScale: { borderColor: colors.border },
    timeScale: {
      borderColor: colors.border,
      ...(intradayChart || isRenko
        ? { timeVisible: isRenko ? intradayChart : true,
            secondsVisible: false, rightOffset: 2 }
        : {}),
    },
    ...(isRenko
      ? { localization: { timeFormatter: (time) => formatAdvancedTime(time, interval) } }
      : intradayChart
        ? { localization: { timeFormatter: intradayTimeLabel } }
        : {}),
    crosshair: { mode: L.CrosshairMode.Normal },
    autoSize: true,
  });
  if (advanced) {
    // The enlarged workspace keeps the crosshair lines and legend readout, but
    // suppresses the hover marker dots that lightweight-charts draws on every
    // line series. Real point markers (TTM/divergence dots) stay untouched.
    const addSeries = chart.addSeries.bind(chart);
    chart.addSeries = (kind, seriesOptions, paneIndex) => {
      const next = kind === L.LineSeries
        || (L.AreaSeries && kind === L.AreaSeries)
        ? { ...(seriesOptions || {}), crosshairMarkerVisible: false }
        : seriesOptions;
      return addSeries(kind, next, paneIndex);
    };
  }
  if (highlightBand) {
    if (highlightDates) {
      const band = chart.addSeries(L.HistogramSeries, {
        base: highlightBand.base, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: () => null,
      });
      band.setData(slice
        .filter((bar) => highlightDates.has(bar[0]))
        .map((bar) => ({
          time: bar[0], value: highlightBand.top,
          color: light ? "rgba(37,99,235,0.10)" : "rgba(77,163,255,0.13)",
        })));
    }
    if (asOfDate) {
      const marker = chart.addSeries(L.HistogramSeries, {
        base: highlightBand.base, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: () => null,
      });
      marker.setData([{
        time: asOfDate, value: highlightBand.top,
        color: light ? "rgba(245,158,11,0.18)" : "rgba(251,191,36,0.20)",
      }]);
    }
  }
  const candle = chart.addSeries(L.CandlestickSeries, {
    upColor: colors.up, downColor: colors.down,
    borderVisible: chartViz !== "off",
    wickUpColor: colors.up, wickDownColor: colors.down,
    priceLineVisible: false, lastValueVisible: false,
    visible: !guppy,
  });
  candle.setData(slice.map(([date, open, high, low, close]) => ({
    time: date, open, high, low, close,
  })));
  if (options.lindaDots && !isRenko) {
    const linda = lindaDotMarkers(
      bars, CI.rsi(CI.roc(closes, 1), 3), dates, colors);
    if (linda.length) {
      if (typeof candle.attachPrimitive === "function") {
        candle.attachPrimitive(lindaDotsPrimitive(bars, linda));
      } else if (typeof L.createSeriesMarkers === "function") {
        L.createSeriesMarkers(candle, linda);
      }
    }
  }
  const vizChip = metrics.viz
    || (container.closest?.(".screen-chart-card")
      ?.querySelector("[data-screen-viz]"))
    || (options.active ? $("chart-modal-viz") : null)
    || (container.closest?.("#stock-detail-body") ? $("stock-detail-viz") : null);
  if (vizChip) {
    if (chartViz === "off") {
      // A deliberately plain pane (e.g. the Daily side of a Cammo card)
      // must not clear the card-level badge owned by the LTF pane.
      if (container.dataset.screenChartViz !== "off") {
        vizChip.hidden = true;
        vizChip.textContent = "";
      }
    }
  }

  const liveOverlays = [];
  if (indicators.avwap && !isRenko) {
    const av = CI.avwapSeries(
      bars.map((bar) => bar[1]), highs, lows, closes, volumes,
      bars.map((bar) => bar[0]), avwapAnchor);
    for (const [key, values, color, width] of [
      ["center", av.center, "#f59e0b", 2],
      ["upper", av.upper, "rgba(245,158,11,.55)", 1],
      ["lower", av.lower, "rgba(245,158,11,.55)", 1],
    ]) {
      const line = chart.addSeries(L.LineSeries, {
        color, lineWidth: width, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
      });
      line.setData(screenSeriesPoints(bars, values, dates));
      liveOverlays.push({ series: line, kind: "avwap", key });
    }
  }

  if (guppy) {
    const guppyColors = ["#22c55e", "#4ade80", "#a3e635", "#facc15", "#fbbf24", "#fb923c",
      "#38bdf8", "#60a5fa", "#818cf8", "#a78bfa", "#c084fc", "#e879f9"];
    [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].forEach((period, index) => {
      // Compute on full history so long EMAs still render on short windows
      // (e.g. a 1Y weekly chart is only 52 bars).
      const points = screenEma(bars, period)
        .filter((point) => dates.has(point.time));
      if (!points.length) return;
      const series = chart.addSeries(L.LineSeries, {
        color: palette.overlayColor(`guppy-${period}`, guppyColors[index], theme), lineWidth: 1,
        lastValueVisible: false, priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      series.setData(points);
      liveOverlays.push({ series, kind: "ema", period });
    });
  } else if (chartViz !== "cammotrader") {
    for (const [period, color] of [[10, "rgba(242,181,68,0.6)"],
      [21, "rgba(91,140,255,0.6)"], [55, "rgba(168,85,247,0.6)"]]) {
      const points = screenDefaultMa(bars, period, interval)
        .filter((point) => dates.has(point.time));
      if (!points.length) continue;
      const average = chart.addSeries(L.LineSeries, {
        color: palette.overlayColor(`ma${period}`, color, theme),
        lineWidth: 1, lastValueVisible: false, priceLineVisible: false,
      });
      average.setData(points);
      liveOverlays.push({ series: average, kind: "ma", period });
    }
  }

  if (chartViz === "cammotrader" && camData) {
    const addCamLine = (values, color, width) => {
      const points = screenSeriesPoints(bars, values, dates);
      if (!points.length) return null;
      const line = chart.addSeries(L.LineSeries, {
        color, lineWidth: width, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
      });
      line.setData(points);
      return line;
    };
    // One slow ATR trail line, coloured by the current sticky state: green in
    // a sticky BUY state and red in a sticky SELL state (before the first
    // alert it follows the fast/slow trail side).
    const trailSide = window.ChartCammotrader.cammotraderTrailSide?.(camData);
    if (trailSide) {
      chart.__cammoTrail = addCamLine(camData.slowTrail,
        trailSide === "green" ? colors.cammoTrailUp : colors.cammoTrailDown,
        2);
      chart.__cammoTrailSide = trailSide;
    }
    chart.__cammoEma = addCamLine(camData.ema, colors.cammoEma, 1);
    chart.__cammoSma = addCamLine(camData.sma, colors.cammoSma, 1);
    if (options.cammoTrendline?.start && options.cammoTrendline?.end
        && options.cammoTrendline.start.time
          !== options.cammoTrendline.end.time) {
      const trend = chart.addSeries(L.LineSeries, {
        color: "#f59e0b", lineWidth: 1.5, lineStyle: 2,
        priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      trend.setData([
        { time: options.cammoTrendline.start.time,
          value: options.cammoTrendline.start.price },
        { time: options.cammoTrendline.end.time,
          value: options.cammoTrendline.end.price },
      ]);
    }
    if (typeof L.createSeriesMarkers === "function") {
      const events = [];
      for (let index = 0; index < bars.length; index += 1) {
        if (!dates.has(bars[index][0])) continue;
        if (camData.buy[index]) {
          events.push({
            time: bars[index][0], position: "belowBar", shape: "arrowUp",
            color: colors.cammoGreen, text: "BUY",
          });
        }
        if (camData.sell[index]) {
          events.push({
            time: bars[index][0], position: "aboveBar", shape: "arrowDown",
            color: colors.cammoRed, text: "SELL",
          });
        }
      }
      if (options.cammoEntry?.time != null
          && dates.has(options.cammoEntry.time)) {
        events.push({
          time: options.cammoEntry.time, position: "belowBar",
          shape: "arrowUp", color: "#facc15", text: "ENTRY",
        });
      }
      if (events.length) L.createSeriesMarkers(candle, events);
    }
  }

  const paneBase = showVolume ? 2 : 1;
  let volumeSmaByTime = null;
  let volumeSeriesRef = null;
  let volumeSmaLineRef = null;
  if (showVolume) {
    const volumeSeries = chart.addSeries(L.HistogramSeries, {
      priceFormat: { type: "volume" }, priceLineVisible: false,
      lastValueVisible: false,
    }, 1);
    volumeSeriesRef = volumeSeries;
    volumeSeries.setData(slice.map(([date, open, , , close, , volume]) => ({
      time: date,
      value: Number(volume) || 0,
      color: Number(close) >= Number(open)
        ? palette.withAlpha(colors.up, 0.55)
        : palette.withAlpha(colors.down, 0.55),
    })));
    // 30-bar SMA of volume, drawn over the histogram in the same pane.
    volumeSmaByTime = new Map();
    const volumeSmaPoints = [];
    const volumeSma = CI.sma(volumes, 30);
    for (let index = 0; index < bars.length; index += 1) {
      const value = volumeSma[index];
      if (value == null || !dates.has(bars[index][0])) continue;
      const time = bars[index][0];
      volumeSmaByTime.set(String(time), value);
      volumeSmaPoints.push({ time, value });
    }
    if (volumeSmaPoints.length) {
      const volumeSmaLine = chart.addSeries(L.LineSeries, {
        color: light ? "#b45309" : "#f0c36b",
        lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, priceFormat: { type: "volume" },
      }, 1);
      volumeSmaLineRef = volumeSmaLine;
      volumeSmaLine.setData(volumeSmaPoints);
    }
  }
  const alertDatesByPane = {};
  if (options.indicatorAlerts && !isRenko) {
    for (const pane of panes) {
      const times = paneAlertTimes(symbol, interval, bars, pane.key, slice);
      if (times?.length) alertDatesByPane[pane.key] = times;
    }
  }
  panes.forEach((pane, index) => {
    const paneIndex = index + paneBase;
    if (pane.key === "zvr") {
      const hist = chart.addSeries(L.HistogramSeries, {
        base: 0, priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      hist.setData(bars.map((bar, i) => {
        const value = pane.values[i];
        if (!dates.has(bar[0]) || value == null) return null;
        const category = CI.zvrCategory(value);
        return {
          time: bar[0], value,
          color: palette.zvrColor(category, colors),
        };
      }).filter(Boolean));
      attachPaneAlerts(hist, alertDatesByPane.zvr, light);
    } else if (pane.key === "efvr") {
      const visible = (values) => screenSeriesPoints(bars, values, dates);
      const points = [...visible(pane.values.score), ...visible(pane.values.upper),
        ...visible(pane.values.lower)].map((point) => point.value);
      const low = Math.min(...points);
      const high = Math.max(...points);
      const padding = Math.max(0.1, (high - low) * 0.1);
      const floor = low - padding;
      const ceiling = high + padding;
      const shade = chart.addSeries(L.HistogramSeries, {
        base: floor, priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      shade.setData(bars.map((bar, i) => {
        if (!dates.has(bar[0])) return null;
        if (pane.values.pocketPivot[i]) {
          return { time: bar[0], value: ceiling, color: "rgba(7,141,252,.25)" };
        }
        if (pane.values.accumulation[i]) {
          return { time: bar[0], value: ceiling, color: "rgba(234,179,8,.16)" };
        }
        return null;
      }).filter(Boolean));
      const score = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      score.setData(screenSeriesPoints(bars, pane.values.score, dates));
      attachPaneAlerts(score, alertDatesByPane.efvr, light);
      const mid = chart.addSeries(L.LineSeries, {
        color: "#0de76f", lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      mid.setData(screenSeriesPoints(bars, pane.values.mid, dates));
      for (const key of ["upper", "lower"]) {
        const band = chart.addSeries(L.LineSeries, {
          color: colors.border, lineWidth: 1, priceLineVisible: false,
          lastValueVisible: false,
        }, paneIndex);
        band.setData(screenSeriesPoints(bars, pane.values[key], dates));
      }
    } else if (pane.key === "atrPullback") {
      const atrLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
      }, paneIndex);
      atrLine.setData(screenSeriesPoints(bars, pane.values.atr, dates));
      attachPaneAlerts(atrLine, alertDatesByPane.atrPullback, light);
      for (const [values, color, width, dashed] of [
        [pane.values.average, palette.withAlpha(colors.text, 0.55), 1, false],
        [pane.values.upper, "rgba(91,140,255,0.55)", 1, false],
        [pane.values.lower, "rgba(91,140,255,0.55)", 1, false],
        [pane.values.crawlThreshold, "#f59e0b", 1, true],
        [pane.values.almostCrawlThreshold, "#22d3ee", 1, true],
      ]) {
        const line = chart.addSeries(L.LineSeries, {
          color, lineWidth: width, priceLineVisible: false,
          lastValueVisible: false, crosshairMarkerVisible: false,
          lineStyle: dashed ? L.LineStyle.Dashed : L.LineStyle.Solid,
        }, paneIndex);
        line.setData(screenSeriesPoints(bars, values, dates));
      }
      if (typeof L.createSeriesMarkers === "function") {
        const grouped = new Map();
        for (let i = 0; i < bars.length; i += 1) {
          if (!dates.has(bars[i][0])) continue;
          const kinds = grouped.get(bars[i][0]) || new Set();
          if (pane.values.crawl[i]) kinds.add("C");
          if (pane.values.almostCrawl[i]) kinds.add("A");
          if (pane.values.pullback[i]) kinds.add("P");
          if (kinds.size) grouped.set(bars[i][0], kinds);
        }
        const events = [...grouped].map(([time, kinds]) => {
          const pullback = kinds.has("P");
          return {
            time,
            position: pullback ? "belowBar" : "aboveBar",
            shape: pullback ? "square" : "circle",
            color: pullback ? "#34d399"
              : kinds.has("C") ? "#f59e0b" : "#22d3ee",
            text: [...kinds].join(""),
            size: 1,
          };
        });
        if (events.length) L.createSeriesMarkers(atrLine, events);
      }
    } else if (pane.key === "kst") {
      let hist = null;
      if (indicators.kstExtras) {
        hist = chart.addSeries(L.HistogramSeries, {
          base: 0, priceLineVisible: false, lastValueVisible: false,
          priceFormat: { type: "price", precision: 2, minMove: 0.01 },
        }, paneIndex);
        hist.setData(bars.map((bar, i) => {
          const value = pane.values.hist[i];
          if (!dates.has(bar[0]) || value == null) return null;
          const previous = i > 0 ? pane.values.hist[i - 1] : null;
          return { time: bar[0], value,
            color: palette.kstHistogramColor(previous, value, colors) };
        }).filter(Boolean));
      }
      const kstLine = chart.addSeries(L.LineSeries, {
        color: "#009688", lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      kstLine.setData(screenSeriesPoints(bars, pane.values.kst, dates));
      const signalLine = chart.addSeries(L.LineSeries, {
        color: "#F44336", lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      signalLine.setData(screenSeriesPoints(bars, pane.values.signal, dates));
      attachPaneAlerts(hist || kstLine, alertDatesByPane.kst, light);
      (hist || kstLine).createPriceLine({
        price: 0, color: colors.zeroLine, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: false,
      });
      if (indicators.kstExtras
          && typeof L.createSeriesMarkers === "function") {
        const pivots = [];
        for (let i = 2; i < bars.length; i += 1) {
          if (!dates.has(bars[i][0])) continue;
          if (pane.values.pivotHigh[i] != null) {
            pivots.push({ time: bars[i][0], position: "aboveBar",
              shape: "arrowDown", color: colors.down, size: 1 });
          }
          if (pane.values.pivotLow[i] != null) {
            pivots.push({ time: bars[i][0], position: "belowBar",
              shape: "arrowUp", color: colors.up, size: 1 });
          }
        }
        if (pivots.length) L.createSeriesMarkers(hist || kstLine, pivots);
      }
    } else if (pane.key === "macd") {
      // Event bands are created first so they render behind the histogram.
      drawMacdEventBands(
        chart, paneIndex, bars, pane.values, dates, colors, palette, L);
      const hist = chart.addSeries(L.HistogramSeries, {
        priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      hist.setData(bars.map((bar, i) => {
        const value = pane.values.hist[i];
        if (!dates.has(bar[0]) || value == null) return null;
        // Use the preceding full-history bar, including at the visible boundary.
        const previous = i > 0 ? pane.values.hist[i - 1] : null;
        return { time: bar[0], value,
          color: palette.macdHistogramColor(previous, value, colors) };
      }).filter(Boolean));
      attachPaneAlerts(hist, alertDatesByPane.macd, light);
      const macdLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      macdLine.setData(screenSeriesPoints(bars, pane.values.macd, dates));
      const signalLine = chart.addSeries(L.LineSeries, {
        color: colors.macdSignal, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      signalLine.setData(screenSeriesPoints(bars, pane.values.signal, dates));
      drawMacdDivergences(
        chart, paneIndex, pane.values.divergences, dates, colors, L);
    } else if (pane.key === "lmacd") {
      const hist = chart.addSeries(L.HistogramSeries, {
        priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      hist.setData(bars.map((bar, i) => {
        const value = pane.values.hist[i];
        if (!dates.has(bar[0]) || value == null) return null;
        const previous = i > 0 ? pane.values.hist[i - 1] : null;
        return { time: bar[0], value,
          color: palette.macdHistogramColor(previous, value, colors) };
      }).filter(Boolean));
      attachPaneAlerts(hist, alertDatesByPane.lmacd, light);
      const macdLine = chart.addSeries(L.LineSeries, {
        color: colors.lmacdLine || colors.macdLine, lineWidth: 1,
        priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      macdLine.setData(screenSeriesPoints(bars, pane.values.macd, dates));
      const signalLine = chart.addSeries(L.LineSeries, {
        color: colors.lmacdSignal || colors.macdSignal, lineWidth: 2,
        priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      signalLine.setData(screenSeriesPoints(bars, pane.values.signal, dates));
      macdLine.createPriceLine({
        price: 0, color: colors.flat, lineWidth: 1,
        axisLabelVisible: false,
      });
    } else if (pane.key === "dss") {
      const dssLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      dssLine.setData(screenSeriesPoints(bars, pane.values.dss, dates));
      attachPaneAlerts(dssLine, alertDatesByPane.dss, light);
      dssLine.createPriceLine({
        price: 80, color: colors.up, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: true,
      });
      dssLine.createPriceLine({
        price: 20, color: colors.down, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: true,
      });
      const trigger = chart.addSeries(L.LineSeries, {
        color: colors.down, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      trigger.setData(screenSeriesPoints(bars, pane.values.trigger, dates));
    } else if (pane.key === "stoch") {
      const rangeProvider = () => ({
        priceRange: { minValue: 0, maxValue: 100 },
      });
      const kLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: rangeProvider,
      }, paneIndex);
      kLine.setData(screenSeriesPoints(bars, pane.values.k, dates));
      for (const [level, color] of [[80, colors.up], [20, colors.down]]) {
        kLine.createPriceLine({
          price: level, color, lineWidth: 1,
          lineStyle: L.LineStyle.Dashed, axisLabelVisible: true,
        });
      }
      const dLine = chart.addSeries(L.LineSeries, {
        color: colors.macdSignal, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      dLine.setData(screenSeriesPoints(bars, pane.values.d, dates));
    } else if (pane.key === "rt") {
      const momentum = [
        ...screenSeriesPoints(bars, pane.values.short, dates),
        ...screenSeriesPoints(bars, pane.values.long, dates),
      ].map((point) => point.value);
      if (!momentum.length) return;
      const min = Math.min(...momentum);
      const max = Math.max(...momentum);
      const padding = Math.max(1, (max - min) * 0.1);
      const baseFloor = Math.min(min - padding, 0);
      const baseCeil = Math.max(max + padding, 0);
      const total = Math.max(1, baseCeil - baseFloor);
      const floor = Math.min(baseFloor, -total * 0.15);
      const ceil = Math.max(baseCeil, total * 0.15);
      const shade = chart.addSeries(L.HistogramSeries, {
        base: floor, priceLineVisible: false, lastValueVisible: false,
      }, paneIndex);
      shade.setData(bars.map((bar, i) => {
        const value = pane.values.rt[i];
        return dates.has(bar[0]) && value != null
          ? { time: bar[0], value: ceil,
            color: value >= 1 ? colors.rtFillUp : colors.rtFillDown } : null;
      }).filter(Boolean));
      const rangeProvider = () => ({ priceRange: { minValue: floor, maxValue: ceil } });
      const shortLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: rangeProvider,
      }, paneIndex);
      shortLine.setData(screenSeriesPoints(bars, pane.values.short, dates));
      attachPaneAlerts(shortLine, alertDatesByPane.rt, light);
      shortLine.createPriceLine({
        price: 0, color: colors.zeroLine, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: false,
      });
      const longLine = chart.addSeries(L.LineSeries, {
        color: colors.macdSignal, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: rangeProvider,
      }, paneIndex);
      longLine.setData(screenSeriesPoints(bars, pane.values.long, dates));
      // One color per series: lightweight-charts 5.0.9 drops point markers when
      // per-point colors change mid-series (beginPath before fill). The
      // Industries app runs 5.2.1, which fixed it; keep this workaround so the
      // Screener renders all three squeeze states on 5.0.9.
      for (const state of [1, 2, 3]) {
        const data = bars.map((bar, i) => (
          dates.has(bar[0]) && pane.values.squeeze[i] === state
            ? { time: bar[0], value: 0 } : null
        )).filter(Boolean);
        if (!data.length) continue;
        const dots = chart.addSeries(L.LineSeries, {
          color: palette.withAlpha(palette.squeezeColor(state, colors), 1),
          lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 3,
          priceLineVisible: false, lastValueVisible: false,
          crosshairMarkerVisible: false, autoscaleInfoProvider: rangeProvider,
        }, paneIndex);
        dots.setData(data);
      }
    } else if (pane.key === "ttm") {
      drawTtmPane(chart, paneIndex, bars, pane.values, dates,
        light ? "light" : "dark", alertDatesByPane.ttm);
    } else if (pane.key === "ravi") {
      drawRaviPane(chart, paneIndex, bars, pane.values, dates, colors, palette, light);
    } else if (pane.key === "rsiRoc") {
      const series = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      series.setData(screenSeriesPoints(bars, pane.values, dates));
    } else if (pane.key === "rsi2") {
      const rangeProvider = () => ({
        priceRange: { minValue: 0, maxValue: 100 },
      });
      const rsiLine = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false, autoscaleInfoProvider: rangeProvider,
      }, paneIndex);
      rsiLine.setData(screenSeriesPoints(bars, pane.values, dates));
      for (const [level, color] of [
        [90, colors.up], [50, colors.zeroLine], [10, colors.down],
      ]) {
        rsiLine.createPriceLine({
          price: level, color, lineWidth: 1,
          lineStyle: L.LineStyle.Dashed,
          axisLabelVisible: level !== 50,
        });
      }
    } else if (pane.key === "rs") {
      const series = chart.addSeries(L.LineSeries, {
        color: colors.macdLine, lineWidth: 1, priceLineVisible: false,
        lastValueVisible: false,
      }, paneIndex);
      series.setData(screenSeriesPoints(bars, pane.values, dates));
    } else if (pane.key === "rsiRocBreadth") {
      const countFormat = { type: "price", precision: 0, minMove: 1 };
      const strongHist = chart.addSeries(L.HistogramSeries, {
        base: 0, color: palette.withAlpha(colors.up, 0.7),
        priceLineVisible: false, lastValueVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      const weakHist = chart.addSeries(L.HistogramSeries, {
        base: 0, color: palette.withAlpha(colors.down, 0.7),
        priceLineVisible: false, lastValueVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      const strongData = [];
      const weakData = [];
      for (const bar of slice) {
        const row = pane.values.get(bar[0]);
        if (!row) continue;
        if (row.strong > 0) {
          const strength = Math.min(1, row.strong / Math.max(1, pane.maxStrong));
          strongData.push({
            time: bar[0], value: row.strong,
            color: palette.withAlpha(colors.up, 0.28 + 0.46 * strength),
          });
        }
        if (row.weak > 0) {
          const strength = Math.min(1, row.weak / Math.max(1, pane.maxWeak));
          weakData.push({
            time: bar[0], value: -row.weak,
            color: palette.withAlpha(colors.down, 0.28 + 0.46 * strength),
          });
        }
      }
      strongHist.setData(strongData);
      weakHist.setData(weakData);
      strongHist.createPriceLine({
        price: 0, color: colors.zeroLine, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: false,
      });
      const netData = slice.map((bar) => {
        const row = pane.values.get(bar[0]);
        if (!row) return null;
        return { time: bar[0], value: row.strong - row.weak };
      }).filter(Boolean);
      const netColor = colors.macdLine;
      const netHalo = chart.addSeries(L.LineSeries, {
        color: palette.withAlpha(netColor, 0.18), lineWidth: 4,
        priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, priceFormat: countFormat,
      }, paneIndex);
      netHalo.setData(netData);
      const netLine = chart.addSeries(L.LineSeries, {
        color: netColor, lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      netLine.setData(netData);
    } else if (pane.key === "ep9Daily") {
      const countFormat = { type: "price", precision: 0, minMove: 1 };
      const bullHist = chart.addSeries(L.HistogramSeries, {
        base: 0, color: palette.withAlpha(colors.up, 0.7),
        priceLineVisible: false, lastValueVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      const bearHist = chart.addSeries(L.HistogramSeries, {
        base: 0, color: palette.withAlpha(colors.down, 0.7),
        priceLineVisible: false, lastValueVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      const bullData = [];
      const bearData = [];
      for (const bar of slice) {
        const row = pane.values.get(bar[0]);
        if (!row) continue;
        if (row.bull > 0) {
          const strength = Math.min(1, row.bull / Math.max(1, pane.maxBull));
          bullData.push({
            time: bar[0], value: row.bull,
            color: palette.withAlpha(colors.up, 0.28 + 0.46 * strength),
          });
        }
        if (row.bear > 0) {
          const strength = Math.min(1, row.bear / Math.max(1, pane.maxBear));
          bearData.push({
            time: bar[0], value: -row.bear,
            color: palette.withAlpha(colors.down, 0.28 + 0.46 * strength),
          });
        }
      }
      bullHist.setData(bullData);
      bearHist.setData(bearData);
      bullHist.createPriceLine({
        price: 0, color: colors.zeroLine, lineWidth: 1,
        lineStyle: L.LineStyle.Dashed, axisLabelVisible: false,
      });
      const netData = slice.map((bar) => {
        const row = pane.values.get(bar[0]);
        if (!row) return null;
        return { time: bar[0], value: row.bull - row.bear };
      }).filter(Boolean);
      const netColor = colors.zvrLight;
      const netHalo = chart.addSeries(L.LineSeries, {
        color: palette.withAlpha(netColor, 0.16), lineWidth: 4,
        priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, priceFormat: countFormat,
      }, paneIndex);
      netHalo.setData(netData);
      const netLine = chart.addSeries(L.LineSeries, {
        color: netColor, lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
        priceFormat: countFormat,
      }, paneIndex);
      netLine.setData(netData);
    }
  });

  chart.timeScale().fitContent();
  const priceStretch = Number(options.priceStretch);
  if (Number.isFinite(priceStretch) && priceStretch > 1
      && typeof chart.panes === "function") {
    try {
      chart.panes().forEach((pane, index) => {
        if (typeof pane.setStretchFactor === "function") {
          pane.setStretchFactor(index === 0 ? priceStretch : 1);
        }
      });
    } catch { /* pane sizing is best effort */ }
  }
  chart.__paneKeys = ["price", ...panes.map((pane) => pane.key)];
  chart.__slice = slice;
  chart.__priceSeries = candle;
  chart.__symbol = symbol;
  chart.__interval = interval;
  chart.__lastBarTime = bars.length ? bars[bars.length - 1][0] : null;
  if (advanced) {
    bindAdvancedLegend(chart, container, slice, symbol, interval,
      { isRenko, brickLabel, volumeSma: volumeSmaByTime,
        legendEl: options.legendEl });
    if (window.ChartDrawings && typeof candle?.priceToCoordinate === "function") {
      chart.__drawings = window.ChartDrawings.mount({
        container, chart, series: candle, symbol, interval,
        chartType: isRenko ? "renko" : "candles",
        tool: options.drawTool || "cursor",
        bars: slice,
        onChange: options.drawingsChange,
      });
    }
  }
  if (window.ChartMarkers?.mount) {
    chart.__markers = window.ChartMarkers.mount({
      container, chart, symbol, interval,
      chartType: isRenko ? "renko" : "candles",
      interactive: advanced,
      tool: advanced && (options.markerTool || options.drawTool) === "marker"
        ? "marker" : "cursor",
      range: options.range || tf,
      onCreate: advanced ? createMarkerFromChart : null,
    });
  }
  chart.__volumeSeries = volumeSeriesRef;
  chart.__volumeSmaLine = volumeSmaLineRef;
  if (intradayChart && !isRenko && window.LiveBars?.subscribe) {
    const liveBars = bars.slice();
    const liveVolumes = volumes.slice();
    // Visualization modes that paint full-range bars must not receive real
    // OHLC on the forming bar; only plain/cammo candles keep their shape.
    const liveCandle = chartViz === "off" || chartViz === "cammotrader";
    let lastTime = liveBars.length ? liveBars[liveBars.length - 1][0] : null;
    const unsubscribe = window.LiveBars.subscribe(symbol, interval, (msg) => {
      const row = liveBarRow(msg.bar);
      if (!row) return;
      const time = row[0];
      if (lastTime != null && time < lastTime) return;
      const newBar = lastTime == null || time > lastTime;
      if (newBar) {
        liveBars.push(row);
        liveVolumes.push(row[6]);
      } else {
        liveBars[liveBars.length - 1] = row;
        liveVolumes[liveVolumes.length - 1] = row[6];
      }
      lastTime = time;
      try {
        const liveCam = chartViz === "cammotrader"
          && window.ChartCammotrader?.cammotraderLiveTick
          ? window.ChartCammotrader.cammotraderLiveTick(
            liveBars.map((bar) => ({
              d: String(bar[0]), o: bar[1], h: bar[2], l: bar[3],
              c: bar[4], a: bar[5] ?? bar[4], v: bar[6] ?? 0,
            })), P.cammotrader || {})
          : null;
        if (liveCandle) {
          if (liveCam) {
            const candleColor = liveCam.candleColor === "green"
              ? colors.cammoGreen
              : liveCam.candleColor === "red"
                ? colors.cammoRed : colors.cammoYellow;
            candle.update({
              time, open: row[1], high: row[2], low: row[3], close: row[4],
              color: candleColor, wickColor: candleColor,
              borderColor: candleColor,
            });
          } else {
            candle.update({
              time, open: row[1], high: row[2], low: row[3], close: row[4],
            });
          }
        }
        if (liveCam) {
          if (chart.__cammoTrail && liveCam.slowTrail != null) {
            chart.__cammoTrail.update({ time, value: liveCam.slowTrail });
            if (chart.__cammoTrailSide !== liveCam.side) {
              chart.__cammoTrail.applyOptions({
                color: liveCam.side === "green"
                  ? colors.cammoTrailUp : colors.cammoTrailDown,
              });
              chart.__cammoTrailSide = liveCam.side;
            }
          }
          if (chart.__cammoEma && liveCam.ema != null) {
            chart.__cammoEma.update({ time, value: liveCam.ema });
          }
          if (chart.__cammoSma && liveCam.sma != null) {
            chart.__cammoSma.update({ time, value: liveCam.sma });
          }
        }
        if (volumeSeriesRef) {
          volumeSeriesRef.update({
            time,
            value: Number(row[6]) || 0,
            color: Number(row[4]) >= Number(row[1])
              ? palette.withAlpha(colors.up, 0.55)
              : palette.withAlpha(colors.down, 0.55),
          });
        }
        if (volumeSmaLineRef) {
          const sma = CI.sma(liveVolumes, 30);
          const value = sma[sma.length - 1];
          if (value != null) volumeSmaLineRef.update({ time, value });
        }
        for (const item of liveOverlays) {
          try {
            let value = null;
            if (item.kind === "ema") {
              const points = screenEma(liveBars, item.period);
              value = points.length ? points[points.length - 1].value : null;
            } else if (item.kind === "ma") {
              const points = screenDefaultMa(liveBars, item.period, interval);
              value = points.length ? points[points.length - 1].value : null;
            } else if (item.kind === "avwap") {
              const av = CI.avwapSeries(
                liveBars.map((bar) => bar[1]),
                liveBars.map((bar) => bar[2]),
                liveBars.map((bar) => bar[3]),
                liveBars.map((bar) => bar[4]),
                liveBars.map((bar) => bar[6]),
                liveBars.map((bar) => bar[0]), avwapAnchor);
              const values = av[item.key];
              value = values ? values[values.length - 1] : null;
            }
            if (value != null) item.series.update({ time, value });
          } catch (e) { /* keep the stream alive */ }
        }
        chart.__lastBarTime = time;
        chart.__liveBars = liveBars;
      } catch (e) { /* one malformed tick must not break the chart */ }
    });
    chart.__liveUnsubscribe = unsubscribe;
    const removeChart = chart.remove.bind(chart);
    chart.remove = () => {
      try { unsubscribe(); } catch (e) { /* best effort */ }
      return removeChart();
    };
  }
  return chart;
}

function staleMarketDataError() {
  const error = new Error("market data refreshed");
  error.name = "StaleDataError";
  error.stale = true;
  return error;
}

async function screenBars(symbol, interval = SCREEN.interval, sessions = 0,
                          limit = 0) {
  const intraday = isIntradayTimeframe(interval);
  const wanted = intraday
    ? Math.max(1, Number(sessions) || intradayChartSessions(interval, SCREEN.tf))
    : 0;
  const dailyLimit = Math.max(60, Math.min(5000, Number(limit) || 260));
  const key = intraday
    ? `${symbol}:${interval}:${wanted}`
    : `${symbol}:${interval}:${dailyLimit}`;
  if (SCREEN.bars.has(key)) return SCREEN.bars.get(key);
  // Reuse a wider cached window instead of refetching a smaller one. Advanced
  // charts use 2,000 bars; the same symbol's metrics may ask for only 260.
  const prefix = `${symbol}:${interval}:`;
  const needed = intraday ? wanted : dailyLimit;
  let reusable = null;
  let reusableSize = Infinity;
  for (const [cachedKey, rows] of SCREEN.bars) {
    if (!cachedKey.startsWith(prefix)) continue;
    const size = Number(cachedKey.slice(prefix.length));
    if (!Number.isFinite(size) || size < needed || size >= reusableSize) {
      continue;
    }
    reusable = rows;
    reusableSize = size;
  }
  if (reusable) return reusable;
  // Several splits can ask for the same symbol/interval while the modal opens.
  // Share one request instead of issuing duplicate API calls.
  if (!SCREEN.barRequests) SCREEN.barRequests = new Map();
  let pending = SCREEN.barRequests.get(key);
  if (!pending) {
    // A larger in-flight window can satisfy this request too.
    for (const [pendingKey, promise] of SCREEN.barRequests) {
      if (!pendingKey.startsWith(prefix)) continue;
      const size = Number(pendingKey.slice(prefix.length));
      if (Number.isFinite(size) && size >= needed) {
        pending = promise;
        break;
      }
    }
  }
  if (pending) return pending;
  const generation = SCREEN.barsGeneration;
  const request = (async () => {
    const query = intraday
      ? `?interval=${encodeURIComponent(interval)}&sessions=${wanted}`
      : (dailyLimit !== 260 ? `?limit=${dailyLimit}` : "");
    const data = await apiQ(
      `/api/screener/symbol/${encodeURIComponent(symbol)}${query}`);
    if (generation !== SCREEN.barsGeneration) throw staleMarketDataError();
    const rows = data.bars || [];
    if (!intraday) {
      // One daily response carries both series; cache them together so the
      // weekly chart can read daily ADR without a second request.
      const weekly = data.weekly || [];
      SCREEN.bars.set(`${symbol}:daily:${dailyLimit}`, rows);
      SCREEN.bars.set(`${symbol}:weekly:${dailyLimit}`, weekly);
      return interval === "weekly" ? weekly : rows;
    }
    // lightweight-charts needs numeric times for intraday; the server sends
    // ISO timestamps so formulas and highlight dates stay date-sortable.
    const bars = rows.map((bar) => [Math.floor(Date.parse(bar[0]) / 1000),
      ...bar.slice(1)]);
    SCREEN.bars.set(key, bars);
    return bars;
  })();
  SCREEN.barRequests.set(key, request);
  try {
    return await request;
  } finally {
    SCREEN.barRequests.delete(key);
  }
}

async function drawScreenChart(container) {
  const generation = SCREEN.barsGeneration;
  const symbol = container.dataset.screenChart;
  const paneInterval = container.dataset.screenChartInterval || "";
  const interval = chartPaneInterval(container, SCREEN.interval);
  if (isIntradayTimeframe(interval) && !intradayAvailable()) {
    container.innerHTML = `<p class="empty">${htmlEsc(intradayReason())}</p>`;
    return;
  }
  const row = (SCREEN.result?.rows || []).find((item) => item.symbol === symbol);
  let highlight = null;
  try {
    highlight = await screenHighlightFor(row, false, interval);
  } catch (e) {
    if (e?.stale) return;
    throw e;
  }
  if (generation !== SCREEN.barsGeneration) return;
  const chart = await drawSymbolChart(container, symbol,
    interval, SCREEN.tf, SCREEN.chartIndicators,
    { chartViz: SCREEN.chartViz, highlight, asOf: screenHistoricalAsOf(),
      indicatorAlerts: SCREEN.chartAlerts,
      skipDailyMetrics: paneInterval === "1h" });
  if (generation !== SCREEN.barsGeneration) {
    try { chart?.remove(); } catch { /* superseded */ }
    return;
  }
  if (chart) SCREEN.charts.push(chart);
}

let screenModalChart = null;
let screenModalToken = 0;
let splitWindowPoll = null;

function currentAdvancedSymbol() {
  return String(ADVANCED?.symbol
    || $("chart-modal-title")?.textContent || "").trim();
}

function activeSplit() {
  return SPLITS[ADVANCED?.active || 0] || null;
}

function activeDrawings() {
  return activeSplit()?.chart?.__drawings || null;
}

function splitIntervalLabel(interval) {
  if (interval === "daily") return "D";
  if (interval === "weekly") return "W";
  return interval || "";
}

function destroySplitCharts() {
  for (const split of SPLITS) {
    try { split.chart?.__drawings?.destroy?.(); } catch { /* ignore */ }
    try { split.chart?.remove?.(); } catch { /* ignore */ }
    split.chart = null;
  }
}

window.addEventListener("beforeunload", () => closeAllSplitWindows());

function closeAllSplitWindows() {
  for (const split of SPLITS) {
    if (split.timer) { clearInterval(split.timer); split.timer = null; }
    if (split.window) {
      try { split.window.close(); } catch { /* ignore */ }
      split.window = null;
    }
  }
  if (splitWindowPoll) {
    clearInterval(splitWindowPoll);
    splitWindowPoll = null;
  }
}

function closeScreenChartModal() {
  const modal = $("chart-modal");
  if (!modal || modal.hidden) return;
  screenModalToken += 1;
  cancelAdvancedPrefetch();
  closeAllSplitWindows();
  destroySplitCharts();
  SPLITS = [];
  modal.hidden = true;
  modal.classList.remove("maximized");
  const advToolbar = $("chart-modal-toolbar");
  if (advToolbar) advToolbar.hidden = true;
  hideChartDrawTools();
  if (screenModalChart) {
    try { screenModalChart.remove(); } catch { /* already removed */ }
    screenModalChart = null;
  }
  const body = $("chart-modal-body");
  if (body) body.innerHTML = "";
  const meta = $("chart-modal-meta");
  if (meta) {
    meta.textContent = "";
    meta.title = "";
  }
}

function splitSectionHtml(state, index) {
  return `<header class="chart-split-head" data-split-head="${index}">
      <span class="chart-split-symbol">${htmlEsc(state.symbol)}</span>
      <span class="chart-split-meta">${htmlEsc(splitIntervalLabel(state.interval))}
        · ${htmlEsc(state.range)}</span>
      <span class="chart-split-sector" data-split-sector></span>
      <span class="chart-split-adr" data-split-adr>ADR —</span>
      <span class="chart-split-catr" data-split-catr>CATR —</span>
      <span class="chart-split-viz" data-split-viz hidden></span>
      <div class="chart-split-labels screen-chart-labels mini"
        data-split-labels="${index}"></div>
      <button type="button" class="chart-split-pop" data-split-pop="${index}"
        title="Pop out to a separate window">⧉</button>
    </header>
    <div class="chart-split-body">
      <span class="screen-chart-watermark modal-watermark"
        aria-hidden="true">${htmlEsc(state.symbol)}</span>
      <div class="chart-split-chart" data-split-chart="${index}"></div>
      <div class="chart-adv-legend" data-split-legend="${index}" hidden></div>
    </div>`;
}

function splitRefs(section, index) {
  return {
    index,
    section,
    header: section.querySelector(".chart-split-head"),
    host: section.querySelector("[data-split-chart]"),
    legend: section.querySelector("[data-split-legend]"),
    adr: section.querySelector("[data-split-adr]"),
    catr: section.querySelector("[data-split-catr]"),
    viz: section.querySelector("[data-split-viz]"),
    sector: section.querySelector("[data-split-sector]"),
    labels: section.querySelector("[data-split-labels]"),
    pop: section.querySelector("[data-split-pop]"),
    chart: null,
    drawings: null,
    window: null,
    timer: null,
    token: 0,
  };
}

const ADVANCED_PREFETCH_AHEAD = 3;
const ADVANCED_PREFETCH_CONCURRENCY = 2;
const ADVANCED_PREFETCH_DONE_LIMIT = 256;
let ADVANCED_PREFETCH_QUEUE = [];
let ADVANCED_PREFETCH_ACTIVE = 0;
let ADVANCED_PREFETCH_GENERATION = 0;
let ADVANCED_PREFETCH_TIMER = null;
const ADVANCED_PREFETCH_DONE = new Map();
const ADVANCED_PREFETCH_INFLIGHT = new Set();
const ADVANCED_PREFETCH_RETRIES = new Map();

async function prefetchAdvancedBars(symbol, task) {
  const sessions = task.sessions;
  const bars = await screenBars(symbol, task.interval, sessions, 2000);
  const jobs = [];
  if (task.interval !== "daily") {
    jobs.push(screenBars(symbol, "daily").catch(() => []));
  }
  if (task.rs) {
    jobs.push(screenBars("SPY", task.interval, sessions).catch(() => []));
  }
  if (jobs.length) await Promise.all(jobs);
}

function advancedPrefetchPlan(generation) {
  if (!ADVANCED) return [];
  const symbols = ADVANCED.navSymbols || [];
  const position = symbols.indexOf(ADVANCED.symbol);
  if (position < 0) return [];
  const direction = Number(ADVANCED.navDirection) < 0 ? -1 : 1;
  const tasks = [];
  const seen = new Set();
  for (let step = 1; step <= ADVANCED_PREFETCH_AHEAD; step += 1) {
    const index = position + step * direction;
    if (index < 0 || index >= symbols.length) break;
    const symbol = symbols[index];
    for (const split of ADVANCED.splits || []) {
      const interval = normalizeInterval(split.interval);
      const range = split.range || ADVANCED.range;
      const sessions = isIntradayTimeframe(interval)
        ? intradayChartSessions(interval, range) : 0;
      const chartViz = split.chartType === "renko"
        ? "off" : (split.chartViz || "off");
      const rs = Boolean(split.indicators?.rs);
      const key = `${symbol}:${interval}:${sessions}:${chartViz}:${rs ? 1 : 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tasks.push({
        key, generation, symbol, interval, range, sessions, chartViz, rs,
      });
    }
  }
  return tasks;
}

function pumpAdvancedPrefetch(generation) {
  if (generation !== ADVANCED_PREFETCH_GENERATION) return;
  while (ADVANCED_PREFETCH_ACTIVE < ADVANCED_PREFETCH_CONCURRENCY
      && ADVANCED_PREFETCH_QUEUE.length) {
    const task = ADVANCED_PREFETCH_QUEUE.shift();
    if (ADVANCED_PREFETCH_DONE.has(task.key)
        || ADVANCED_PREFETCH_INFLIGHT.has(task.key)) continue;
    ADVANCED_PREFETCH_INFLIGHT.add(task.key);
    ADVANCED_PREFETCH_ACTIVE += 1;
    void runAdvancedPrefetch(task).finally(() => {
      ADVANCED_PREFETCH_INFLIGHT.delete(task.key);
      ADVANCED_PREFETCH_ACTIVE -= 1;
      // Pump the current generation: an older in-flight task must not stall a
      // queue that was rebuilt after a template or navigation change.
      window.setTimeout(
        () => pumpAdvancedPrefetch(ADVANCED_PREFETCH_GENERATION), 0);
    });
  }
}

async function runAdvancedPrefetch(task) {
  try {
    await prefetchAdvancedBars(task.symbol, task);
    ADVANCED_PREFETCH_DONE.set(task.key, Date.now());
    ADVANCED_PREFETCH_RETRIES.delete(task.key);
    while (ADVANCED_PREFETCH_DONE.size > ADVANCED_PREFETCH_DONE_LIMIT) {
      ADVANCED_PREFETCH_DONE.delete(
        ADVANCED_PREFETCH_DONE.keys().next().value);
    }
  } catch {
    const tries = (ADVANCED_PREFETCH_RETRIES.get(task.key) || 0) + 1;
    if (tries > 1 || task.generation !== ADVANCED_PREFETCH_GENERATION) return;
    ADVANCED_PREFETCH_RETRIES.set(task.key, tries);
    window.setTimeout(() => {
      if (task.generation !== ADVANCED_PREFETCH_GENERATION
          || ADVANCED_PREFETCH_DONE.has(task.key)) return;
      ADVANCED_PREFETCH_QUEUE.push(task);
      pumpAdvancedPrefetch(task.generation);
    }, 1500);
  }
}

function cancelAdvancedPrefetch() {
  ADVANCED_PREFETCH_GENERATION += 1;
  ADVANCED_PREFETCH_QUEUE = [];
  if (ADVANCED_PREFETCH_TIMER != null) {
    window.clearTimeout(ADVANCED_PREFETCH_TIMER);
    ADVANCED_PREFETCH_TIMER = null;
  }
}

function resetAdvancedPrefetch() {
  cancelAdvancedPrefetch();
  ADVANCED_PREFETCH_DONE.clear();
  ADVANCED_PREFETCH_RETRIES.clear();
}

function scheduleAdvancedPrefetch() {
  if (!ADVANCED) return;
  cancelAdvancedPrefetch();
  const generation = ADVANCED_PREFETCH_GENERATION;
  ADVANCED_PREFETCH_QUEUE = advancedPrefetchPlan(generation)
    .filter((task) => !ADVANCED_PREFETCH_DONE.has(task.key));
  if (!ADVANCED_PREFETCH_QUEUE.length) return;
  // Run after the foreground chart requests have been issued.
  ADVANCED_PREFETCH_TIMER = window.setTimeout(() => {
    ADVANCED_PREFETCH_TIMER = null;
    pumpAdvancedPrefetch(generation);
  }, 0);
}

function wireSplit(split) {
  split.section.onclick = (event) => {
    if (event.target.closest("[data-split-pop], [data-screen-watchlist]")) return;
    activateSplit(split.index);
  };
  split.pop.onclick = (event) => {
    event.stopPropagation();
    toggleSplitWindow(split.index);
  };
}

function createSplitSection(index, beforeNode = null) {
  const root = $("chart-modal-body")?.querySelector(".chart-splits");
  const state = ADVANCED?.splits?.[index];
  if (!root || !state) return null;
  const section = document.createElement("section");
  section.className = "chart-split";
  section.dataset.split = String(index);
  section.innerHTML = splitSectionHtml(state, index);
  if (beforeNode && beforeNode.parentNode === root) {
    root.insertBefore(section, beforeNode);
  } else {
    root.appendChild(section);
  }
  const split = splitRefs(section, index);
  SPLITS[index] = split;
  wireSplit(split);
  updateSplitHeader(index);
  updateSplitActiveClasses();
  void drawSplit(index);
  return split;
}

function buildSplitStack() {
  closeAllSplitWindows();
  destroySplitCharts();
  SPLITS = [];
  if (!ADVANCED?.splits?.length) return;
  ADVANCED.active = Math.max(0, Math.min(ADVANCED.splits.length - 1,
    Number(ADVANCED.active) || 0));
  syncTopFromSplit(ADVANCED.active);
  const body = $("chart-modal-body");
  if (!body) return;
  body.innerHTML = `<div class="chart-splits" data-count="${
    ADVANCED.splits.length}"></div>`;
  for (let index = 0; index < ADVANCED.splits.length; index += 1) {
    createSplitSection(index);
  }
  updateTopHeader();
  updateSplitActiveClasses();
  applySplitTools();
  updateDetachedEmptyState();
  renderAdvancedToolbar(ADVANCED.symbol);
}

async function drawSplit(index) {
  const split = SPLITS[index];
  const state = ADVANCED?.splits?.[index];
  if (!split || !state || !split.host) return;
  const token = ++split.token;
  try { split.chart?.__drawings?.destroy?.(); } catch { /* ignore */ }
  try { split.chart?.remove?.(); } catch { /* ignore */ }
  split.chart = null;
  split.host.innerHTML = "";
  split.legend.innerHTML = "";
  split.legend.hidden = true;
  if (split.adr) { split.adr.textContent = "ADR —"; split.adr.classList.remove("low"); }
  if (split.catr) split.catr.textContent = "CATR —";
  if (split.viz) { split.viz.hidden = true; split.viz.textContent = ""; }
  const row = (SCREEN.result?.rows || []).find(
    (item) => item.symbol === state.symbol);
  // The loader runs after the price request starts, so highlight masks can
  // share that wider in-flight window instead of issuing a separate request.
  const highlightLoader = state.highlight && state.chartType !== "renko"
    ? () => screenHighlightFor(row, true, state.interval).catch(() => null)
    : null;
  if (token !== split.token || !split.host.isConnected) return;
  const cammoOverlay = state.chartViz === "cammotrader";
  const chartPromise = drawSymbolChart(split.host, state.symbol,
    state.interval, state.range, state.indicators, {
      advanced: true,
      chartType: state.chartType,
      chartViz: state.chartViz,
      cammoDots: cammoOverlay,
      cammoWhaleSweeps: cammoOverlay,
      range: state.range,
      indicatorAlerts: ADVANCED.chartAlerts === true,
      volume: state.volume,
      renko: state.renko,
      indicatorParams: ADVANCED.indicatorParams,
      limit: 2000,
      priceStretch: 4,
      active: index === ADVANCED.active,
      highlightLoader,
      asOf: screenHistoricalAsOf(),
      legendEl: split.legend,
      drawTool: index === ADVANCED.active && ADVANCED.drawTool !== "marker"
        ? (ADVANCED.drawTool || "cursor") : "cursor",
      markerTool: index === ADVANCED.active
        ? (ADVANCED.drawTool || "cursor") : "cursor",
      drawingsChange: (items) => syncAdvancedDrawings(
        state.symbol, state.chartType, items),
      metrics: { adr: split.adr, catr: split.catr, viz: split.viz },
    });
  // The foreground requests are already in flight. Warm the next symbols for
  // every pane in the active template while this chart finishes.
  if (index === ADVANCED.active) scheduleAdvancedPrefetch();
  const chart = await chartPromise;
  if (token !== split.token || !split.host.isConnected) {
    try { chart?.remove?.(); } catch { /* ignore */ }
    return;
  }
  if (!chart) return;
  split.chart = chart;
  split.legend.hidden = false;
  bindSplitCrosshair(index);
  applySplitTools();
  updateSplitHeader(index);
  if (index === ADVANCED.active) {
    screenModalChart = chart;
    if (ADVANCED.focusTime) {
      focusChartTime(chart, ADVANCED.focusTime, state.interval);
      ADVANCED.focusTime = null;
    }
  }
  if (split.window) {
    requestAnimationFrame(() => resizeSplit(index));
  }
}

/** Best already-loaded row for a chart ticker, if one is available. */
function screenRowForSymbol(symbol) {
  const target = String(symbol || "").trim().toUpperCase();
  if (!target) return null;
  if (ADVANCED?.row?.symbol === target) return ADVANCED.row;
  const screenRow = (SCREEN.result?.rows || []).find(
    (row) => row.symbol === target);
  if (screenRow) return screenRow;
  return (STOCKS.list || []).find((row) => row.symbol === target) || null;
}

function advancedMetaFor(symbol) {
  const target = String(symbol || "").trim().toUpperCase();
  if (!target) return null;
  const local = screenRowForSymbol(target);
  if (local) return local;
  return ADVANCED?.meta?.symbol === target ? ADVANCED.meta : null;
}

function advancedMetaParts(meta) {
  if (!meta) return [];
  const unique = (values) => [...new Set(values.filter(Boolean))];
  const sectors = unique([
    ...(Array.isArray(meta.sectors) ? meta.sectors : []),
    meta.sector,
  ]);
  const sections = unique([
    ...(Array.isArray(meta.sections) ? meta.sections : []),
    meta.section,
  ]);
  const themes = unique([
    ...(Array.isArray(meta.themes) ? meta.themes : []),
    meta.theme,
  ]);
  const themeSections = unique([
    ...(Array.isArray(meta.themeSections) ? meta.themeSections : []),
    meta.themeSection,
  ]);
  return unique([
    ...sectors, ...sections, ...themes, ...themeSections,
  ]);
}

function advancedMetaLabel(meta) {
  if (!meta) return "";
  const sector = (meta.sectors || [])[0] || meta.sector || "";
  const section = (meta.sections || [])[0] || meta.section || "";
  const theme = (meta.themes || [])[0] || meta.theme || "";
  const themeSection = (meta.themeSections || [])[0] || meta.themeSection || "";
  return [...new Set(
    [sector, section, theme, themeSection].filter(Boolean),
  )].join(" · ");
}

function advancedMetaFull(meta) {
  return advancedMetaParts(meta).join(" · ");
}

function advancedMetaShort(meta) {
  return advancedMetaParts(meta).slice(0, 2).join(" · ");
}

async function ensureAdvancedMeta(symbol, row = null) {
  const target = String(symbol || "").trim().toUpperCase();
  if (!target || !ADVANCED) return;
  const local = (row && row.symbol === target ? row : null)
    || screenRowForSymbol(target)
    || (SYMBOL_META_CACHE.has(target) ? SYMBOL_META_CACHE.get(target) : null);
  if (local) {
    ADVANCED.row = local;
    ADVANCED.meta = local;
    SYMBOL_META_CACHE.set(target, local);
    updateTopHeader();
    updateAllSplitHeaders();
    return;
  }
  try {
    const data = await api(`/api/stocks/meta/${encodeURIComponent(target)}`);
    SYMBOL_META_CACHE.set(target, data);
    if (ADVANCED?.symbol === target) {
      ADVANCED.meta = data;
      updateTopHeader();
      updateAllSplitHeaders();
    }
  } catch {
    /* Metadata is optional; leave the label blank. */
  }
}

function bindSplitWatchlistButtons(container) {
  if (!container?.querySelectorAll) return;
  container.querySelectorAll("[data-screen-watchlist]").forEach((button) => {
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      void toggleScreenWatchlist(
        button.dataset.screenWatchlistSymbol,
        Number(button.dataset.screenWatchlist));
    };
  });
}

function updateSplitHeader(index) {
  const split = SPLITS[index];
  const state = ADVANCED?.splits?.[index];
  if (!split || !state || !split.section) return;
  const symbol = split.section.querySelector(".chart-split-symbol");
  if (symbol) symbol.innerHTML = `${htmlEsc(state.symbol)}${sugarMark(state.symbol)}`;
  const watermark = split.section.querySelector(".screen-chart-watermark");
  if (watermark) watermark.textContent = state.symbol;
  const meta = split.section.querySelector(".chart-split-meta");
  if (meta) meta.textContent = `${splitIntervalLabel(state.interval)} · ${state.range}`;
  const info = advancedMetaFor(state.symbol);
  const sector = split.sector || split.section.querySelector(".chart-split-sector");
  if (sector) {
    sector.textContent = advancedMetaShort(info);
    sector.title = advancedMetaFull(info);
  }
  const labels = split.labels
    || split.section.querySelector("[data-split-labels]");
  if (labels) {
    labels.innerHTML = screenChartLabelChips(state.symbol, true);
    bindSplitWatchlistButtons(labels);
  }
  if (split.pop) {
    split.pop.textContent = split.window ? "Dock" : "⧉";
    split.pop.title = split.window
      ? "Dock back into the chart" : "Pop out to a separate window";
  }
}

function updateTopHeader() {
  const title = $("chart-modal-title");
  if (title) {
    title.innerHTML = `${htmlEsc(ADVANCED?.symbol || "Chart")}${
      sugarMark(ADVANCED?.symbol)}`;
  }
  const meta = $("chart-modal-meta");
  if (meta) {
    const info = advancedMetaFor(ADVANCED?.symbol);
    meta.textContent = advancedMetaLabel(info);
    meta.title = advancedMetaFull(info);
  }
  const labels = $("chart-modal-labels");
  if (labels) {
    labels.innerHTML = ADVANCED?.symbol
      ? screenChartLabelChips(ADVANCED.symbol, true) : "";
  }
}

function updateSplitActiveClasses() {
  SPLITS.forEach((split, index) => {
    split.section?.classList.toggle("active", index === ADVANCED?.active);
  });
}

function activeMarkers() {
  return activeSplit()?.chart?.__markers || null;
}

function applySplitTools() {
  SPLITS.forEach((split, index) => {
    const tool = index === ADVANCED?.active
      ? (ADVANCED.drawTool || "cursor") : "cursor";
    split.chart?.__drawings?.setTool(tool === "marker" ? "cursor" : tool);
    split.chart?.__markers?.setTool(tool === "marker" ? "marker" : "cursor");
  });
}

function syncAdvancedDrawings(symbol, chartType, items) {
  const mode = chartType === "renko" ? "renko" : "candles";
  for (const split of SPLITS) {
    const state = ADVANCED?.splits?.[split.index];
    if (!state || state.symbol !== symbol) continue;
    const splitMode = state.chartType === "renko" ? "renko" : "candles";
    if (splitMode !== mode) continue;
    split.chart?.__drawings?.setItems?.(items);
  }
}

function activateSplit(index) {
  if (!ADVANCED || !Number.isInteger(index) || index === ADVANCED.active) return;
  if (!ADVANCED.splits[index]) return;
  syncTopToActiveSplit();
  ADVANCED.active = index;
  syncTopFromSplit(index);
  const sharedSymbol = ADVANCED.symbol;
  const mismatch = ADVANCED.splits.some(
    (split) => split.symbol !== sharedSymbol);
  if (mismatch) {
    shareAdvancedSymbol(sharedSymbol);
    saveAdvancedSettings();
    updateAllSplitHeaders();
    redrawAllSplits();
  } else {
    saveAdvancedSettings();
  }
  updateSplitActiveClasses();
  updateTopHeader();
  renderAdvancedToolbar(ADVANCED.symbol);
  applySplitTools();
  screenModalChart = SPLITS[index]?.chart || null;
  scheduleAdvancedPrefetch();
}

function redrawActiveSplit(options = {}) {
  if (!ADVANCED) return;
  syncTopToActiveSplit();
  saveAdvancedSettings();
  updateSplitHeader(ADVANCED.active);
  updateTopHeader();
  if (!options.skipToolbar) renderAdvancedToolbar(ADVANCED.symbol);
  void drawSplit(ADVANCED.active);
}

function setSplitCount(count) {
  if (!ADVANCED) return;
  const next = Math.max(1, Math.min(MAX_SPLITS, Number(count) || 1));
  const current = ADVANCED.splits.length;
  if (next === current) return;
  syncTopToActiveSplit();
  shareAdvancedSymbol(ADVANCED.symbol);
  markAdvancedCustom();
  closeAllSplitWindows();
  if (next > current) {
    const base = ADVANCED.splits[ADVANCED.active] || ADVANCED.splits[0];
    for (let index = current; index < next; index += 1) {
      ADVANCED.splits.push(cloneSplitLayout(base));
    }
    ADVANCED.active = next - 1;
    syncTopFromSplit(ADVANCED.active);
  } else {
    ADVANCED.splits = ADVANCED.splits.slice(0, next);
    if (ADVANCED.active >= next) ADVANCED.active = next - 1;
    syncTopFromSplit(ADVANCED.active);
  }
  saveAdvancedSettings();
  buildSplitStack();
}

function splitSessionKey(value, interval) {
  if (value && typeof value === "object" && value.year) {
    return `${value.year}-${String(value.month).padStart(2, "0")}-${
      String(value.day).padStart(2, "0")}`;
  }
  if (interval === "daily" || interval === "weekly") {
    return String(value || "").slice(0, 10);
  }
  const ms = chartTimeSeconds(value);
  return new Date(ms * 1000).toLocaleDateString("en-CA", {
    timeZone: "America/New_York",
  });
}

function linkedSplitBar(targetIndex, sourceTime, sourceInterval) {
  const target = SPLITS[targetIndex];
  const slice = target?.chart?.__slice || [];
  const targetState = ADVANCED?.splits?.[targetIndex];
  if (!slice.length || !targetState) return null;
  const targetInterval = targetState.interval;
  const sourceMs = chartTimeSeconds(sourceTime);
  const sourceDate = splitSessionKey(sourceTime, sourceInterval);
  const sourceDaily = sourceInterval === "daily" || sourceInterval === "weekly";
  const targetDaily = targetInterval === "daily" || targetInterval === "weekly";
  const same = [];
  for (const bar of slice) {
    if (splitSessionKey(bar[0], targetInterval) === sourceDate) same.push(bar);
  }
  if (targetDaily) {
    if (same.length) return same[same.length - 1];
    let best = slice[0];
    let bestDiff = Infinity;
    for (const bar of slice) {
      const day = splitSessionKey(bar[0], targetInterval);
      const diff = Math.abs(Date.parse(day) - Date.parse(sourceDate));
      if (Number.isFinite(diff) && diff < bestDiff) { bestDiff = diff; best = bar; }
    }
    return best;
  }
  if (same.length) {
    if (sourceDaily) return same[same.length - 1];
    let best = same[0];
    let bestDiff = Infinity;
    for (const bar of same) {
      const diff = Math.abs(chartTimeSeconds(bar[0]) - sourceMs);
      if (diff < bestDiff) { bestDiff = diff; best = bar; }
    }
    return best;
  }
  let best = slice[0];
  let bestDiff = Infinity;
  for (const bar of slice) {
    const diff = Math.abs(chartTimeSeconds(bar[0]) - sourceMs);
    if (diff < bestDiff) { bestDiff = diff; best = bar; }
  }
  return best;
}

function clearSplitCrosshairs(except = -1) {
  splitCrosshairLock = true;
  try {
    SPLITS.forEach((split, index) => {
      if (index === except) return;
      try { split.chart?.clearCrosshairPosition?.(); } catch { /* ignore */ }
      split.chart?.__setLegendTime?.();
    });
  } finally {
    splitCrosshairLock = false;
  }
}

function syncSplitCrosshair(sourceIndex, param) {
  if (!ADVANCED?.link) return;
  const source = ADVANCED.splits[sourceIndex];
  if (!source) return;
  if (!param || param.time === undefined) {
    clearSplitCrosshairs(sourceIndex);
    return;
  }
  splitCrosshairLock = true;
  try {
    SPLITS.forEach((split, index) => {
      if (index === sourceIndex) return;
      const bar = linkedSplitBar(index, param.time, source.interval);
      if (!bar || !split.chart?.__priceSeries) {
        try { split.chart?.clearCrosshairPosition?.(); } catch { /* ignore */ }
        split.chart?.__setLegendTime?.();
        return;
      }
      const visible = split.chart.timeScale?.().getVisibleRange?.();
      if (visible) {
        const at = chartTimeSeconds(bar[0]);
        const from = chartTimeSeconds(visible.from);
        const to = chartTimeSeconds(visible.to);
        if (at < from || at > to) {
          try { split.chart.clearCrosshairPosition?.(); } catch { /* ignore */ }
          split.chart.__setLegendTime?.();
          return;
        }
      }
      const price = Number(bar[4]);
      try {
        split.chart.setCrosshairPosition(price, bar[0],
          split.chart.__priceSeries);
      } catch { /* ignore */ }
      split.chart.__setLegendTime?.(bar[0]);
    });
  } finally {
    splitCrosshairLock = false;
  }
}

function bindSplitCrosshair(index) {
  const split = SPLITS[index];
  if (!split?.chart) return;
  split.chart.subscribeCrosshairMove((param) => {
    if (splitCrosshairLock) return;
    syncSplitCrosshair(index, param);
  });
}

function resizeSplit(index) {
  const split = SPLITS[index];
  const host = split?.host;
  if (!split?.chart || !host) return;
  if (split.window) {
    const rect = host.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      try {
        split.chart.applyOptions({
          autoSize: false,
          width: Math.max(1, Math.floor(rect.width)),
          height: Math.max(1, Math.floor(rect.height)),
        });
      } catch { /* ignore */ }
    }
  }
  split.chart.__drawings?.resize?.();
}

function splitInsertBeforeNode(index) {
  const root = $("chart-modal-body")?.querySelector(".chart-splits");
  if (!root) return null;
  for (let next = index + 1; next < SPLITS.length; next += 1) {
    const split = SPLITS[next];
    if (split?.section && !split.window && split.section.parentNode === root) {
      return split.section;
    }
  }
  return null;
}

function updateDetachedEmptyState() {
  const root = $("chart-modal-body")?.querySelector(".chart-splits");
  if (!root) return;
  const docked = SPLITS.filter((split) => split.section && !split.window
    && split.section.parentNode === root);
  const existing = root.querySelector(".chart-splits-empty");
  if (docked.length) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const empty = document.createElement("div");
  empty.className = "chart-splits-empty";
  empty.textContent = "All charts are open in separate windows.";
  root.appendChild(empty);
}

function rebuildDetachedSplit(index) {
  const split = SPLITS[index];
  if (!split) return;
  try { split.chart?.__drawings?.destroy?.(); } catch { /* ignore */ }
  try { split.chart?.remove?.(); } catch { /* ignore */ }
  split.chart = null;
  split.window = null;
  split.section = null;
  const before = splitInsertBeforeNode(index);
  createSplitSection(index, before);
  updateSplitActiveClasses();
  updateDetachedEmptyState();
  updateTopHeader();
  renderAdvancedToolbar(ADVANCED?.symbol || "");
}

function dockSplit(index) {
  const split = SPLITS[index];
  if (!split?.window) return;
  const win = split.window;
  const root = $("chart-modal-body")?.querySelector(".chart-splits");
  if (split.timer) { clearInterval(split.timer); split.timer = null; }
  if (split.section && root) {
    const before = splitInsertBeforeNode(index);
    if (before) root.insertBefore(split.section, before);
    else root.appendChild(split.section);
    split.section.classList.remove("popped");
    split.chart?.applyOptions?.({ autoSize: true });
  }
  split.window = null;
  try { win.close(); } catch { /* ignore */ }
  if (!split.section) {
    rebuildDetachedSplit(index);
    return;
  }
  updateSplitHeader(index);
  updateSplitActiveClasses();
  updateDetachedEmptyState();
  requestAnimationFrame(() => resizeSplit(index));
  renderAdvancedToolbar(ADVANCED?.symbol || "");
}

function toggleSplitWindow(index) {
  const split = SPLITS[index];
  if (!split) return;
  if (split.window) {
    dockSplit(index);
  } else {
    popOutSplit(index);
  }
}

function popOutSplit(index) {
  const split = SPLITS[index];
  const state = ADVANCED?.splits?.[index];
  if (!split || !state || !split.section) return;
  const win = window.open("", `rea-chart-${Date.now()}-${index}`,
    "popup=yes,width=1200,height=800");
  if (!win) {
    SCREEN.status = "Popup blocked — allow popups for this site to detach a chart.";
    renderScreenStatus();
    return;
  }
  const theme = document.documentElement.dataset.theme || "dark";
  const title = `${state.symbol} · ${splitIntervalLabel(state.interval)}`;
  win.document.write(`<!doctype html><html data-theme="${theme}"><head>
    <meta charset="utf-8"/><title>${htmlEsc(title)}</title>
    <link rel="stylesheet" href="${window.location.origin}/static/style.css"/></head>
    <body class="chart-popup-body"></body></html>`);
  win.document.close();
  win.document.body.appendChild(split.section);
  split.section.classList.add("popped");
  split.window = win;
  split.chart?.applyOptions?.({ autoSize: false });
  split.timer = setInterval(() => {
    if (!split.window) return;
    let closed = false;
    try { closed = split.window.closed; } catch { closed = true; }
    if (!closed) return;
    if (split.timer) { clearInterval(split.timer); split.timer = null; }
    split.window = null;
    split.section = null;
    rebuildDetachedSplit(index);
  }, 500);
  win.addEventListener("resize", () => resizeSplit(index));
  updateSplitHeader(index);
  updateSplitActiveClasses();
  updateDetachedEmptyState();
  activateSplit(index);
  renderAdvancedToolbar(ADVANCED?.symbol || "");
  requestAnimationFrame(() => {
    resizeSplit(index);
    try { win.focus(); } catch { /* ignore */ }
  });
}

/**
 * Render every docked (or, failing that, all) advanced-chart split panes into
 * one canvas — indicators, drawings, markers and all, exactly as displayed.
 * Returns the canvas or null when nothing is captureable.
 */
function captureAdvancedChartCanvas() {
  const docked = SPLITS.filter((split) => !split.window);
  const visible = docked.length ? docked : SPLITS;
  const shots = visible.map((split) => {
    try { return split.chart?.takeScreenshot?.() || null; } catch { return null; }
  }).filter(Boolean);
  let canvas = null;
  if (shots.length === 1) {
    canvas = shots[0];
  } else if (shots.length > 1) {
    const width = shots.reduce((total, shot) => total + shot.width, 0);
    const height = Math.max(...shots.map((shot) => shot.height));
    canvas = document.createElement("canvas");
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = currentTheme() === "light" ? "#ffffff" : "#161b22";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    let x = 0;
    for (const shot of shots) {
      ctx.drawImage(shot, x, 0);
      x += shot.width;
    }
  } else {
    canvas = activeSplit()?.host?.querySelector("canvas")
      || $("chart-modal-body")?.querySelector("canvas") || null;
  }
  return canvas || null;
}

function screenshotAdvancedChart() {
  const canvas = captureAdvancedChartCanvas();
  if (!canvas || typeof canvas.toDataURL !== "function") return;
  const raw = String(ADVANCED?.symbol || "chart");
  const safe = raw.replace(/[^A-Za-z0-9._-]+/g, "_");
  const link = document.createElement("a");
  const paneCount = SPLITS.filter((split) => !split.window).length
    || SPLITS.length || 1;
  link.download = `${safe}-${paneCount}charts.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

/* -------- chart → journal snapshot -------- */
let CHART_JOURNAL = { open: false, saving: false, bound: false, image: null };

/** Last bar currently visible on the split's chart (the day being viewed). */
function chartJournalVisibleBar(split) {
  const chart = split?.chart;
  const slice = chart?.__slice || [];
  if (!slice.length) return null;
  let toSec = null;
  try {
    const range = chart.timeScale?.().getVisibleRange?.();
    if (range?.to != null) toSec = chartTimeSeconds(range.to);
  } catch { /* fall back to the newest bar */ }
  if (toSec != null) {
    for (let i = slice.length - 1; i >= 0; i -= 1) {
      if (chartTimeSeconds(slice[i][0]) <= toSec) return slice[i];
    }
  }
  return slice[slice.length - 1];
}

/** Journal day for the chart as displayed (ET session date of the last
 *  visible bar), or today when nothing can be resolved. */
function chartJournalTargetDate() {
  const split = activeSplit();
  const bar = chartJournalVisibleBar(split);
  if (bar) {
    const interval = split?.chart?.__interval || ADVANCED?.interval || "daily";
    const date = markerDateFor(interval, bar[0]);
    if (journalValidDate(date)) return date;
  }
  return journalLocalDate();
}

/** Cap very wide captures so the upload stays reasonable. */
function chartJournalDataUrl(canvas) {
  const maxWidth = 3600;
  if (canvas.width <= maxWidth) return canvas.toDataURL("image/png");
  const scale = maxWidth / canvas.width;
  const out = document.createElement("canvas");
  out.width = maxWidth;
  out.height = Math.max(1, Math.round(canvas.height * scale));
  out.getContext("2d").drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

function chartJournalRenderDate() {
  const input = $("chart-journal-date");
  const head = $("chart-journal-symbol");
  if (!input || !head) return;
  const date = journalValidDate(input.value) ? input.value : "";
  const symbol = currentAdvancedSymbol() || "Chart";
  head.innerHTML = date
    ? `${htmlEsc(symbol)}${sugarMark(symbol)} → Journal for ${htmlEsc(date)}`
    : htmlEsc(symbol);
}

function chartJournalOpen() {
  const pop = $("chart-journal-pop");
  if (!pop) return;
  const canvas = captureAdvancedChartCanvas();
  CHART_JOURNAL.open = true;
  CHART_JOURNAL.saving = false;
  CHART_JOURNAL.image = canvas ? chartJournalDataUrl(canvas) : null;
  const save = $("chart-journal-save");
  if (save) save.disabled = !CHART_JOURNAL.image;
  pop.hidden = false;
  $("chart-journal-date").value = chartJournalTargetDate();
  chartJournalRenderDate();
  $("chart-journal-note").value = "";
  $("chart-journal-status").textContent = "";
  if (!canvas) chartJournalSetStatus("Could not capture the chart", true);
  $("chart-journal-note").focus();
}

function chartJournalClose() {
  const pop = $("chart-journal-pop");
  if (pop) pop.hidden = true;
  CHART_JOURNAL.open = false;
  CHART_JOURNAL.image = null;
}

function chartJournalSetStatus(text, isError) {
  const status = $("chart-journal-status");
  if (!status) return;
  status.textContent = text || "";
  status.classList.toggle("error", Boolean(isError));
}

/** Reflect the appended markdown in the journal view state without clobbering
 *  an in-progress draft: for a clean day adopt the server body; for a dirty
 *  draft keep the local text and append the same markdown so the next
 *  autosave persists the chart reference too. */
function chartJournalSyncEntry(date, markdown, entry) {
  if (JOURNAL.date !== date) return;
  if (JOURNAL.dirty) {
    JOURNAL.body += (JOURNAL.body.trim() ? "\n\n" : "") + markdown;
  } else {
    const body = String(entry?.body || markdown);
    JOURNAL.body = body;
    JOURNAL.savedBody = body;
    JOURNAL.savedAt = Number(entry?.updated_at) || 0;
    JOURNAL.loaded = true;
  }
  renderJournal(true);
}

function chartJournalMarkdown(date, chartUrl, symbol, note) {
  const lines = [`![${symbol} ${date} chart](${chartUrl})`];
  if (note) lines.push(note);
  return lines.join("\n");
}

async function chartJournalSave() {
  if (!CHART_JOURNAL.open || CHART_JOURNAL.saving) return;
  const date = $("chart-journal-date")?.value || "";
  if (!journalValidDate(date)) {
    chartJournalSetStatus("Pick a valid day", true);
    return;
  }
  if (!CHART_JOURNAL.image) {
    chartJournalSetStatus("Could not capture the chart", true);
    return;
  }
  const symbol = currentAdvancedSymbol() || "";
  const note = $("chart-journal-note").value;
  const save = $("chart-journal-save");
  CHART_JOURNAL.saving = true;
  if (save) save.disabled = true;
  chartJournalSetStatus("Saving…");
  try {
    const entry = await api("/api/journal-chart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, symbol, note, image: CHART_JOURNAL.image }),
    });
    chartJournalSyncEntry(
      date, chartJournalMarkdown(date, entry.chart_url, symbol, note), entry);
    chartJournalSetStatus("Saved to " + date);
    setTimeout(chartJournalClose, 600);
  } catch (err) {
    chartJournalSetStatus(`Not saved: ${err.message || err}`, true);
  } finally {
    CHART_JOURNAL.saving = false;
    if (save) save.disabled = false;
  }
}

function bindChartJournal() {
  if (CHART_JOURNAL.bound) return;
  CHART_JOURNAL.bound = true;
  $("chart-journal-close")?.addEventListener("click", chartJournalClose);
  $("chart-journal-save")?.addEventListener("click", () => {
    void chartJournalSave();
  });
  $("chart-journal-date")?.addEventListener("change", chartJournalRenderDate);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && CHART_JOURNAL.open) chartJournalClose();
  });
  window.addEventListener("pagehide", () => { CHART_JOURNAL.open = false; });
}

function screenSymbolChoices() {
  const symbols = new Set();
  for (const row of SCREEN.result?.rows || []) symbols.add(row.symbol);
  for (const list of SCREEN_LISTS || []) {
    for (const symbol of list.symbols || []) symbols.add(symbol);
  }
  return [...symbols].filter(Boolean).slice(0, 600);
}

function toggleAdvancedFullscreen() {
  const modal = $("chart-modal");
  if (!modal) return;
  modal.classList.toggle("maximized");
  const on = modal.classList.contains("maximized");
  const button = $("adv-fullscreen");
  if (button) {
    button.textContent = on ? "⤡" : "⛶";
    button.title = on ? "Exit fullscreen" : "Fullscreen";
  }
}

function updateAllSplitHeaders() {
  SPLITS.forEach((_, index) => updateSplitHeader(index));
}

function shareAdvancedSymbol(value) {
  if (!ADVANCED) return "";
  const symbol = String(value || "").trim().toUpperCase();
  if (!symbol) return ADVANCED.symbol || "";
  ADVANCED.symbol = symbol;
  for (const split of ADVANCED.splits || []) split.symbol = symbol;
  return symbol;
}

function redrawAllSplits() {
  if (!ADVANCED) return;
  ADVANCED.splits.forEach((_, index) => { void drawSplit(index); });
}

function applyAdvancedSymbol(value) {
  if (!ADVANCED) return;
  const previous = ADVANCED.symbol;
  const symbol = shareAdvancedSymbol(value);
  if (!symbol) return;
  if (previous !== symbol) {
    ADVANCED.row = null;
    ADVANCED.meta = null;
  }
  syncTopToActiveSplit();
  saveAdvancedSettings();
  updateTopHeader();
  updateAllSplitHeaders();
  renderAdvancedToolbar(symbol);
  redrawAllSplits();
  void ensureAdvancedMeta(symbol);
}

function setActiveSplitSymbol(value) {
  if (!ADVANCED) return;
  const symbol = String(value || "").trim().toUpperCase();
  if (!symbol) return;
  const shared = (ADVANCED.splits || []).every(
    (split) => split.symbol === symbol);
  if (symbol === ADVANCED.symbol && shared) return;
  applyAdvancedSymbol(symbol);
}

function templateDrawings(template) {
  if (Array.isArray(template?.drawings)) return template.drawings;
  if (template?.drawings?.items) return [template.drawings];
  return [];
}

function openChartLayoutDialog() {
  const modal = $("chart-layout-modal");
  if (!modal) return;
  const close = $("chart-layout-close");
  if (close) close.onclick = closeChartLayoutDialog;
  const save = $("chart-layout-save");
  if (save) save.onclick = saveChartLayoutFromCurrent;
  const reset = $("chart-layout-reset");
  if (reset) reset.onclick = resetAdvancedToGrid;
  modal.onclick = (event) => {
    if (event.target === modal) closeChartLayoutDialog();
  };
  const input = $("chart-layout-name");
  if (input) {
    input.value = ADVANCED?.templateName || "";
    input.onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveChartLayoutFromCurrent();
      }
    };
  }
  renderChartLayoutDialog();
  modal.hidden = false;
}

function closeChartLayoutDialog() {
  const modal = $("chart-layout-modal");
  if (modal) modal.hidden = true;
}

function renderChartLayoutDialog() {
  const layouts = loadChartLayouts();
  const symbol = currentAdvancedSymbol();
  const snapshot = chartLayoutSnapshot();
  const current = $("chart-layout-current");
  if (current && snapshot) {
    const currentDrawings = (snapshot.splits || []).map((split) => {
      const items = readChartDrawings(split.symbol, split.interval,
        split.chartType);
      return items.length ? {
        symbol: split.symbol, interval: split.interval,
        chartType: split.chartType, items,
      } : null;
    }).filter(Boolean);
    current.textContent = `Current: ${chartLayoutSummary(snapshot, currentDrawings)}`;
  }
  const list = $("chart-layout-list");
  if (!list) return;
  if (!layouts.templates.length) {
    list.innerHTML = `<p class="empty">No saved layouts yet. Name the current
      chart above and save it.</p>`;
    return;
  }
  list.innerHTML = layouts.templates.map((template) => {
    const isDefault = layouts.defaultId === template.id;
    const templateSplits = savedSplitList(template).slice(0, MAX_SPLITS)
      .map((raw, index) => normalizeSplitLayout(raw,
        index === 0 && symbol ? { symbol } : {}));
    if (symbol && templateSplits[0]) templateSplits[0].symbol = symbol;
    const drawings = templateDrawings(template)
      .filter((item) => item?.items?.length);
    const restorable = drawings.filter((item) => templateSplits.some(
      (split) => split.symbol === item.symbol
        && split.interval === item.interval
        && split.chartType === item.chartType));
    const restoreCount = restorable.reduce(
      (total, item) => total + item.items.length, 0);
    const drawingsLabel = drawings.length
      ? (restorable.length
        ? `<label class="chart-layout-drawings" title="Restore these drawings (replaces the matching charts' drawings)">
            <input type="checkbox" data-layout-drawings="${template.id}"
              checked/> Restore ${restoreCount} drawing${
                restoreCount === 1 ? "" : "s"}</label>`
        : `<span class="chart-layout-drawings" title="Saved for ${htmlEsc(
            drawings.map((item) => item.symbol).join(", "))}">
            ${drawings.reduce((total, item) => total + item.items.length, 0)}
            drawings · ${htmlEsc(drawings.map((item) => item.symbol).join(", "))}</span>`)
      : "";
    return `<div class="chart-layout-row${isDefault ? " default" : ""}">
      <span class="name">${htmlEsc(template.name)}</span>
      ${isDefault ? '<span class="chart-layout-badge">default</span>' : ""}
      <span class="summary">${htmlEsc(chartLayoutSummary(
        { splits: templateSplits }))}</span>
      ${drawingsLabel}
      <div class="chart-layout-actions">
        <button type="button" class="navbtn accent" data-layout-apply="${template.id}">Apply</button>
        <button type="button" class="navbtn" data-layout-update="${template.id}">Update</button>
        <button type="button" class="navbtn" data-layout-rename="${template.id}">Rename</button>
        <button type="button" class="navbtn" data-layout-default="${template.id}">${
          isDefault ? "Default ✓" : "Set default"}</button>
        <button type="button" class="navbtn" data-layout-delete="${template.id}">Delete</button>
      </div>
    </div>`;
  }).join("");
  const find = (id) => layouts.templates.find((item) => item.id === id);
  list.querySelectorAll("[data-layout-apply]").forEach((button) => {
    button.onclick = () => {
      const template = find(button.dataset.layoutApply);
      if (!template) return;
      const box = list.querySelector(
        `[data-layout-drawings="${template.id}"]`);
      applyChartLayout(template, Boolean(box?.checked));
    };
  });
  list.querySelectorAll("[data-layout-update]").forEach((button) => {
    button.onclick = () => updateChartLayout(button.dataset.layoutUpdate);
  });
  list.querySelectorAll("[data-layout-rename]").forEach((button) => {
    button.onclick = () => renameChartLayout(button.dataset.layoutRename);
  });
  list.querySelectorAll("[data-layout-default]").forEach((button) => {
    button.onclick = () => toggleDefaultChartLayout(button.dataset.layoutDefault);
  });
  list.querySelectorAll("[data-layout-delete]").forEach((button) => {
    button.onclick = () => deleteChartLayout(button.dataset.layoutDelete);
  });
}

function applyChartLayout(template, restoreDrawings = false) {
  const rawSplits = savedSplitList(template);
  if (!rawSplits.length) return;
  const symbol = currentAdvancedSymbol();
  const splits = rawSplits.slice(0, MAX_SPLITS).map((raw, index) =>
    normalizeSplitLayout(raw, index === 0 && symbol ? { symbol } : {}));
  if (symbol) splits[0].symbol = symbol;
  const sharedSymbol = symbol
    || splits.find((split) => split.symbol)?.symbol || "";
  for (const split of splits) split.symbol = sharedSymbol;
  ADVANCED = {
    ...splits[0],
    splits,
    active: 0,
    link: template.link !== undefined ? template.link !== false : true,
    templateName: template.name,
    indicatorParams: normalizeIndicatorParams(template.indicatorParams),
    drawTool: "cursor",
    chartAlerts: ADVANCED?.chartAlerts === true,
    navSymbols: ADVANCED?.navSymbols || [],
  };
  saveAdvancedSettings();
  if (restoreDrawings) {
    const shared = new Map();
    for (const item of templateDrawings(template)) {
      if (!item?.items?.length) continue;
      if (!splits.some((split) => split.symbol === item.symbol
          && split.interval === item.interval
          && split.chartType === item.chartType)) continue;
      const key = chartDrawingsKey(item.symbol, item.interval, item.chartType);
      const entry = shared.get(key) || {
        symbol: item.symbol, interval: item.interval,
        chartType: item.chartType, items: [],
      };
      const seen = new Set(entry.items.map((drawing) => JSON.stringify(drawing)));
      for (const drawing of item.items) {
        const marker = JSON.stringify(drawing);
        if (seen.has(marker)) continue;
        seen.add(marker);
        entry.items.push(drawing);
      }
      shared.set(key, entry);
    }
    for (const entry of shared.values()) {
      writeChartDrawings(entry.symbol, entry.interval, entry.chartType,
        entry.items);
    }
  }
  closeChartLayoutDialog();
  buildSplitStack();
}

function saveChartLayoutFromCurrent() {
  const snapshot = chartLayoutSnapshot();
  if (!snapshot) return;
  const input = $("chart-layout-name");
  const layouts = loadChartLayouts();
  const fallback = `Layout ${layouts.templates.length + 1}`;
  const name = String(input?.value || "").trim().slice(0, 40) || fallback;
  if (input) input.value = name;
  const drawings = (snapshot.splits || []).map((split) => {
    const items = readChartDrawings(split.symbol, split.interval,
      split.chartType);
    return items.length ? {
      symbol: split.symbol, interval: split.interval,
      chartType: split.chartType, items,
    } : null;
  }).filter(Boolean);
  const existing = layouts.templates.find(
    (item) => item.name.toLowerCase() === name.toLowerCase());
  const now = new Date().toISOString();
  if (existing) {
    existing.splits = snapshot.splits;
    existing.layout = snapshot.splits[0];
    existing.link = snapshot.link;
    existing.indicatorParams = snapshot.indicatorParams;
    existing.drawings = drawings;
    existing.updatedAt = now;
  } else {
    layouts.templates.push({
      id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name, createdAt: now, updatedAt: now,
      splits: snapshot.splits, layout: snapshot.splits[0],
      link: snapshot.link, indicatorParams: snapshot.indicatorParams,
      drawings,
    });
  }
  saveChartLayouts(layouts);
  if (ADVANCED) {
    ADVANCED.templateName = name;
    saveAdvancedSettings();
  }
  renderChartLayoutDialog();
  renderAdvancedToolbar(currentAdvancedSymbol());
}

function updateChartLayout(id) {
  const layouts = loadChartLayouts();
  const template = layouts.templates.find((item) => item.id === id);
  const snapshot = chartLayoutSnapshot();
  if (!template || !snapshot) return;
  const drawings = (snapshot.splits || []).map((split) => {
    const items = readChartDrawings(split.symbol, split.interval,
      split.chartType);
    return items.length ? {
      symbol: split.symbol, interval: split.interval,
      chartType: split.chartType, items,
    } : null;
  }).filter(Boolean);
  template.splits = snapshot.splits;
  template.layout = snapshot.splits[0];
  template.link = snapshot.link;
  template.indicatorParams = snapshot.indicatorParams;
  template.drawings = drawings;
  template.updatedAt = new Date().toISOString();
  saveChartLayouts(layouts);
  if (ADVANCED) {
    ADVANCED.templateName = template.name;
    saveAdvancedSettings();
  }
  renderChartLayoutDialog();
  renderAdvancedToolbar(currentAdvancedSymbol());
}

function renameChartLayout(id) {
  const layouts = loadChartLayouts();
  const template = layouts.templates.find((item) => item.id === id);
  if (!template) return;
  const requested = window.prompt("Layout name", template.name);
  const name = String(requested || "").trim().slice(0, 40);
  if (!name || name === template.name) return;
  if (layouts.templates.some((item) => item.id !== id
      && item.name.toLowerCase() === name.toLowerCase())) {
    window.alert("A layout with that name already exists.");
    return;
  }
  const previous = template.name;
  template.name = name;
  template.updatedAt = new Date().toISOString();
  saveChartLayouts(layouts);
  if (ADVANCED?.templateName === previous) {
    ADVANCED.templateName = name;
    saveAdvancedSettings();
    renderAdvancedToolbar(currentAdvancedSymbol());
  }
  renderChartLayoutDialog();
}

function deleteChartLayout(id) {
  const layouts = loadChartLayouts();
  const template = layouts.templates.find((item) => item.id === id);
  if (!template) return;
  layouts.templates = layouts.templates.filter((item) => item.id !== id);
  if (layouts.defaultId === id) layouts.defaultId = null;
  saveChartLayouts(layouts);
  if (ADVANCED?.templateName === template.name) {
    ADVANCED.templateName = "";
    saveAdvancedSettings();
    renderAdvancedToolbar(currentAdvancedSymbol());
  }
  renderChartLayoutDialog();
}

function toggleDefaultChartLayout(id) {
  const layouts = loadChartLayouts();
  if (!layouts.templates.some((item) => item.id === id)) return;
  layouts.defaultId = layouts.defaultId === id ? null : id;
  saveChartLayouts(layouts);
  renderChartLayoutDialog();
}

function resetAdvancedToGrid() {
  if (!ADVANCED) return;
  ADVANCED.interval = normalizeInterval(SCREEN.interval);
  ADVANCED.range = normalizeAdvancedRange(SCREEN.tf);
  ADVANCED.indicators = { ...SCREEN.chartIndicators };
  ADVANCED.chartViz = SCREEN.chartViz;
  ADVANCED.indicatorParams = defaultIndicatorParams();
  ADVANCED.templateName = "";
  shareAdvancedSymbol(ADVANCED.symbol);
  saveAdvancedSettings();
  closeChartLayoutDialog();
  updateSplitHeader(ADVANCED.active);
  redrawActiveSplit();
}

function renderAdvancedIndicatorParams() {
  const box = $("adv-ind-params");
  if (!box || !ADVANCED) return;
  const specs = indicatorParamSpecs().filter(
    (spec) => ADVANCED.indicators?.[spec.key]);
  if (!specs.length) {
    box.innerHTML = `<p class="src">Enable a configurable indicator to edit
      its parameters.</p>`;
    return;
  }
  const params = normalizeIndicatorParams(ADVANCED.indicatorParams);
  box.innerHTML = `<div class="adv-ind-params-head">
      <span>Parameters</span>
      <button type="button" class="chart-adv-btn" data-adv-ind-reset
        title="Restore the default parameter values">Reset</button>
    </div>
    ${specs.map((spec) => `<div class="adv-ind-param-group">
      <span class="adv-ind-param-name">${htmlEsc(spec.label)}</span>
      ${spec.fields.map((field) => `<label>${htmlEsc(field.label)}
        <input type="number" min="${field.min}" max="${field.max}" step="${field.step ?? 1}"
          value="${params[spec.key]?.[field.id] ?? field.defaultValue}"
          data-ind-param-group="${spec.key}"
          data-ind-param-field="${field.id}"
          aria-label="${htmlEsc(`${spec.label} ${field.label}`)}"/>
      </label>`).join("")}
    </div>`).join("")}`;
  box.querySelectorAll("[data-ind-param-group]").forEach((input) => {
    input.onchange = () => {
      const group = input.dataset.indParamGroup;
      const field = input.dataset.indParamField;
      const next = normalizeIndicatorParams(ADVANCED.indicatorParams);
      next[group][field] = input.value;
      ADVANCED.indicatorParams = normalizeIndicatorParams(next);
      input.value = ADVANCED.indicatorParams[group][field];
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit({ skipToolbar: true });
    };
  });
  const reset = box.querySelector("[data-adv-ind-reset]");
  if (reset) {
    reset.onclick = () => {
      ADVANCED.indicatorParams = defaultIndicatorParams();
      markAdvancedCustom();
      saveAdvancedSettings();
      renderAdvancedIndicatorParams();
      redrawActiveSplit({ skipToolbar: true });
    };
  }
}

const ADVANCED_DRAW_TOOLS = [
  ["cursor", "⌖", "Cursor / chart navigation"],
  ["trend", "╱", "Trend line"],
  ["hline", "―", "Horizontal line"],
  ["rect", "▭", "Rectangle"],
  ["fib", "F", "Fibonacci retracement"],
  ["measure", "↔", "Measure"],
  ["text", "T", "Text box"],
  ["marker", "⚑", "Mark a bar or drag a region"],
];

function hideChartDrawTools() {
  const host = $("chart-modal-draw-tools");
  if (!host) return;
  host.hidden = true;
  host.innerHTML = "";
}

function renderAdvancedDrawingTools() {
  const host = $("chart-modal-draw-tools");
  if (!host) return;
  if (!ADVANCED) {
    hideChartDrawTools();
    return;
  }
  host.hidden = false;
  host.innerHTML = `${ADVANCED_DRAW_TOOLS.map(([id, icon, title]) => (
    `<button type="button" class="chart-adv-btn draw-tool${
      (ADVANCED.drawTool || "cursor") === id ? " active" : ""}"
      data-draw-tool="${id}" title="${htmlEsc(title)}"
      aria-pressed="${(ADVANCED.drawTool || "cursor") === id}">${icon}</button>`
  )).join("")}
    <span class="draw-sep" aria-hidden="true"></span>
    <button type="button" class="chart-adv-btn" data-draw-undo
      title="Undo last drawing">↶</button>
    <button type="button" class="chart-adv-btn" data-draw-clear
      title="Clear drawings for this ticker">Clear</button>`;
  host.querySelectorAll("[data-draw-tool]").forEach((button) => {
    button.onclick = () => {
      const tool = button.dataset.drawTool || "cursor";
      ADVANCED.drawTool = tool;
      activeDrawings()?.setTool(tool === "marker" ? "cursor" : tool);
      activeMarkers()?.setTool(tool === "marker" ? "marker" : "cursor");
      applySplitTools();
      renderAdvancedDrawingTools();
    };
  });
  const undo = host.querySelector("[data-draw-undo]");
  if (undo) undo.onclick = () => activeDrawings()?.undo();
  const clear = host.querySelector("[data-draw-clear]");
  if (clear) clear.onclick = () => activeDrawings()?.clear();
}

function renderAdvancedToolbar(symbol) {
  const el = $("chart-modal-toolbar");
  if (!el || !ADVANCED) return;
  const choices = screenSymbolChoices();
  const splitCount = ADVANCED.splits?.length || 1;
  const splits = [1, 2, 3].map((count) => `<button type="button"
    class="chart-adv-btn${splitCount === count ? " active" : ""}"
    data-adv-splits="${count}" title="${count} chart${count === 1 ? "" : "s"}">${count}</button>`).join("");
  const ranges = ADVANCED_RANGES.map(([id, label]) => `<button type="button"
    class="chart-adv-btn${ADVANCED.range === id ? " active" : ""}"
    data-adv-range="${id}">${label}</button>`).join("");
  const intervals = [
    ["5m", "5m"], ["15m", "15m"], ["30m", "30m"], ["1h", "1h"],
    ["2h", "2h"], ["195m", "195m"], ["daily", "D"], ["weekly", "W"],
  ].map(([id, label]) => {
    const disabled = isIntradayTimeframe(id) && !intradayAvailable();
    return `<button type="button" class="chart-adv-btn${
      ADVANCED.interval === id ? " active" : ""}"
      data-adv-interval="${id}"${disabled ? " disabled" : ""}>${label}</button>`;
  }).join("");
  const types = ADVANCED_TYPES.map(([id, label]) => `<button type="button"
    class="chart-adv-btn${ADVANCED.chartType === id ? " active" : ""}"
    data-adv-type="${id}">${label}</button>`).join("");
  const detachedSplits = SPLITS.filter((split) => split.window);
  const detached = detachedSplits.length
    ? `<div class="chart-adv-group chart-adv-detached">
        <span class="adv-label">Detached</span>
        ${detachedSplits.map((split) => {
          const index = split.index;
          const state = ADVANCED.splits[index] || {};
          return `<button type="button" class="chart-adv-btn${
            ADVANCED.active === index ? " active" : ""}"
            data-detached-focus="${index}"
            title="Focus ${htmlEsc(state.symbol)} in its window">⧉ ${
              htmlEsc(state.symbol)} ${htmlEsc(splitIntervalLabel(state.interval))}</button>
            <button type="button" class="chart-adv-btn"
              data-detached-dock="${index}"
              title="Dock ${htmlEsc(state.symbol)} back into the layout">↩</button>`;
        }).join("")}
      </div>` : "";
  const renko = ADVANCED.chartType === "renko" ? `
    <label>Brick
      <select id="adv-renko-mode">
        <option value="atr" ${ADVANCED.renko.mode === "atr" ? "selected" : ""}>ATR 14</option>
        <option value="percent" ${ADVANCED.renko.mode === "percent" ? "selected" : ""}>Percent</option>
        <option value="absolute" ${ADVANCED.renko.mode === "absolute" ? "selected" : ""}>Absolute</option>
      </select>
      <input id="adv-renko-value" type="number" step="any" min="0"
        value="${Number(ADVANCED.renko.value) || 1}" ${
          ADVANCED.renko.mode === "atr" ? "disabled" : ""}
        title="Brick size (percent or price units)"/>
    </label>` : "";
  el.innerHTML = `
    <div class="chart-adv-group chart-adv-symbol">
      <button type="button" class="chart-adv-btn icon" data-adv-step="-1"
        title="Previous chart">◀</button>
      <input id="adv-symbol" list="adv-symbols" value="${htmlEsc(symbol)}"
        spellcheck="false" autocomplete="off" aria-label="Symbol"/>
      <datalist id="adv-symbols">${choices.map((value) =>
        `<option value="${htmlEsc(value)}"></option>`).join("")}</datalist>
      <button type="button" class="chart-adv-btn icon" data-adv-step="1"
        title="Next chart">▶</button>
    </div>
    <div class="chart-adv-group chart-adv-splits">
      <span class="adv-label">Splits</span>${splits}
      <label title="Synchronize the crosshair across charts"><input
        type="checkbox" id="adv-link" ${
          ADVANCED.link !== false ? "checked" : ""}/> Link</label>
    </div>
    ${detached}
    <div class="chart-adv-group">${ranges}</div>
    <div class="chart-adv-group">${intervals}</div>
    <div class="chart-adv-group">${types}</div>
    <label>Color
      <select id="adv-viz" ${ADVANCED.chartType === "renko" ? "disabled" : ""}>
        ${ADVANCED_VIZ_DEFS.map(
          ([id, label]) => `<option value="${id}"
            ${ADVANCED.chartViz === id ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </label>
    <label title="${ADVANCED.chartType === "renko" ? "Volume is not available on Renko" : "Show the volume pane"}"><input type="checkbox" id="adv-volume"
      ${ADVANCED.volume ? "checked" : ""} ${ADVANCED.chartType === "renko" ? "disabled" : ""}/> Vol</label>
    <label title="${ADVANCED.chartType === "renko" ? "Alert highlights are not available on Renko" : "Highlight alert/formula bars"}"><input type="checkbox"
      id="adv-highlight" ${ADVANCED.highlight ? "checked" : ""} ${ADVANCED.chartType === "renko" ? "disabled" : ""}/> Alerts</label>
    <label title="${ADVANCED.chartType === "renko" ? "Pane alerts are not available on Renko" : "Shade alert bars on each indicator pane"}"><input type="checkbox"
      id="adv-pane-alerts" ${ADVANCED.chartAlerts ? "checked" : ""} ${ADVANCED.chartType === "renko" ? "disabled" : ""}/> Pane alerts</label>
    ${renko}
    <button type="button" class="chart-adv-btn" id="adv-layouts"
      title="Save or apply chart layouts">▤ ${
        htmlEsc((ADVANCED.templateName || "Layouts").slice(0, 20))}</button>
    <details class="adv-ind-pop">
      <summary class="chart-adv-btn">Indicators</summary>
      <div class="adv-ind-panel">
        ${SCREEN_INDICATOR_DEFS.map(([id, label]) => `<label class="adv-ind-row">
          <input type="checkbox" data-adv-ind="${id}"
            ${ADVANCED.indicators[id] ? "checked" : ""}/> ${label}</label>`).join("")}
        <div id="adv-ind-params" class="adv-ind-params"></div>
        <button type="button" class="chart-adv-btn" id="adv-ind-clear">Clear all</button>
      </div>
    </details>
    <span class="adv-spacer"></span>
    <button type="button" class="chart-adv-btn icon" id="adv-fullscreen"
      title="Fullscreen">⛶</button>
    <button type="button" class="chart-adv-btn icon" id="adv-screenshot"
      title="Download PNG">⤓</button>
    <button type="button" class="chart-adv-btn icon" id="adv-journal"
      title="Add this chart to the Journal">📓</button>`;

  el.querySelectorAll("[data-adv-step]").forEach((button) => {
    button.onclick = () => navigateScreenChart(Number(button.dataset.advStep));
  });
  const input = $("adv-symbol");
  if (input) {
    const apply = () => setActiveSplitSymbol(input.value);
    input.onkeydown = (event) => {
      if (event.key === "Enter") { event.preventDefault(); apply(); }
    };
    input.onblur = apply;
  }
  el.querySelectorAll("[data-adv-splits]").forEach((button) => {
    button.onclick = () => setSplitCount(Number(button.dataset.advSplits));
  });
  el.querySelectorAll("[data-detached-focus]").forEach((button) => {
    button.onclick = () => {
      const index = Number(button.dataset.detachedFocus);
      activateSplit(index);
      try { SPLITS[index]?.window?.focus(); } catch { /* ignore */ }
    };
  });
  el.querySelectorAll("[data-detached-dock]").forEach((button) => {
    button.onclick = () => dockSplit(Number(button.dataset.detachedDock));
  });
  const link = $("adv-link");
  if (link) {
    link.onchange = () => {
      ADVANCED.link = link.checked;
      saveAdvancedSettings();
      if (!ADVANCED.link) clearSplitCrosshairs();
    };
  }
  el.querySelectorAll("[data-adv-range]").forEach((button) => {
    button.onclick = () => {
      ADVANCED.range = button.dataset.advRange;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  });
  el.querySelectorAll("[data-adv-interval]").forEach((button) => {
    button.onclick = () => {
      ADVANCED.interval = normalizeInterval(button.dataset.advInterval);
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  });
  el.querySelectorAll("[data-adv-type]").forEach((button) => {
    button.onclick = () => {
      ADVANCED.chartType = button.dataset.advType === "renko"
        ? "renko" : "candles";
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  });
  const viz = $("adv-viz");
  if (viz) {
    viz.onchange = () => {
      ADVANCED.chartViz = viz.value;
      if (ADVANCED.chartViz !== "off") ADVANCED.indicators.guppy = false;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  }
  const volume = $("adv-volume");
  if (volume) {
    volume.onchange = () => {
      ADVANCED.volume = volume.checked;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  }
  const highlight = $("adv-highlight");
  if (highlight) {
    highlight.onchange = () => {
      ADVANCED.highlight = highlight.checked;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  }
  const paneAlerts = $("adv-pane-alerts");
  if (paneAlerts) {
    paneAlerts.onchange = () => {
      ADVANCED.chartAlerts = paneAlerts.checked;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  }
  const brickMode = $("adv-renko-mode");
  if (brickMode) {
    brickMode.onchange = () => {
      ADVANCED.renko.mode = brickMode.value;
      if (ADVANCED.renko.mode === "percent"
          && !(Number(ADVANCED.renko.value) > 0)) ADVANCED.renko.value = 1;
      markAdvancedCustom();
      saveAdvancedSettings();
      redrawActiveSplit();
    };
  }
  const brickValue = $("adv-renko-value");
  if (brickValue) {
    brickValue.onchange = () => {
      const value = Number(brickValue.value);
      if (Number.isFinite(value) && value > 0) {
        ADVANCED.renko.value = value;
        markAdvancedCustom();
        saveAdvancedSettings();
        redrawActiveSplit();
      }
    };
  }
  const layoutsButton = $("adv-layouts");
  if (layoutsButton) layoutsButton.onclick = openChartLayoutDialog;
  renderAdvancedDrawingTools();
  el.querySelectorAll("[data-adv-ind]").forEach((input) => {
    input.onchange = () => {
      const key = input.dataset.advInd;
      if (!key) return;
      ADVANCED.indicators[key] = input.checked;
      if (key === "guppy" && input.checked) ADVANCED.chartViz = "off";
      markAdvancedCustom();
      saveAdvancedSettings();
      renderAdvancedIndicatorParams();
      redrawActiveSplit({ skipToolbar: true });
    };
  });
  const indClear = $("adv-ind-clear");
  if (indClear) {
    indClear.onclick = () => {
      for (const key of Object.keys(ADVANCED.indicators)) {
        ADVANCED.indicators[key] = false;
      }
      markAdvancedCustom();
      saveAdvancedSettings();
      renderAdvancedIndicatorParams();
      redrawActiveSplit({ skipToolbar: true });
    };
  }
  const fullscreen = $("adv-fullscreen");
  if (fullscreen) {
    fullscreen.onclick = toggleAdvancedFullscreen;
    if ($("chart-modal")?.classList.contains("maximized")) {
      fullscreen.textContent = "⤡";
      fullscreen.title = "Exit fullscreen";
    }
  }
  const screenshot = $("adv-screenshot");
  if (screenshot) screenshot.onclick = screenshotAdvancedChart;
  const journal = $("adv-journal");
  if (journal) journal.onclick = () => {
    bindChartJournal();
    chartJournalOpen();
  };
  renderAdvancedIndicatorParams();
}

function openChartCardAdvanced(card, symbol, overrides = {}) {
  const name = String(symbol || "").trim().toUpperCase();
  if (!name) return;
  const chart = card?.querySelector?.("[data-screen-chart]");
  const stocks = Boolean(card?.closest?.("#stocks-charts-results"));
  const interval = chart?.dataset?.screenChartInterval
    || (stocks ? STOCKS.chartInterval : SCREEN.interval);
  const tf = stocks
    ? (stockCammoChartRange(STOCKS.tab, interval)
      || stockRoboChartRange(STOCKS.tab, interval)
      || STOCKS.chartTf)
    : SCREEN.tf;
  const indicators = stocks
    ? stockChartIndicators(STOCKS.tab) : SCREEN.chartIndicators;
  const host = card?.closest?.("#stocks-charts-results, #screen-results");
  const navSymbols = cleanChartNavSymbols(
    [...(host?.querySelectorAll?.("[data-screen-chart]") || [])]
      .map((node) => node.dataset.screenChart));
  void openScreenChartModal(name, {
    interval, tf, indicators, chartViz: "off", navSymbols, ...overrides,
  });
}

async function openScreenChartModal(symbol, options = {}) {
  const modal = $("chart-modal");
  const body = $("chart-modal-body");
  if (!modal || !body) return;
  const cleanSymbol = String(symbol || "").trim().toUpperCase();
  const wasHidden = modal.hidden;
  if (wasHidden || options.reseed) {
    screenModalToken += 1;
    let seedError = null;
    const seedOptions = { ...options, symbol: cleanSymbol };
    try {
      ADVANCED = seedAdvanced(seedOptions);
    } catch (err) {
      console.error("[viewer] advanced chart layout failed", err);
      seedError = err;
      try {
        localStorage.removeItem(ADVANCED_KEY);
        localStorage.removeItem(ADVANCED_LAYOUTS_KEY);
      } catch { /* storage is best effort */ }
      try {
        ADVANCED = seedAdvanced({ ...seedOptions, forceLayout: true });
      } catch (retry) {
        console.error("[viewer] advanced chart layout retry failed", retry);
        seedError = retry;
        ADVANCED = null;
      }
    }
    modal.querySelector(".chart-modal-box")?.classList.add("splits-mode");
    const toolbar = $("chart-modal-toolbar");
    if (toolbar) toolbar.hidden = false;
    modal.hidden = false;
    if (!ADVANCED) {
      body.innerHTML = `<p class="empty">Advanced chart unavailable: ${
        htmlEsc(seedError?.message || seedError || "unknown error")}</p>`;
      return;
    }
    ADVANCED.navSymbols = cleanChartNavSymbols(options.navSymbols);
    try {
      buildSplitStack();
    } catch (err) {
      console.error("[viewer] advanced chart render failed", err);
      body.innerHTML = `<p class="empty">Advanced chart unavailable: ${
        htmlEsc(err?.message || err)}</p>`;
      return;
    }
    void ensureAdvancedMeta(cleanSymbol, options.row);
    void loadScreenLists().then(() => {
      if (modal.hidden) return;
      updateTopHeader();
      updateAllSplitHeaders();
      refreshScreenChartLabels();
    });
    modal.querySelector(".chart-modal-box")?.focus?.({ preventScroll: true });
    return;
  }
  if (cleanSymbol && cleanSymbol !== ADVANCED.symbol) {
    applyAdvancedSymbol(cleanSymbol);
  }
}

function hideScreenHover() {
  if (SCREEN.hoverTimer) {
    window.clearTimeout(SCREEN.hoverTimer);
    SCREEN.hoverTimer = null;
  }
  const card = $("screen-hover-card");
  if (card) card.hidden = true;
  if (SCREEN.hoverChart) {
    try { SCREEN.hoverChart.remove(); } catch { /* already removed */ }
    SCREEN.hoverChart = null;
  }
  SCREEN.hoverSymbol = null;
}

function scheduleScreenHover(symbol, link) {
  if (window.matchMedia?.("(hover: none)").matches) return;
  hideScreenHover();
  SCREEN.hoverSymbol = symbol;
  SCREEN.hoverTimer = window.setTimeout(() => {
    SCREEN.hoverTimer = null;
    void showScreenHover(symbol, link);
  }, 250);
}

async function showScreenHover(symbol, link) {
  if (!$("chart-modal")?.hidden || SCREEN.hoverSymbol !== symbol) return;
  const generation = SCREEN.barsGeneration;
  const card = $("screen-hover-card");
  const chartHost = $("screen-hover-chart");
  if (!card || !chartHost) return;
  const row = (SCREEN.result?.rows || []).find((item) => item.symbol === symbol);
  $("screen-hover-symbol").innerHTML =
    `${htmlEsc(symbol)}${sugarMark(symbol)}`;
  $("screen-hover-quote").textContent = row && typeof row.last === "number"
    ? `${row.last.toFixed(2)} · ${row.chg1d == null ? "—" : `${Math.abs(row.chg1d).toFixed(0)}%`}`
    : "";
  card.hidden = false;
  const rect = link.getBoundingClientRect();
  const width = 380;
  const height = 274;
  const left = rect.right + 10 + width <= window.innerWidth
    ? rect.right + 10 : Math.max(8, rect.left - width - 10);
  const top = Math.min(Math.max(8, rect.top), window.innerHeight - height - 8);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  chartHost.innerHTML = "";
  const chart = await drawSymbolChart(
    chartHost, symbol, "daily", SCREEN.tf,
    { guppy: false, zvr: true, efvr: false,
      macd: false, dss: false, rt: false, rsiRoc: false, rs: false },
    { height: 230, asOf: screenHistoricalAsOf() });
  if (!chart || SCREEN.hoverSymbol !== symbol
      || generation !== SCREEN.barsGeneration) {
    try { chart?.remove(); } catch { /* superseded */ }
    return;
  }
  SCREEN.hoverChart = chart;
}

function setupScreenCharts() {
  disposeScreenCharts();
  const containers = [...document.querySelectorAll("[data-screen-chart]")];
  if (!window.LightweightCharts) {
    containers.forEach((container) => {
      container.innerHTML = "<p class='empty'>chart library unavailable</p>";
    });
    return;
  }
  const navSymbols = screenSortedRows().map((row) => row.symbol);
  if (!("IntersectionObserver" in window)) {
    containers.forEach((container) => { void drawScreenChart(container); });
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      void drawScreenChart(entry.target);
    }
  }, { rootMargin: "300px 0px" });
  containers.forEach((container) => observer.observe(container));
  SCREEN.observer = observer;
}

function screenPageCount(total) {
  return Math.max(1, Math.ceil((Number(total) || 0) / SCREEN.pageSize));
}

function screenPageRows(rows) {
  const pages = screenPageCount(rows.length);
  SCREEN.page = Math.min(Math.max(1, Number(SCREEN.page) || 1), pages);
  const start = (SCREEN.page - 1) * SCREEN.pageSize;
  return rows.slice(start, start + SCREEN.pageSize);
}

function exportScreenCsv(symbols) {
  const list = [...new Set((symbols || []).filter(Boolean))];
  if (!list.length) {
    SCREEN.status = "Nothing to export";
    renderScreenStatus();
    return;
  }
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    + `-${String(now.getDate()).padStart(2, "0")}`;
  const filename = `${screenExportName()}_${today}.csv`;
  const blob = new Blob([`${list.join(",")}\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  SCREEN.status = `Exported ${list.length} symbol${list.length === 1 ? "" : "s"}`;
  renderScreenStatus();
}

const SCREEN_FILTER_SIGNATURE_KEYS = [
  "timeframe", "watchlists", "sectors", "sections", "themes",
  "minPrice", "maxPrice", "minMarketCap", "maxMarketCap",
  "minChg1d", "maxChg1d", "minChg1w", "maxChg1w",
  "minChg1m", "maxChg1m", "minChg3m", "maxChg3m",
  "minChg6m", "maxChg6m", "minChg1y", "maxChg1y",
  "minRsRating", "maxRsRating", "minRsiRoc", "maxRsiRoc",
  "alerts", "alertMode", "lookback",
  "ep9Window", "ep9Mode", "ep9Volume", "ep9Move", "ep9MinPrice",
  "ep9Partial", "ep9MinCount", "formula", "formulaMin",
];

function screenFilterSignature(filters) {
  return SCREEN_FILTER_SIGNATURE_KEYS.map(
    (key) => [key, filters?.[key] ?? null]);
}

/** Applied-filter chips describing the current result table. */
function screenFilterChips(filters) {
  const chips = [];
  const push = (label, clear, title) => chips.push({ label, clear, title });
  const range = (low, high, label, lowKey, highKey) => {
    if (low == null && high == null) return;
    const text = low != null && high != null ? `${low}–${high}`
      : low != null ? `≥ ${low}` : `≤ ${high}`;
    push(`${label} ${text}`, { [lowKey]: null, [highKey]: null });
  };
  const timeframe = normalizeTimeframe(filters?.timeframe);
  if (timeframe !== "daily") {
    push(`Timeframe ${timeframe}`, { timeframe: "daily" });
  }
  const watchlists = filters?.watchlists || [];
  watchlists.slice(0, 2).forEach((key) => {
    push(`Watchlist ${screenUniverseWatchlistName(key)}`,
      { watchlists: watchlists.filter((item) => item !== key) });
  });
  if (watchlists.length > 2) {
    push(`+${watchlists.length - 2} more watchlists`,
      { watchlists: watchlists.slice(0, 2) });
  }
  const multi = (values, key, label) => {
    const list = values || [];
    list.slice(0, 2).forEach((value) => {
      push(`${label} ${value}`, { [key]: list.filter((item) => item !== value) });
    });
    if (list.length > 2) {
      push(`+${list.length - 2} more ${label.toLowerCase()}s`, { [key]: list.slice(0, 2) });
    }
  };
  multi(filters?.sectors, "sectors", "Sector");
  multi(filters?.sections, "sections", "Industry");
  multi(filters?.themes, "themes", "Theme");
  range(filters?.minPrice, filters?.maxPrice, "Price", "minPrice", "maxPrice");
  range(filters?.minMarketCap, filters?.maxMarketCap, "Mkt cap",
    "minMarketCap", "maxMarketCap");
  for (const [window, low, high] of [
    ["1D", "minChg1d", "maxChg1d"], ["1W", "minChg1w", "maxChg1w"],
    ["1M", "minChg1m", "maxChg1m"], ["3M", "minChg3m", "maxChg3m"],
    ["6M", "minChg6m", "maxChg6m"], ["1Y", "minChg1y", "maxChg1y"],
  ]) {
    range(filters?.[low], filters?.[high], `${window} %`, low, high);
  }
  range(filters?.minRsRating, filters?.maxRsRating, "RS",
    "minRsRating", "maxRsRating");
  range(filters?.minRsiRoc, filters?.maxRsiRoc, "RSI_ROC",
    "minRsiRoc", "maxRsiRoc");
  const alerts = filters?.alerts || [];
  if (alerts.length) {
    push(`${alerts.length} alert${alerts.length === 1 ? "" : "s"}`,
      { alerts: [] });
  }
  if (filters?.ep9Window) {
    push(`Sugar Baby ${filters.ep9Window}`, { ep9Window: "" });
  }
  if (filters?.formula) {
    const text = filters.formula.length > 28
      ? `${filters.formula.slice(0, 28)}…` : filters.formula;
    push(`ƒx ${text}`, { formula: "" }, filters.formula);
  }
  if (SCREEN.result?.historical) {
    push(`As of ${SCREEN.result.asOf}`, null);
  }
  const globalApplied = SCREEN.result?.global_applied
    ?? (SCREENS.global_config?.enabled !== false
      && Boolean(SCREENS.global_config?.formula));
  if (globalApplied) {
    push("Global on", null, SCREENS.global_config?.formula || "");
  }
  return chips;
}

function renderScreenFilterChips() {
  const el = $("screen-filter-chips");
  if (!el) return;
  if (!SCREEN.result) {
    el.innerHTML = "";
    return;
  }
  const applied = SCREEN.result.filters || SCREEN.filters;
  const chips = screenFilterChips(applied);
  const dirty = JSON.stringify(screenFilterSignature(screenFiltersFromForm()))
    !== JSON.stringify(screenFilterSignature(applied));
  el.innerHTML = chips.map((chip) => `
    <span class="screen-chip"${chip.title ? ` title="${htmlEsc(chip.title)}"` : ""}>
      ${htmlEsc(chip.label)}${chip.clear ? `<button type="button"
        data-chip-clear="${htmlEsc(JSON.stringify(chip.clear))}"
        aria-label="Remove this filter">×</button>` : ""}
    </span>`).join("")
    + (dirty ? `<span class="screen-chip warn">Filters changed · Run to update</span>` : "");
  el.querySelectorAll("[data-chip-clear]").forEach((button) => {
    button.onclick = () => {
      const clear = JSON.parse(button.dataset.chipClear || "{}");
      SCREEN.filters = { ...screenFiltersFromForm(), ...clear };
      markScreenDirty();
      renderScreenForm();
      renderScreenSignals();
      void runScreen();
    };
  });
}

function screenSortedRows(rows = SCREEN.result?.rows || []) {
  const query = SCREEN.query.trim().toLowerCase();
  const source = query
    ? rows.filter((row) => `${row.symbol} ${(row.sectors || [])[0] || ""} ${(row.sections || [])[0] || ""}`
      .toLowerCase().includes(query))
    : rows;
  const key = SCREEN.sortKey;
  const dir = SCREEN.sortDir === "asc" ? 1 : -1;
  return [...source].sort((a, b) => {
    const av = screenRowValue(a, key);
    const bv = screenRowValue(b, key);
    if (av == null && bv == null) return a.symbol.localeCompare(b.symbol);
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === "number" && typeof bv === "number") {
      const diff = (av - bv) * dir;
      if (diff !== 0) return diff;
      if (key === "raviHeatChange") {
        const al = a.raviLow;
        const bl = b.raviLow;
        if (al !== bl) {
          if (al == null) return 1;
          if (bl == null) return -1;
          return al - bl;
        }
        const ah = a.raviAlert?.highAboveZero ? 1 : 0;
        const bh = b.raviAlert?.highAboveZero ? 1 : 0;
        if (ah !== bh) return bh - ah;
        return a.symbol.localeCompare(b.symbol);
      }
      if (key === "raviLow") {
        const ah = a.raviAlert?.highAboveZero ? 1 : 0;
        const bh = b.raviAlert?.highAboveZero ? 1 : 0;
        if (ah !== bh) return (bh - ah) * dir;
        return a.symbol.localeCompare(b.symbol);
      }
      return 0;
    }
    return String(av).localeCompare(String(bv)) * dir;
  });
}

function cleanChartNavSymbols(symbols) {
  if (!Array.isArray(symbols)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of symbols) {
    const symbol = String(raw || "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-=]{0,11}$/.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push(symbol);
    if (out.length >= 5000) break;
  }
  return out;
}

function chartNavStep(symbols, current, step) {
  const list = Array.isArray(symbols) ? symbols.filter(Boolean) : [];
  const index = list.indexOf(current);
  if (index < 0) return null;
  const target = list[Math.max(0, Math.min(list.length - 1, index + step))];
  return target && target !== current ? target : null;
}

function navigateScreenChart(step) {
  const modal = $("chart-modal");
  if (!modal || modal.hidden) return false;
  const current = $("chart-modal-title")?.textContent || ADVANCED?.symbol || "";
  const symbols = Array.isArray(ADVANCED?.navSymbols)
    && ADVANCED.navSymbols.length
    ? ADVANCED.navSymbols
    : screenSortedRows().map((row) => row.symbol);
  const target = chartNavStep(symbols, current, step);
  if (target) {
    if (ADVANCED) ADVANCED.navDirection = step < 0 ? -1 : 1;
    void openScreenChartModal(target);
  }
  return true;
}

function renderScreenResults(options = {}) {
  const el = $("screen-results");
  if (!el) return;
  if (!el.dataset.advancedDouble) {
    el.dataset.advancedDouble = "1";
    el.addEventListener("dblclick", (event) => {
      if (event.defaultPrevented) return;
      if (event.target.closest("button, a, input, select, textarea, [role=button]")) return;
      const card = event.target.closest(".screen-chart-card");
      const chart = card?.querySelector("[data-screen-chart]");
      if (!card || !chart) return;
      event.preventDefault();
      openChartCardAdvanced(card, chart.dataset.screenChart);
    });
    el.addEventListener("click", (event) => {
      const button = event.target.closest("[data-advanced-chart]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      openChartCardAdvanced(button.closest(".screen-chart-card"),
        button.dataset.advancedChart);
    });
  }
  hideScreenHover();
  disposeScreenCharts();
  const result = SCREEN.result;
  if (!result) {
    el.innerHTML = `<p class="empty">Set filters and press Run.</p>`;
    const chips = $("screen-filter-chips");
    if (chips) chips.innerHTML = "";
    return;
  }
  const showRavi = (SCREEN.filters.alerts || []).includes("ravi.hmaLowHigh");
  if (!showRavi && (SCREEN.sortKey === "raviLow"
      || SCREEN.sortKey === "raviHeatChange")) {
    SCREEN.sortKey = "rsRating";
    SCREEN.sortDir = "desc";
  }
  const rows = screenSortedRows();
  const key = SCREEN.sortKey;
  const selected = new Set(SCREEN.selection);
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.symbol));
  const syncSelection = () => {
    const selectedNow = new Set(SCREEN.selection);
    el.querySelectorAll(".screen-chart-card").forEach((card) => {
      const symbol = card.querySelector("[data-screen-chart]")?.dataset.screenChart;
      if (!symbol) return;
      card.classList.toggle("selected", selectedNow.has(symbol));
      const box = card.querySelector("[data-screen-pick]");
      if (box) box.checked = selectedNow.has(symbol);
    });
    const all = rows.length > 0
      && rows.every((row) => selectedNow.has(row.symbol));
    const count = el.querySelector(".screen-count");
    if (count) {
      count.textContent = count.textContent.replace(
        /^\d+ selected/, `${SCREEN.selection.length} selected`);
    }
    const addScreen = $("screen-add-screen");
    if (addScreen) {
      const name = screenWatchlistName();
      addScreen.disabled = !SCREEN.selection.length;
      addScreen.title = SCREEN.selection.length
        ? `Add ${SCREEN.selection.length} selected to “${name}”`
        : "Select charts first";
    }
    const clearSelection = $("screen-clear-selection");
    if (clearSelection) clearSelection.disabled = !SCREEN.selection.length;
  };
  const arrow = (name) => key === name ? (SCREEN.sortDir === "asc" ? " ▲" : " ▼") : "";
  const pct = screenPct;
  const num = (value, digits = 1) => typeof value === "number" ? value.toFixed(digits) : "—";
  const adr = (value) => typeof value === "number" ? `${value.toFixed(1)}%` : "—";
  const volume = (value) => {
    if (typeof value !== "number") return "—";
    if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
    if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return value.toFixed(0);
  };
  const cap = (value) => {
    if (typeof value !== "number") return "—";
    if (value >= 1e12) return (value / 1e12).toFixed(2) + "T";
    if (value >= 1e9) return (value / 1e9).toFixed(2) + "B";
    if (value >= 1e6) return (value / 1e6).toFixed(1) + "M";
    return value.toFixed(0);
  };
  const showFormula = SCREEN.filters.formula_kind === "number"
    && Boolean(SCREEN.filters.formula);
  const showEp9 = Boolean(SCREEN.filters.ep9Window);
  const ep9Cell = (row, window) => row.ep9
    ? `${row.ep9[`bull${window}`]} / ${row.ep9[`bear${window}`]}`
    : "—";
  const raviCell = (row) => {
    const alert = row.raviAlert || {};
    const low = typeof alert.lowValue === "number" ? alert.lowValue.toFixed(2) : "—";
    const high = typeof alert.highValue === "number" ? alert.highValue.toFixed(2) : "—";
    const heat = typeof alert.heatChange === "number"
      ? `${alert.heatChange >= 0 ? "+" : ""}${alert.heatChange.toFixed(0)}`
      : "—";
    const highClass = alert.highAboveZero ? "up" : "";
    return `Δ${heat} · ${low} / <span class="${highClass}">${high}</span>`;
  };
  const header = (name, label, numeric = false) =>
    `<th class="${numeric ? "num" : ""}"><button type="button" data-screen-sort="${name}">${label}${arrow(name)}</button></th>`;
  const plainHeader = (label, numeric = false) =>
    `<th class="${numeric ? "num" : ""}">${label}</th>`;
  const pageRows = screenPageRows(rows);
  const pageStart = rows.length ? (SCREEN.page - 1) * SCREEN.pageSize + 1 : 0;
  const pageEnd = Math.min(rows.length, SCREEN.page * SCREEN.pageSize);
  const pageSelected = pageRows.length > 0
    && pageRows.every((row) => selected.has(row.symbol));
  const columns = SCREEN.columns;
  const adrLabel = SCREEN.filters.timeframe === "weekly" ? "ADR (W)"
    : isIntradayTimeframe(SCREEN.filters.timeframe)
      ? `ADR (${SCREEN.filters.timeframe})` : "ADR";
  const sortKeys = {
    symbol: "symbol", sector: "sector", section: "section", last: "last",
    marketCap: "marketCap", chg1d: "chg1d", volume: "volume",
    chg1w: "chg1w", chg1m: "chg1m", chg3m: "chg3m", chg6m: "chg6m",
    chg1y: "chg1y", rs: "rsRating", rsiRoc: "rsiRoc",
    ravi: "raviHeatChange", adr: "adr", ep9: "ep9Score",
    efvr: "efvrSma", formula: "formula",
  };
  const cells = {
    symbol: (row) => `<td class="screen-symbol"><a href="https://www.tradingview.com/symbols/${encodeURIComponent(row.symbol)}/"
      target="_blank" rel="noopener"
      data-screen-hover="${htmlEsc(row.symbol)}">${htmlEsc(row.symbol)}</a>${sugarMark(row.symbol)}</td>`,
    sector: (row) => `<td>${htmlEsc((row.sectors || [])[0] || "—")}</td>`,
    section: (row) => `<td>${htmlEsc((row.sections || [])[0] || "—")}</td>`,
    last: (row) => `<td class="num">${num(row.last, 2)}</td>`,
    marketCap: (row) => `<td class="num">${cap(row.marketCap)}</td>`,
    chg1d: (row) => `<td class="num">${pct(row.chg1d)}</td>`,
    volume: (row) => `<td class="num">${volume(row.volume)}</td>`,
    chg1w: (row) => `<td class="num">${pct(row.chg1w)}</td>`,
    chg1m: (row) => `<td class="num">${pct(row.chg1m)}</td>`,
    chg3m: (row) => `<td class="num">${pct(row.chg3m)}</td>`,
    chg6m: (row) => `<td class="num">${pct(row.chg6m)}</td>`,
    chg1y: (row) => `<td class="num">${pct(row.chg1y)}</td>`,
    rs: (row) => `<td class="num">${num(row.rsRating, 0)}</td>`,
    rsiRoc: (row) => `<td class="num">${num(row.rsiRoc, 1)}</td>`,
    ravi: (row) => `<td class="num">${raviCell(row)}</td>`,
    adr: (row) => `<td class="num">${adr(row.adr)}</td>`,
    ep9: (row) => ["1M", "3M", "6M", "1Y"].map((window) =>
      `<td class="num">${ep9Cell(row, window)}</td>`).join("")
      + `<td class="num">${num(row.ep9?.score, 0)}</td>`,
    efvr: (row) => `<td class="num">${num(row.efvr?.mid, 2)}</td>`,
    formula: (row) => `<td class="num">${num(row.formula_value, 2)}</td>`,
  };
  const enabledColumns = SCREEN_COLUMNS.filter(([key]) => columns.has(key));
  const headCells = [];
  for (const [key, label, numeric] of enabledColumns) {
    if (key === "ep9") {
      for (const window of ["1M", "3M", "6M", "1Y"]) {
        headCells.push(header(`ep9_${window}`, `EP9 ${window}`, true));
      }
      headCells.push(header("ep9Score", "SB Score", true));
    } else if (key === "weis") {
      headCells.push(plainHeader(label));
    } else {
      headCells.push(header(sortKeys[key] || key,
        key === "adr" ? adrLabel : label, numeric));
    }
  }
  const body = pageRows.map((row) => `
    <tr class="${selected.has(row.symbol) ? "selected" : ""}" data-screen-symbol="${htmlEsc(row.symbol)}">
      <td class="screen-pick"><input type="checkbox" data-screen-pick="${htmlEsc(row.symbol)}"
        aria-label="Select ${htmlEsc(row.symbol)}"
        ${selected.has(row.symbol) ? "checked" : ""}/></td>
      ${enabledColumns.map(([key]) => cells[key](row)).join("")}
    </tr>`).join("");
  const listOptions = (SCREEN_LISTS || [])
    .filter((list) => !list.readOnly && !list.system)
    .map((list) => `<option value="${list.slot}" ${
      Number(list.slot) === Number(SCREEN.addSlot) ? "selected" : ""}>${
      htmlEsc(list.name)}</option>`)
    .join("") + '<option value="new">New list…</option>';
  const table = `
    <div class="screen-table-wrap">
      <table class="screen-table">
        <thead><tr>
          <th class="screen-pick"><input type="checkbox" id="screen-pick-all"
            aria-label="Select the ${pageRows.length} rows on this page"
            ${pageSelected ? "checked" : ""}/></th>
          ${headCells.join("")}
        </tr></thead>
        <tbody>${body || `<tr><td colspan="${headCells.length + 1}" class="empty">${SCREEN.query.trim() ? `No stocks match “${htmlEsc(SCREEN.query.trim())}”.` : "No matches."}
          <button type="button" id="${SCREEN.query.trim() ? "screen-empty-search" : "screen-empty-clear"}">${SCREEN.query.trim() ? "Clear search" : "Clear filters"}</button></td></tr>`}</tbody>
      </table>
    </div>`;
  const pageCount = screenPageCount(rows.length);
  const toolbar = `
    <div class="screen-toolbar">
      <span class="screen-count">${result.total} match${result.total === 1 ? "" : "es"}${
        rows.length !== result.total ? ` · ${rows.length} matching` : ""}</span>
      ${SCREEN.filters.timeframe !== "daily" ? `<span class="screen-weekly"
        title="${htmlEsc(isIntradayTimeframe(SCREEN.filters.timeframe)
          ? "Formulas, ADR/volume and indicator alerts use regular-hours intraday bars (Massive, ~15 min delayed); EP9, RS and change columns stay daily."
          : "Formulas, ADR/volume and every alert/Weis filter use weekly bars; RS, RSI_ROC, EP9 and change columns stay daily.")}">${
        isIntradayTimeframe(SCREEN.filters.timeframe)
          ? `${SCREEN.filters.timeframe} · ${
            intradayClock(SCREEN.result?.intraday?.asOf) || "delayed"} ET<button type="button"
              class="screen-warm-reload" data-screen-warm-reload
              title="Reload ${SCREEN.filters.timeframe} data from Massive">↻</button>`
          : "Weekly"}</span>` : ""}
      <label class="screen-search">
        <input id="screen-search" type="search" autocomplete="off"
               value="${htmlEsc(SCREEN.query)}"
               placeholder="Search symbol, sector or industry…"
               aria-label="Search screener results"/>
      </label>
      <div class="screen-view" role="group" aria-label="Result view">
        <button type="button" data-screen-view="list"
          class="${SCREEN.view === "list" ? "active" : ""}">List</button>
        <button type="button" data-screen-view="charts"
          class="${SCREEN.view === "charts" ? "active" : ""}">Charts</button>
      </div>
      <div class="screen-columns">
        <button type="button" class="navbtn" id="screen-columns-btn"
          aria-expanded="${SCREEN.columnsOpen}">Columns</button>
        ${SCREEN.columnsOpen ? `<div class="screen-columns-panel">
          ${SCREEN_COLUMNS.map(([key, label]) => `
            <label><input type="checkbox" data-screen-column="${key}"
              ${columns.has(key) ? "checked" : ""}/> ${label}</label>`).join("")}
        </div>` : ""}
      </div>
      <div class="screen-page" role="group" aria-label="Result pages">
        <button type="button" class="pagebtn" data-screen-page="first"
          ${SCREEN.page <= 1 ? "disabled" : ""} aria-label="First page">«</button>
        <button type="button" class="pagebtn" data-screen-page="prev"
          ${SCREEN.page <= 1 ? "disabled" : ""} aria-label="Previous page">‹</button>
        <span>${rows.length ? `${pageStart}–${pageEnd}` : "0"} of ${rows.length}</span>
        <button type="button" class="pagebtn" data-screen-page="next"
          ${SCREEN.page >= pageCount ? "disabled" : ""} aria-label="Next page">›</button>
        <button type="button" class="pagebtn" data-screen-page="last"
          ${SCREEN.page >= pageCount ? "disabled" : ""} aria-label="Last page">»</button>
      </div>
      <button type="button" class="navbtn" id="screen-export">Export</button>
    </div>`;
  const selectionBar = SCREEN.selection.length ? `
    <div class="screen-selection">
      <span><b>${SCREEN.selection.length}</b> selected</span>
      ${!pageSelected ? `<button type="button" class="navbtn" data-screen-select-page>
        Select this page (${pageRows.length})</button>` : ""}
      ${!allSelected ? `<button type="button" class="navbtn" data-screen-select-all>
        Select all ${rows.length} matches</button>` : ""}
      <span class="screen-bulk-sep" aria-hidden="true"></span>
      <button type="button" id="screen-copy">Copy</button>
      <button type="button" id="screen-export-selected">Export selected</button>
      ${listOptions ? `<select id="screen-add-list">${listOptions}</select>
        <button type="button" id="screen-add">Add to watchlist</button>
        <button type="button" id="screen-add-screen"
          title="${htmlEsc(`Add ${SCREEN.selection.length} selected to “${screenWatchlistName()}”`)}">
          Add to screen list</button>` : ""}
      <button type="button" id="screen-clear-selection">Clear</button>
    </div>` : "";
  const chartLayout = SCREEN.chartLayout === "dual" ? "dual" : "pair";
  const chartTools = SCREEN.view === "charts" ? `
    <div class="screen-chart-tools">
      <div class="screen-layout-wrap" id="screen-layout-wrap">
        <button type="button" id="screen-layout-btn" class="navbtn screen-layout-btn"
          aria-haspopup="menu" aria-expanded="false"
          title="Choose how the Screener charts are arranged">
          Layout: ${chartLayout === "dual" ? "D/1H" : "2-up"} ▾
        </button>
        <div id="screen-layout-menu" class="screen-menu screen-layout-menu"
             role="menu" hidden>
          <button type="button" role="menuitemradio"
            aria-checked="${chartLayout === "pair"}"
            data-screen-layout="pair">
            <span>2-up</span>
            <small>Two tickers per row · chart interval</small>
          </button>
          <button type="button" role="menuitemradio"
            aria-checked="${chartLayout === "dual"}"
            data-screen-layout="dual"${!intradayAvailable()
              ? ` disabled title="${htmlEsc(intradayReason())}"` : ""}>
            <span>D/1H</span>
            <small>One ticker per row · daily + hourly</small>
          </button>
        </div>
      </div>
      <span class="screen-interval-note"
        title="${chartLayout === "dual"
          ? "Both charts follow the Range below; the screen timeframe drives formulas, ADR/volume and filters."
          : "The screen timeframe drives formulas, ADR/volume and filters; the chart interval only changes the candles and highlights."}">Screen ${
        timeframeLabel(normalizeTimeframe(SCREEN.filters.timeframe))} · Chart ${
        chartLayout === "dual" ? "Daily + 1H"
          : timeframeLabel(normalizeInterval(SCREEN.interval))}</span>
      ${chartLayout === "dual" ? "" : `<div class="screen-interval" role="group" aria-label="Chart interval">
        ${["daily", "weekly", ...INTRADAY_TIMEFRAMES].map((value) => {
          const label = value === "daily" ? "D" : value === "weekly" ? "W"
            : value.toUpperCase();
          const disabled = isIntradayTimeframe(value) && !intradayAvailable();
          return `<button type="button" class="interval-btn${
            SCREEN.interval === value ? " active" : ""}"
            data-screen-interval="${value}" aria-pressed="${
            SCREEN.interval === value}"${disabled ? " disabled" : ""}>${
            label}</button>`;
        }).join("")}
      </div>`}
      <label class="screen-range">Range
      <select id="screen-chart-tf">
        ${SCREEN_TIMEFRAMES.map(([id, label]) => `<option value="${id}" ${SCREEN.tf === id ? "selected" : ""}>${label}</option>`).join("")}
      </select></label>
      ${chartIndicatorControlsHtml(SCREEN, "screen", { highlight: true })}
    </div>` : "";
  el.innerHTML = `${toolbar}${selectionBar}${chartTools}
    ${SCREEN.view === "charts"
      ? (rows.length
        ? screenChartsHtml(pageRows, selected, { layout: chartLayout })
        : `<div class="empty">${SCREEN.query.trim() ? `No stocks match “${htmlEsc(SCREEN.query.trim())}”.` : "No matches."}
            <button type="button" id="${SCREEN.query.trim() ? "screen-empty-search" : "screen-empty-clear"}">${SCREEN.query.trim() ? "Clear search" : "Clear filters"}</button></div>`)
      : table}`;
  const emptyClear = $("screen-empty-clear");
  if (emptyClear) {
    emptyClear.onclick = () => clearScreenFilters();
  }
  const emptySearch = $("screen-empty-search");
  if (emptySearch) {
    emptySearch.onclick = () => {
      SCREEN.query = "";
      const search = $("screen-search");
      if (search) search.value = "";
      renderScreenResults();
    };
  }
  const searchInput = $("screen-search");
  if (searchInput) {
    searchInput.oninput = () => {
      SCREEN.query = searchInput.value;
      SCREEN.page = 1;
      renderScreenResults({ focusSearch: true });
    };
  }
  const pickAll = $("screen-pick-all");
  if (pickAll) {
    pickAll.onchange = (event) => {
      const pageSymbols = pageRows.map((row) => row.symbol);
      const selectedNow = new Set(SCREEN.selection);
      if (event.target.checked) pageSymbols.forEach((sym) => selectedNow.add(sym));
      else pageSymbols.forEach((sym) => selectedNow.delete(sym));
      SCREEN.selection = [...selectedNow];
      if (SCREEN.view === "charts") syncSelection();
      else renderScreenResults();
    };
  }
  el.querySelectorAll("[data-screen-page]").forEach((button) => {
    button.onclick = () => {
      const pages = screenPageCount(rows.length);
      const action = button.dataset.screenPage;
      if (action === "first") SCREEN.page = 1;
      else if (action === "last") SCREEN.page = pages;
      else if (action === "prev") SCREEN.page = Math.max(1, SCREEN.page - 1);
      else SCREEN.page = Math.min(pages, SCREEN.page + 1);
      renderScreenResults();
    };
  });
  const selectPage = el.querySelector("[data-screen-select-page]");
  if (selectPage) {
    selectPage.onclick = () => {
      SCREEN.selection = [...new Set([
        ...SCREEN.selection, ...pageRows.map((row) => row.symbol)])];
      renderScreenResults();
    };
  }
  const selectAll = el.querySelector("[data-screen-select-all]");
  if (selectAll) {
    selectAll.onclick = () => {
      SCREEN.selection = rows.map((row) => row.symbol);
      renderScreenResults();
    };
  }
  const columnsBtn = $("screen-columns-btn");
  if (columnsBtn) {
    columnsBtn.onclick = () => {
      SCREEN.columnsOpen = !SCREEN.columnsOpen;
      renderScreenResults();
    };
  }
  el.querySelectorAll("[data-screen-column]").forEach((box) => {
    box.onchange = () => {
      const key = box.dataset.screenColumn;
      const columnsNow = new Set(SCREEN.columns);
      if (box.checked) columnsNow.add(key);
      else if (columnsNow.size > 1 && key !== "symbol") columnsNow.delete(key);
      else box.checked = true;
      SCREEN.columns = columnsNow;
      saveScreenColumns(columnsNow);
      renderScreenResults();
    };
  });
  const clearSelection = $("screen-clear-selection");
  if (clearSelection) {
    clearSelection.onclick = () => {
      SCREEN.selection = [];
      SCREEN.pickAnchor = null;
      if (SCREEN.view === "charts") syncSelection();
      else renderScreenResults();
    };
  }
  const copyButton = $("screen-copy");
  if (copyButton) {
    copyButton.onclick = () => {
      const symbols = SCREEN.selection.length
        ? SCREEN.selection : rows.map((row) => row.symbol);
      void copyText(symbols.join(",")).then((ok) => {
        SCREEN.status = ok ? `Copied ${symbols.length} symbols`
          : "Copy failed";
        renderScreenStatus();
      });
    };
  }
  const exportButton = $("screen-export");
  if (exportButton) {
    exportButton.onclick = () => exportScreenCsv(rows.map((row) => row.symbol));
  }
  const exportSelected = $("screen-export-selected");
  if (exportSelected) {
    exportSelected.onclick = () => exportScreenCsv([...SCREEN.selection]);
  }
  const add = $("screen-add");
  const addList = $("screen-add-list");
  if (addList) {
    addList.onchange = () => {
      SCREEN.addSlot = addList.value === "new" ? null : Number(addList.value);
    };
  }
  if (add) {
    add.onclick = async () => {
      const symbols = SCREEN.selection.length
        ? SCREEN.selection : rows.map((row) => row.symbol);
      const select = $("screen-add-list");
      let created = "";
      try {
        let slot;
        if (select?.value === "new") {
          const name = String(
            window.prompt("New watchlist name", "") || "").trim();
          if (!name) return;
          slot = await createScreenWatchlist(name);
          created = name;
        } else {
          slot = Number(select?.value);
        }
        if (!Number.isFinite(slot)) throw new Error("Choose a watchlist");
        SCREEN.addSlot = slot;
        const data = await api("/api/watchlists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "bulk", symbols, add: [slot], remove: [] }),
        });
        if (data.watchlists) {
          SCREEN_LISTS = data.watchlists;
          refreshScreenChartLabels();
        }
        SCREEN.status = created
          ? `Created “${created}” · added ${symbols.length}`
          : `Added ${symbols.length}`;
        renderScreenStatus();
        renderScreenResults();
      } catch (e) {
        SCREEN.status = e?.message || String(e);
        renderScreenStatus();
      }
    };
  }
  const addScreen = $("screen-add-screen");
  if (addScreen) {
    addScreen.onclick = async () => {
      const symbols = [...new Set(SCREEN.selection)];
      if (!symbols.length) {
        SCREEN.status = "Select rows first";
        renderScreenStatus();
        return;
      }
      const name = screenWatchlistName();
      addScreen.disabled = true;
      try {
        const data = await api("/api/watchlists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "screen-list", name, symbols,
            as_of: SCREEN.result?.asOf || SCREEN.meta?.asOf || null,
          }),
        });
        if (data.watchlists) {
          SCREEN_LISTS = data.watchlists;
          refreshScreenChartLabels();
        }
        if (SCREEN.view === "charts") renderScreenResults();
        SCREEN.status = `Added ${symbols.length} to “${name}”`;
        renderScreenStatus();
        const frame = $("watchlists-frame");
        frame?.contentWindow?.postMessage(
          { type: "refresh-watchlists" }, window.location.origin);
      } catch (e) {
        SCREEN.status = e?.message || String(e);
        renderScreenStatus();
      } finally {
        addScreen.disabled = !SCREEN.selection.length;
      }
    };
  }
  el.querySelectorAll("[data-screen-view]").forEach((button) => {
    button.onclick = () => {
      SCREEN.view = button.dataset.screenView;
      renderScreenResults();
    };
  });
  const layoutBtn = $("screen-layout-btn");
  const layoutMenu = $("screen-layout-menu");
  if (layoutBtn && layoutMenu) {
    layoutBtn.onclick = (event) => {
      event.stopPropagation();
      layoutMenu.hidden = !layoutMenu.hidden;
      layoutBtn.setAttribute("aria-expanded", String(!layoutMenu.hidden));
    };
    el.querySelectorAll("[data-screen-layout]").forEach((button) => {
      button.onclick = () => {
        if (button.disabled) return;
        const next = button.dataset.screenLayout === "dual" ? "dual" : "pair";
        if (SCREEN.chartLayout === next) {
          layoutMenu.hidden = true;
          layoutBtn.setAttribute("aria-expanded", "false");
          return;
        }
        SCREEN.chartLayout = next;
        renderScreenResults();
      };
    });
  }
  const warmReload = el.querySelector("[data-screen-warm-reload]");
  if (warmReload) {
    warmReload.onclick = async () => {
      const timeframe = normalizeTimeframe(SCREEN.filters.timeframe);
      if (!isIntradayTimeframe(timeframe)) return;
      if (SCREENER_STATE.run.status === "running") return;
      warmReload.disabled = true;
      const generation = SCREENER_STATE.run.generation;
      SCREEN.status = `Reloading ${timeframe} data…`;
      renderScreenStatus();
      const ready = await warmIntradayData(
        SCREEN.filters, generation, { force: true });
      if (!ready || generation !== SCREENER_STATE.run.generation) {
        warmReload.disabled = false;
        return;
      }
      await runScreen();
    };
  }
  const range = $("screen-chart-tf");
  if (range) {
    range.onchange = () => {
      SCREEN.tf = range.value;
      renderScreenResults();
    };
  }
  el.querySelectorAll("[data-screen-interval]").forEach((button) => {
    button.onclick = () => {
      SCREEN.interval = normalizeInterval(button.dataset.screenInterval);
      renderScreenResults();
    };
  });
  bindChartIndicatorControls(el, SCREEN, "screen", { highlight: true },
    () => renderScreenResults());
  el.querySelectorAll("[data-screen-sort]").forEach((button) => {
    button.onclick = () => {
      const next = button.dataset.screenSort;
      SCREEN.sortDir = SCREEN.sortKey === next && SCREEN.sortDir === "desc" ? "asc" : "desc";
      SCREEN.sortKey = next;
      renderScreenResults();
    };
  });
  el.querySelectorAll("[data-screen-pick]").forEach((input) => {
    input.onclick = (event) => {
      const symbol = input.dataset.screenPick;
      const order = rows.map((row) => row.symbol);
      const anchor = SCREEN.pickAnchor;
      if (event.shiftKey && anchor && order.includes(anchor)) {
        const from = order.indexOf(anchor);
        const to = order.indexOf(symbol);
        const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
        SCREEN.selection = input.checked
          ? [...new Set([...SCREEN.selection, ...range])]
          : SCREEN.selection.filter((value) => !range.includes(value));
      } else {
        SCREEN.selection = input.checked
          ? [...new Set([...SCREEN.selection, symbol])]
          : SCREEN.selection.filter((value) => value !== symbol);
        SCREEN.pickAnchor = symbol;
      }
      if (SCREEN.view === "charts") syncSelection();
      else renderScreenResults();
    };
  });
  if (SCREEN.view === "charts") setupScreenCharts();
  renderScreenFilterChips();
  renderScreenStatus();
  if (options.focusSearch) {
    const input = $("screen-search");
    if (input) {
      input.focus();
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch { /* unsupported */ }
    }
  }
}

function markScreenDirty() {
  if (SCREEN.dirty) return;
  SCREEN.dirty = true;
  const chip = $("screen-dirty");
  if (chip) chip.hidden = false;
}

function renderScreenStatus() {
  const el = $("screen-status");
  if (el) el.textContent = SCREEN.status || "";
}

function screenHistoricalDate() {
  return String($("screen-asof-date")?.value || "").trim();
}

function screenHistoricalAsOf() {
  return SCREEN.result?.historical ? (SCREEN.result.asOf || null) : null;
}

function screenRangeError(filters) {
  const pairs = [
    ["minPrice", "maxPrice", "price"],
    ["minMarketCap", "maxMarketCap", "market cap"],
    ["minChg1d", "maxChg1d", "1D change"],
    ["minChg1w", "maxChg1w", "1W change"],
    ["minChg1m", "maxChg1m", "1M change"],
    ["minChg3m", "maxChg3m", "3M change"],
    ["minChg6m", "maxChg6m", "6M change"],
    ["minChg1y", "maxChg1y", "1Y change"],
    ["minRsRating", "maxRsRating", "RS rating"],
    ["minRsiRoc", "maxRsiRoc", "RSI_ROC"],
  ];
  for (const [low, high, label] of pairs) {
    const lo = filters?.[low];
    const hi = filters?.[high];
    if (typeof lo === "number" && typeof hi === "number" && lo > hi) {
      return `Minimum ${label} (${lo}) cannot exceed the maximum (${hi}).`;
    }
  }
  return "";
}

function screenHistoricalFilterError() {
  const filters = SCREEN.filters || {};
  if ((SCREEN.alertRows || []).some((row) => row.alert)) {
    return "Historical runs do not support alert filters. "
      + "Clear them or use formula conditions such as DSS_BULL or MACD_BULL.";
  }
  if (filters.minMarketCap != null || filters.maxMarketCap != null) {
    return "Historical runs do not support market-cap filters. "
      + "Clear the min/max cap fields.";
  }
  return "";
}

function applyScreenHistoricalMode() {
  const historical = Boolean(screenHistoricalDate());
  const form = $("screen-form");
  if (form) {
    for (const name of ["minMarketCap", "maxMarketCap"]) {
      for (const input of form.querySelectorAll(`[name="${name}"]`)) {
        input.disabled = historical;
        if (historical) input.value = "";
      }
    }
  }
  const note = $("screen-historical-note");
  if (note) {
    note.hidden = !historical;
    note.textContent = historical
      ? "Historical run: charts keep the latest bars with the chosen session tinted. "
        + "Runs use today's index membership; market-cap filters are disabled and "
        + "alert/Weis filters must be cleared (use formula conditions instead)."
      : "";
  }
}

async function warmIntradayData(filters, generation, options = {}) {
  const screenTimeframe = normalizeTimeframe(filters.timeframe);
  const timeframe = normalizeTimeframe(options.interval || filters.timeframe);
  const signal = SCREENER_STATE.run.controller?.signal;
  const remember = (value) => {
    const count = Number(value?.sessions);
    if (value?.interval === screenTimeframe
        && Number.isFinite(count) && count > 0) {
      SCREEN.intradayWindow = { interval: screenTimeframe, sessions: count };
    }
  };
  const start = () => api("/api/screener/warm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filters, force: Boolean(options.force), global: !SCREEN.globalOff,
      ...(options.interval ? { warmInterval: options.interval } : {}),
    }),
    signal,
  });
  const cancelJob = () => {
    // The poll may already be aborted; the server job must stop on its own.
    void api("/api/screener/warm/cancel", { method: "POST" }).catch(() => {});
  };
  const deadline = Date.now() + 10 * 60 * 1000;
  try {
    let state = await start();
    remember(state);
    while (state?.running) {
      if (generation !== SCREENER_STATE.run.generation) return false;
      if (Date.now() > deadline) {
        SCREEN.status = `Loading ${timeframe} data took too long; narrow the `
          + "universe or retry.";
        renderScreenStatus();
        cancelJob();
        return false;
      }
      SCREEN.status = state.phase === "signals"
        ? `Building ${timeframe} alert states…`
        : state.total
          ? `Loading ${timeframe} data ${state.done}/${state.total}…`
          : `Loading ${timeframe} data…`;
      renderScreenStatus();
      await new Promise((resolve) => setTimeout(resolve, 700));
      state = await api("/api/screener/warm/status", { signal });
      remember(state);
    }
    if (state?.error) {
      SCREEN.status = state.error === "cancelled"
        ? "Intraday data load cancelled." : state.error;
      renderScreenStatus();
      return false;
    }
    if (state?.ready === false) return false;
    return true;
  } catch (err) {
    if (err?.name === "AbortError") cancelJob();
    SCREEN.status = err?.name === "AbortError"
      ? "Intraday data load cancelled."
      : (err?.message || String(err));
    renderScreenStatus();
    return false;
  }
}

async function runScreen() {
  const generation = ++SCREENER_STATE.run.generation;
  const previous = SCREENER_STATE.run.controller;
  if (previous) {
    try { previous.abort(); } catch { /* ignore abort failures */ }
  }
  const controller = new AbortController();
  SCREENER_STATE.run.controller = controller;
  SCREENER_STATE.run.status = "running";
  setScreenRunning(true);
  SCREEN_HIGHLIGHT_CACHE.clear();
  SCREEN_ALERT_MASK_CACHE.clear();
  await loadScreenerMeta();
  if (generation !== SCREENER_STATE.run.generation) return;
  SCREEN.filters = screenFiltersFromForm();
  const rangeError = screenRangeError(SCREEN.filters);
  if (rangeError) {
    SCREEN.status = rangeError;
    SCREENER_STATE.run.status = "error";
    setScreenRunning(false);
    renderScreenStatus();
    return;
  }
  const globalFormula = !SCREEN.globalOff
    && SCREENS.global_config?.enabled !== false
    ? String(SCREENS.global_config?.formula || "") : "";
  if (isIntradayTimeframe(SCREEN.filters.timeframe)) {
    const ready = await warmIntradayData(SCREEN.filters, generation);
    if (generation !== SCREENER_STATE.run.generation) return;
    if (!ready) {
      SCREENER_STATE.run.status = "error";
      setScreenRunning(false);
      return;
    }
  }
  const asOf = isIntradayTimeframe(SCREEN.filters.timeframe)
    ? null : screenHistoricalDate();
  if (asOf) {
    const error = screenHistoricalFilterError();
    if (error) {
      SCREEN.status = error;
      SCREENER_STATE.run.status = "error";
      setScreenRunning(false);
      renderScreenStatus();
      return;
    }
    const latest = SCREEN.meta?.asOf;
    if (latest && asOf > latest) {
      SCREEN.status = `As of ${asOf} is after the latest available session `
        + `${latest}. Pick a date on or before ${latest}.`;
      SCREENER_STATE.run.status = "error";
      setScreenRunning(false);
      renderScreenStatus();
      return;
    }
  }
  SCREEN.name = screenNameFromForm();
  SCREEN.status = "Running…";
  renderScreenStatus();
  try {
    const result = await api("/api/screener/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filters: SCREEN.filters,
        global: !SCREEN.globalOff,
        ...(asOf ? { as_of: asOf } : {}),
      }),
      signal: controller.signal,
    });
    if (generation !== SCREENER_STATE.run.generation) return;
    SCREENER_STATE.run.status = "done";
    SCREEN.result = result;
    SCREEN.page = 1;
    SCREEN.columnsOpen = false;
    if (!result.historical) {
      setTabFreshness("screener", result.asOf, result.generatedAt);
    }
    if (result.global_config) SCREENS.global_config = result.global_config;
    SCREEN.selection = [];
    SCREEN.pickAnchor = null;
    if (result.filters) SCREEN.filters = { ...SCREEN.filters, ...result.filters };
    if ((SCREEN.filters.alerts || []).includes("ravi.hmaLowHigh")
        && (SCREEN.sortKey === "rsRating" || !SCREEN.sortKey)) {
      SCREEN.sortKey = "raviHeatChange";
      SCREEN.sortDir = "desc";
    } else if (SCREEN.filters.ep9Window
        && (SCREEN.sortKey === "rsRating" || !SCREEN.sortKey)) {
      SCREEN.sortKey = "ep9Score";
      SCREEN.sortDir = "desc";
    } else if (SCREEN.filters.formula_kind === "number"
        && (SCREEN.sortKey === "rsRating" || !SCREEN.sortKey)) {
      SCREEN.sortKey = "formula";
      SCREEN.sortDir = "desc";
    }
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];
    SCREEN.status = `${result.total} match${result.total === 1 ? "" : "es"}`
      + ` · showing ${result.rows.length}`
      + (result.historical
        ? ` · as of ${result.asOf} (today's membership)` : "")
      + (warnings.length ? ` · ${warnings.join(" ")}` : "");
    if (result.asOf) {
      SCREEN.meta = { ...(SCREEN.meta || {}), ...result };
    }
  } catch (e) {
    if (generation !== SCREENER_STATE.run.generation) return;
    if (e.name === "AbortError") return;
    SCREENER_STATE.run.status = "error";
    SCREEN.status = `Screener failed: ${e.message || e}`;
  } finally {
    if (generation === SCREENER_STATE.run.generation) {
      SCREENER_STATE.run.controller = null;
      setScreenRunning(false);
      renderScreen();
    }
  }
}

/* ---------------- stocks ---------------- */
function stockSector(row) {
  return (row.sectors || [])[0] || "";
}

function stockIndustry(row) {
  return (row.sections || [])[0] || "";
}

function stockNumber(value) {
  return typeof value === "number" ? value : null;
}

function stockRs(row) {
  return stockNumber(row.rsRating);
}

function stockRavi(row) {
  return row.signals?.ravi || {};
}

function stockRaviValue(row) {
  const value = stockRavi(row).value;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stockRaviDelta5(row) {
  const value = stockRavi(row).delta5;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stockFiltered() {
  const q = STOCKS.query.trim().toLowerCase();
  const liquidity = stockLiquiditySpec();
  const liquid = Boolean(liquidity && liquidity.on);
  return STOCKS.list.filter((row) => {
    if (STOCKS.sector && stockSector(row) !== STOCKS.sector) return false;
    if (liquid) {
      const dollarVolume = Number(row.dollarVolume);
      if (liquidity.minAdr != null) {
        const adr = Number(row.adr);
        if (!(Number.isFinite(adr) && adr > liquidity.minAdr)) return false;
      }
      if (!(Number.isFinite(dollarVolume)
            && dollarVolume > liquidity.minDollarVolume)) return false;
    }
    if (!q) return true;
    return `${row.symbol} ${stockSector(row)} ${stockIndustry(row)}`
      .toLowerCase().includes(q);
  });
}

/** Liquidity filter for the current Stocks tab, or null when it has none. */
function stockLiquiditySpec() {
  if (STOCKS.tab === "sqz") {
    return { on: STOCKS.sqzLiquid, minAdr: STOCK_SQZ_MIN_ADR,
             minDollarVolume: STOCK_SQZ_MIN_DOLLAR_VOLUME };
  }
  if (STOCKS.tab === "lmacd") {
    return { on: STOCKS.lmacdLiquid, minAdr: STOCK_LMACD_MIN_ADR,
             minDollarVolume: STOCK_LMACD_MIN_DOLLAR_VOLUME };
  }
  if (STOCKS.tab === "roc") {
    return { on: STOCKS.rocLiquid, minAdr: STOCK_ROC_MIN_ADR,
             minDollarVolume: STOCK_ROC_MIN_DOLLAR_VOLUME };
  }
  return null;
}

function stockLiquidityLabel(spec) {
  const parts = [];
  if (spec.minAdr != null) parts.push(`ADR > ${spec.minAdr.toFixed(1)}%`);
  parts.push(`$Vol > $${(spec.minDollarVolume / 1_000_000).toFixed(0)}M`);
  return parts.join(" · ");
}

function stocksLiquidityFilterHtml() {
  const liquidity = stockLiquiditySpec();
  if (!liquidity) return "";
  const available = STOCKS.list.some(
    (row) => row.dollarVolume != null
      && Number.isFinite(Number(row.dollarVolume)));
  const title = liquidity.minAdr == null
    ? "20-session average dollar volume (close × volume)"
    : "20-session ADR and average dollar volume (close × volume)";
  return `<div class="stocks-liquid-filter">
    <label title="${title}">
      <input type="checkbox" data-stocks-liquid-filter ${
        liquidity.on ? "checked" : ""} ${available ? "" : "disabled"}/>
      <span>${htmlEsc(stockLiquidityLabel(liquidity))}</span>
    </label>
    ${available ? "" : `<span class="src">Refresh signals to load dollar volume</span>`}
  </div>`;
}

function bindStocksLiquidityFilter(root) {
  const input = root.querySelector?.("[data-stocks-liquid-filter]");
  if (!input) return;
  input.onchange = () => {
    if (STOCKS.tab === "sqz") STOCKS.sqzLiquid = input.checked;
    else if (STOCKS.tab === "lmacd") STOCKS.lmacdLiquid = input.checked;
    else if (STOCKS.tab === "roc") STOCKS.rocLiquid = input.checked;
    STOCKS.group = "";
    refreshStocks();
  };
}

/** Filter row for the ROC recently-strong table's optional TTM SQZ gate. */
function rocSqzFilterHtml() {
  const sqz = STOCKS.rocSqz;
  const interval = String(sqz?.interval || STOCK_SQZ_DEFAULT).toLowerCase();
  const intervalLabel = interval.toUpperCase();
  let status = "";
  if (sqz?.error) status = sqz.error;
  else if (sqz?.loading) status = `Building ${intervalLabel} SQZ states…`;
  else if (sqz?.on && sqz.ready) {
    status = `${sqz.active || 0} active · ${sqz.coverage || 0} covered`;
    if (sqz.asOf) status += ` · as of ${sqz.asOf}`;
  } else if (sqz?.on) status = `No ${intervalLabel} SQZ states yet`;
  return `<div class="stocks-liquid-filter stock-sqz-filter">
    <label title="Keep only names whose TTM squeeze is active on the selected intraday timeframe">
      <input type="checkbox" data-roc-sqz ${sqz?.on ? "checked" : ""}/>
      <span>SQZ active</span>
    </label>
    <label>TF
      <select data-roc-sqz-interval aria-label="TTM SQZ timeframe">
        ${STOCK_SQZ_TIMEFRAMES.map((id) => `<option value="${id}" ${
          interval === id ? "selected" : ""}>${id.toUpperCase()}</option>`).join("")}
      </select>
    </label>
    ${status ? `<span class="src">${htmlEsc(status)}</span>` : ""}
  </div>`;
}

function bindRocSqzFilter(root) {
  const sqz = STOCKS.rocSqz;
  if (!sqz) return;
  const input = root.querySelector?.("[data-roc-sqz]");
  if (input) {
    input.onchange = () => {
      sqz.on = input.checked;
      if (!sqz.on) {
        sqz.token += 1;
        sqz.loading = false;
        sqz.error = "";
        refreshStocks();
        return;
      }
      sqz.error = "";
      void ensureRocSqzStates();
    };
  }
  const select = root.querySelector?.("[data-roc-sqz-interval]");
  if (select) {
    select.onchange = () => {
      sqz.interval = String(select.value || STOCK_SQZ_DEFAULT).toLowerCase();
      sqz.states = null;
      sqz.ready = false;
      sqz.asOf = null;
      sqz.active = 0;
      sqz.coverage = 0;
      sqz.error = "";
      if (sqz.on) void ensureRocSqzStates();
      else refreshStocks();
    };
  }
}

/** Fetch TTM SQZ states, building them from cached bars when needed. */
async function ensureRocSqzStates(force = false) {
  const sqz = STOCKS.rocSqz;
  const interval = String(sqz.interval || STOCK_SQZ_DEFAULT).toLowerCase();
  if (!force && sqz.ready && sqz.states) {
    refreshStocks();
    return;
  }
  const token = ++sqz.token;
  sqz.loading = true;
  sqz.error = "";
  refreshStocks();
  try {
    let data = await api(
      `/api/stocks/sqz-states?interval=${encodeURIComponent(interval)}`);
    if (token !== sqz.token) return;
    if (!data.ready || data.stale) {
      let build = await api("/api/stocks/sqz-build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval }),
      });
      if (token !== sqz.token) return;
      const deadline = Date.now() + 10 * 60 * 1000;
      while (build?.running) {
        if (Date.now() > deadline) {
          throw new Error(
            `Building ${interval.toUpperCase()} SQZ states timed out`);
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (token !== sqz.token) return;
        build = await api("/api/stocks/sqz-status");
        if (token !== sqz.token) return;
      }
      if (build?.error) throw new Error(build.error);
      if (build?.interval && build.interval !== interval) {
        throw new Error(
          `A ${String(build.interval).toUpperCase()} SQZ build just finished; `
          + "try again.");
      }
      data = await api(
        `/api/stocks/sqz-states?interval=${encodeURIComponent(interval)}`);
      if (token !== sqz.token) return;
    }
    sqz.states = data.signals || {};
    sqz.ready = Boolean(data.ready) && !data.stale;
    sqz.asOf = data.asOf || null;
    sqz.active = Number(data.active) || 0;
    sqz.coverage = Number(data.coverage) || 0;
    if (!sqz.ready) {
      sqz.error = `No ${interval.toUpperCase()} SQZ states available`;
    }
  } catch (e) {
    if (token === sqz.token) sqz.error = e?.message || String(e);
  } finally {
    if (token === sqz.token) {
      sqz.loading = false;
      refreshStocks();
    }
  }
}

/** Default-on ROC SQZ filter: load its states after the table is rendered. */
function maybeLoadRocSqzStates() {
  if (STOCKS.tab !== "roc") return;
  const sqz = STOCKS.rocSqz;
  if (!sqz?.on || sqz.ready || sqz.loading || sqz.error) return;
  void ensureRocSqzStates();
}

/** Status row for the active Cammo tab. */
function camStatusHtml() {
  const spec = stockCammoSpec(STOCKS.tab);
  if (!spec) return "";
  const slot = STOCKS.camLtf?.[spec.interval];
  let status = "";
  if (!slot) status = "unavailable";
  else if (slot.error) status = slot.error;
  else if (slot.loading) status = slot.phase || "loading…";
  else if (slot.ready) {
    status = `${Number(slot.coverage) || 0} covered`;
    status += ` · ${Number(slot.currentCoverage) || 0} current`;
    status += slot.sqzReady ? " · SQZ ✓" : " · SQZ —";
    if (slot.currentAsOf) status += ` · bar ${slot.currentAsOf}`;
    else if (slot.asOf) status += ` · as of ${slot.asOf}`;
  } else {
    status = "—";
  }
  return `<div class="stocks-liquid-filter stock-cam-status">
    <span class="src">Cammo ${htmlEsc(spec.label)} · ${htmlEsc(status)}</span>
  </div>`;
}

let camLtfBuildQueue = Promise.resolve();

/** Serialize LTF artifact builds; the Cammo/TTM builders are single-flight. */
function queueCamLtfBuild(task) {
  const next = camLtfBuildQueue.then(task, task);
  camLtfBuildQueue = next.catch(() => {});
  return next;
}

async function waitForWarmIdle(deadline) {
  while (Date.now() < deadline) {
    let status = null;
    try {
      status = await api("/api/screener/warm/status");
    } catch {
      return;
    }
    if (!status?.running) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

function clearCammoLtfSlot(slot) {
  slot.states = {};
  slot.ready = false;
  slot.sqzReady = false;
  slot.asOf = null;
  slot.currentAsOf = null;
  slot.currentCoverage = 0;
  slot.freshCoverage = 0;
  slot.coverage = 0;
}

/** Fetch current interval bars for the whole tab universe, then build. */
async function warmCammoLtfBars(interval, slot, token, targets = null) {
  const deadline = Date.now() + 15 * 60 * 1000;
  const list = (targets && targets.length) ? targets : [interval];
  for (const target of list) {
    await waitForWarmIdle(deadline);
    if (token !== slot.token) return;
    slot.phase = `Warming ${target.toUpperCase()} bars…`;
    refreshStocks();
    const sessions = target === interval ? null : 12;
    let state = await api("/api/stocks/cam-warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        interval: target, force: true,
        ...(sessions ? { sessions } : {}),
      }),
    });
    while (state?.running) {
      if (token !== slot.token) return;
      if (Date.now() > deadline) {
        throw new Error(`Warming ${target.toUpperCase()} bars timed out`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      state = await api("/api/screener/warm/status");
    }
    if (state?.error) throw new Error(state.error);
  }
}

async function buildCammoLtfArtifacts(interval) {
  const deadline = Date.now() + 10 * 60 * 1000;
  // Do not build from a cache that the warm job is still writing.
  await waitForWarmIdle(deadline);
  await api("/api/stocks/cam-build", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ timeframe: interval }),
  });
  await api("/api/stocks/sqz-build", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ interval }),
  });
  while (true) {
    const [camStatus, sqzStatus] = await Promise.all([
      api("/api/stocks/cam-status"),
      api("/api/stocks/sqz-status"),
    ]);
    if (!camStatus?.running && !sqzStatus?.running) {
      if (camStatus?.error) throw new Error(camStatus.error);
      if (sqzStatus?.error) throw new Error(sqzStatus.error);
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Building ${interval.toUpperCase()} Cammo/SQZ states timed out`);
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}

function applyCammoLtfData(slot, data, interval) {
  const ready = Boolean(data.ready);
  const sqzReady = ready && (
    data.sqzStale === false
    || (data.sqzStale == null && !data.stale));
  const states = data.signals || {};
  // The signature must track membership, not just counts: one BUY can replace
  // another without changing the total, and the table still needs a redraw.
  const membership = [];
  for (const [symbol, state] of Object.entries(states)) {
    const tags = [];
    if (state?.barCurrent) {
      if (state.buy) tags.push("B");
      if (state.sell) tags.push("S");
    }
    if (state?.stickyBuyQualified) tags.push("b");
    if (state?.stickySellQualified) tags.push("s");
    if (tags.length) {
      const scored = tags.includes("b");
      const score = scored ? (Number(state.score) || 0) : 0;
      const obv = scored ? (Number(state.scoreObvSpikes) || 0) : 0;
      membership.push(`${symbol}:${tags.join("")}:${score}:${obv}`);
    }
  }
  membership.sort();
  // A completed rebuild for this bar is enough. Do not warm again just
  // because a few halted/newly-listed symbols have no current bar.
  const suppressWarm = Boolean(
    slot.lastBuiltAt
    && Date.now() - slot.lastBuiltAt < 5 * 60 * 1000
    && data.currentAsOf
    && data.currentAsOf === slot.lastBuiltBar);
  const needsWarm = Boolean(data.needsWarm) && !suppressWarm;
  const suppressScore = Boolean(
    slot.lastBuiltAt
    && Date.now() - slot.lastBuiltAt < 5 * 60 * 1000
    && data.scoreTarget
    && data.scoreTarget === slot.lastScoreTarget);
  const scoreStale = Boolean(data.scoreStale) && !suppressScore;
  const signature = [
    ready ? 1 : 0,
    sqzReady ? 1 : 0,
    data.asOf || "",
    data.currentAsOf || "",
    Number(data.currentCoverage) || 0,
    Number(data.coverage) || 0,
    needsWarm ? 1 : 0,
    scoreStale ? 1 : 0,
    data.scoreTarget || "",
    data.generatedAt || "",
    membership.join(","),
  ].join("|");
  const changed = slot.signature !== signature;
  slot.states = states;
  slot.ready = ready;
  slot.sqzReady = sqzReady;
  slot.asOf = data.asOf || null;
  slot.expectedAsOf = data.expectedAsOf || null;
  slot.currentAsOf = data.currentAsOf || null;
  slot.currentCoverage = Number(data.currentCoverage) || 0;
  slot.freshCoverage = Number(data.freshCoverage) || 0;
  slot.needsWarm = needsWarm;
  slot.scoreStale = scoreStale;
  slot.scoreTarget = data.scoreTarget || null;
  slot.scoreCoverage = Number(data.scoreCoverage) || 0;
  slot.scoreLowerCoverage = Number(data.scoreLowerCoverage) || 0;
  slot.coverage = Number(data.coverage) || 0;
  slot.signature = signature;
  slot.loadedAt = Date.now();
  if (!ready) {
    slot.error = `No ${interval.toUpperCase()} Cammo states available`;
  }
  return changed;
}

/** Load and, when needed, warm/build one Cammo tab's combined map. */
async function ensureCammoLtfInterval(interval, force = false) {
  const slot = STOCKS.camLtf?.[interval];
  if (!slot) return;
  if (!force && (slot.loading || (slot.ready && !slot.error
      && !slot.needsWarm))) return;
  const token = ++slot.token;
  slot.loading = true;
  slot.error = "";
  slot.failedAt = 0;
  slot.phase = `Loading ${interval.toUpperCase()}…`;
  let changed = false;
  let showedProgress = false;
  let hadError = false;
  try {
    const url = `/api/stocks/cam-ltf-states?interval=${
      encodeURIComponent(interval)}`;
    let data = await api(url);
    if (token !== slot.token) return;
    // A chart can rewrite a cache file just after a completed build. Ignore
    // that mtime blip for the same bar instead of starting another build.
    const recentlyBuilt = Boolean(
      slot.lastBuiltAt
      && Date.now() - slot.lastBuiltAt < 15_000
      && data.currentAsOf === slot.lastBuiltBar);
    if (!data.ready || (data.stale && !recentlyBuilt)
        || (data.needsWarm && !recentlyBuilt)
        || (data.scoreStale && !recentlyBuilt)) {
      // The previous map may describe an older bar. Never paint it while the
      // warm/build below is producing the current-bar map.
      clearCammoLtfSlot(slot);
      slot.asOf = data.asOf || null;
      slot.expectedAsOf = data.expectedAsOf || null;
      slot.currentAsOf = data.currentAsOf || null;
      slot.currentCoverage = Number(data.currentCoverage) || 0;
      slot.freshCoverage = Number(data.freshCoverage) || 0;
      slot.scoreTarget = data.scoreTarget || null;
      slot.scoreCoverage = Number(data.scoreCoverage) || 0;
      slot.scoreLowerCoverage = Number(data.scoreLowerCoverage) || 0;
      slot.coverage = Number(data.coverage) || 0;
      const targets = [];
      if (data.scoreStale || !data.ready) {
        targets.push(...stockCammoScoreIntervals(interval));
      }
      if (data.needsWarm || !data.ready) targets.push(interval);
      slot.phase = data.scoreStale && !data.needsWarm
        ? `Warming ${stockCammoScoreIntervals(interval)
          .map((value) => value.toUpperCase()).join("/")} score data…`
        : (data.needsWarm || !data.ready
          ? `Warming ${targets.map((value) => value.toUpperCase())
            .join("/")} bars…`
          : `Building ${interval.toUpperCase()} states…`);
      showedProgress = true;
      refreshStocks();
      await queueCamLtfBuild(async () => {
        if (token !== slot.token) return;
        if (targets.length) {
          await warmCammoLtfBars(interval, slot, token, targets);
        }
        if (token !== slot.token) return;
        await buildCammoLtfArtifacts(interval);
      });
      if (token !== slot.token) return;
      data = await api(url);
      if (token !== slot.token) return;
      slot.lastBuiltAt = Date.now();
      slot.lastBuiltBar = data.currentAsOf || null;
      slot.lastScoreTarget = data.scoreTarget || null;
    }
    changed = applyCammoLtfData(slot, data, interval);
  } catch (e) {
    if (token === slot.token) {
      slot.error = e?.message || String(e);
      slot.failedAt = Date.now();
      hadError = true;
    }
  } finally {
    if (token === slot.token) {
      slot.loading = false;
      slot.phase = "";
      // A routine freshness check with unchanged states must not dispose and
      // redraw every chart; that caused chart fetches to rewrite caches and
      // immediately make the artifacts stale again.
      if (changed || showedProgress || hadError) refreshStocks();
    }
  }
}

function maybeLoadCamLtfStates() {
  const interval = stockCammoInterval(STOCKS.tab);
  if (!interval) return;
  const slot = STOCKS.camLtf?.[interval];
  if (!slot || slot.loading) return;
  if (slot.error && Date.now() - (slot.failedAt || 0) < 30_000) return;
  const age = Date.now() - (slot.loadedAt || 0);
  if (slot.ready && !slot.needsWarm && !slot.scoreStale
      && age < STOCK_CAM_LTF_TTL) return;
  void ensureCammoLtfInterval(interval, Boolean(slot.ready || slot.error));
}

const STOCK_ROBO_TTL = 30_000;

function roboR(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? `${value > 0 ? "+" : ""}${value.toFixed(2)}R` : "—";
}

function roboStatusHtml() {
  const parts = [];
  const research = [];
  for (const [label, interval] of [["1H", "1h"], ["30M", "30m"]]) {
    const slot = STOCKS.robo?.[interval];
    let text = "—";
    if (slot?.error) text = slot.error;
    else if (slot?.loading) text = "loading…";
    else if (slot?.ready) text = slot.fresh ? "current" : "stale · entries paused";
    parts.push(htmlEsc(`${label}: ${text}`));
    const summary = slot?.summary;
    if (!summary) continue;
    const learning = slot.learning || {};
    const proposal = learning.proposal;
    const rule = proposal?.rule;
    const ruleText = rule ? `${rule.feature} ${rule.operator} ${rule.threshold.toFixed(3)}` : "";
    const validation = proposal?.validation;
    const ci = summary.approx95IntervalR;
    const status = {
      collecting: `Collecting discovery trades · ${learning.discoveryCollected || 0}/${learning.discoveryMinimum || 30}`,
      validating: "Frozen refinement · validating on subsequent entries",
      review_required: "Validation sample collected · manual review required",
      no_candidate: "No useful discovery refinement · baseline unchanged",
    }[learning.status] || "Collecting trades";
    research.push(`<div class="stocks-robo-research">
      <strong>${label} · Net expectancy ${roboR(summary.expectancyR)}/trade</strong>
      <span>${summary.closedTrades} closed · ${summary.openTrades} open ·
        ${summary.missedSetups} missed (not traded) · Max drawdown ${roboR(summary.maxDrawdownR)}</span>
      ${summary.dataGapTrades ? `<span>${summary.dataGapTrades} trade(s) require missing/invalid bar data; exit accounting paused.</span>` : ""}
      <span>${htmlEsc(status)}</span>
      ${rule ? `<span>Hypothesis: ${htmlEsc(ruleText)} · Discovery baseline ${roboR(proposal.discovery.expectancyR)}
        → filtered ${roboR(proposal.discoveryFiltered.expectancyR)} (in-sample, not proof)</span>` : ""}
      ${validation ? `<span>Prospective baseline ${roboR(validation.expectancyR)} (${validation.closedTrades} trades)
        → filtered ${roboR(proposal.validationFiltered.expectancyR)} (${proposal.validationFiltered.closedTrades} trades)
        · minimum ${proposal.validationMinimum} total / ${proposal.minimumKept} kept / ${proposal.minimumRejected} rejected</span>` : ""}
      ${validation ? `<span>Expectancy change ${roboR(proposal.improvementR)}/trade
        · ${htmlEsc(proposal.evidence || "insufficient")}
        · Retained ${proposal.retention == null ? "—" : `${(proposal.retention * 100).toFixed(0)}%`} of trades</span>` : ""}
      <span>Approx. 95% expectancy interval: ${ci ? `${roboR(ci[0])} to ${roboR(ci[1])}` : "insufficient observations"}
        · ${summary.ambiguousTrades} ambiguous OHLC outcomes (conservative stop-first).</span>
    </div>`);
  }
  return `<div class="stocks-liquid-filter stock-cam-status">
    <span class="src">RoboTrader · paper only · forward only · ${parts.join(" · ")}</span>
  </div><div class="stocks-robo-learning">
    <div>Fixed phase-low stop · 50% at +1R → remaining stop at entry · remainder at +3R.
      Estimated costs: ${htmlEsc(String(STOCKS.robo?.["1h"]?.costBpsPerSide ?? "—"))} bps per side.
      No backfilled trades or automatic rule changes.</div>
    ${research.join("")}
    <small>Bar-close paper entries, not broker fills. Intervals assume independent trades;
      correlated trades and OHLC ambiguity limit confidence. After activation, collection and
      feed refresh continue while the server runs; stale data cannot open trades.</small>
  </div>`;
}

async function ensureRobo(interval, force = false) {
  const slot = STOCKS.robo?.[interval];
  if (!slot || slot.loading) return;
  if (!force && slot.ready
      && Date.now() - (slot.loadedAt || 0) < STOCK_ROBO_TTL) return;
  const token = ++slot.token;
  slot.loading = true;
  slot.error = "";
  refreshStocks();
  try {
    const data = await api(
      `/api/stocks/robotrader?interval=${encodeURIComponent(interval)}`);
    if (token !== slot.token) return;
    slot.setups = Array.isArray(data.setups) ? data.setups : [];
    slot.summary = data.summary || null;
    slot.learning = data.learning || null;
    slot.fresh = Boolean(data.fresh);
    slot.costBpsPerSide = data.costBpsPerSide ?? null;
    slot.ready = Boolean(data.ready);
    slot.loadedAt = Date.now();
    if (!slot.ready) slot.error = "Cammo states are not ready";
  } catch (e) {
    if (token === slot.token) {
      slot.error = e?.message || String(e);
      slot.failedAt = Date.now();
    }
  } finally {
    if (token === slot.token) {
      slot.loading = false;
      refreshStocks();
    }
  }
}

function maybeLoadRobo() {
  if (STOCKS.tab !== "robo") return;
  for (const interval of ["1h", "30m"]) {
    const cam = STOCKS.camLtf?.[interval];
    if (cam && !cam.loading && (!cam.ready || cam.needsWarm || cam.scoreStale)) {
      void ensureCammoLtfInterval(
        interval, Boolean(cam.ready || cam.error));
    }
    const slot = STOCKS.robo?.[interval];
    if (!slot || slot.loading) continue;
    if (slot.error && Date.now() - (slot.failedAt || 0) < 30_000) continue;
    if (slot.ready
        && Date.now() - (slot.loadedAt || 0) < STOCK_ROBO_TTL) continue;
    void ensureRobo(interval, Boolean(slot.ready || slot.error));
  }
}

/** Newest cached intraday bar (epoch seconds) for one symbol/interval. */
function latestScreenBarTime(symbol, interval) {
  const prefix = `${symbol}:${interval}:`;
  let latest = null;
  for (const [key, rows] of SCREEN.bars || new Map()) {
    if (!key.startsWith(prefix) || !Array.isArray(rows) || !rows.length) {
      continue;
    }
    const value = Number(rows[rows.length - 1][0]);
    if (Number.isFinite(value) && (latest === null || value > latest)) {
      latest = value;
    }
  }
  return latest;
}

/** Rebuild when a chart fetch advanced that symbol beyond its table bar. */
function refreshCammoLtfIfNewer(interval, symbol, latest) {
  const slot = STOCKS.camLtf?.[interval];
  if (!slot || slot.loading || latest == null) return;
  if (Date.now() - (slot.forcedAt || 0) < 15_000) return;
  const state = slot.states?.[symbol];
  if (!state?.lastBar) return;
  const stateTime = Date.parse(state.lastBar);
  if (Number.isFinite(stateTime) && latest * 1000 <= stateTime + 1000) return;
  slot.forcedAt = Date.now();
  void ensureCammoLtfInterval(interval, true);
}

function stockLmacdAntiDistance(row) {
  const m = row.signals?.lmacd || {};
  if (typeof m.antiGapAtr === "number" && Number.isFinite(m.antiGapAtr)) {
    return m.antiGapAtr;
  }
  if (typeof m.hist === "number" && Number.isFinite(m.hist)) {
    return Math.abs(m.hist);
  }
  return null;
}

function stockSignalText(tab, row, countKey = "") {
  if (tab === "robo") return row.roboStatus || "—";
  const s = row.signals || {};
  if (tab === "rt") {
    const rt = s.rt || {};
    return [rt.buy ? "buy" : "", rt.sell ? "sell" : "",
      rt.pullback ? "pull" : "", rt.extreme ? "extreme" : ""]
      .filter(Boolean).join(" · ") || "—";
  }
  if (tab === "roc") {
    if (countKey === "rsiRoc5Max") {
      const peak = stockNumber(row.rsiRoc5Max);
      return peak === null ? "—" : peak.toFixed(1);
    }
    if (row.rsiRoc == null) return "—";
    const text = Number(row.rsiRoc).toFixed(1);
    return typeof row.obvSpikeRsi === "number" && row.obvSpikeRsi > 90
      ? `${text} · OBV ${Number(row.obvSpikeRsi).toFixed(1)}`
      : text;
  }
  if (tab === "pocket") {
    const count = stockPocketCount(row, countKey || "d65");
    return count == null ? "—" : String(count);
  }
  if (tab === "twenty") return stockPctText(stockTwentyMove(row));
  if (tab === "ravi") {
    const ravi = stockRavi(row);
    const value = stockRaviValue(row);
    if (value === null) return "—";
    const parts = [String(value), ravi.zone || ""];
    const delta = stockRaviDelta5(row);
    if (delta !== null) {
      parts.push(`${delta >= 0 ? "+" : ""}${Math.round(delta)}`);
    }
    if (ravi.streak) parts.push(`↑${ravi.streak}`);
    if (typeof ravi.crossed50BarsAgo === "number") {
      parts.push(`×50 ${ravi.crossed50BarsAgo}b`);
    }
    return parts.filter(Boolean).join(" ");
  }
  if (tab === "rs") return row.rsRating == null ? "—" : String(row.rsRating);
  if (tab === "weis") {
    const w = s.weis || {};
    return [w.bullish ? "B" : "", w.bearish ? "S" : "", w.sticky ? "T" : ""]
      .filter(Boolean).join(" ") || "—";
  }
  if (tab === "macd") {
    const m = s.macd || {};
    const parts = [];
    if (m.bull) parts.push("bull");
    if (m.bear) parts.push("bear");
    if (m.accelerating) parts.push("accel");
    if (m.decelerating) parts.push("decel");
    if (m.bullDiv) parts.push("divB");
    if (m.bearDiv) parts.push("divS");
    return parts.join(" · ") || "—";
  }
  if (isCammoTab(tab)) {
    const interval = stockCammoInterval(tab);
    const m = interval ? stockCammoLtfState(interval, row) : {};
    return [
      m.buy ? "BUY" : "",
      m.sell ? "SELL" : "",
      m.stickyBuy ? "sticky↑" : "",
      m.stickySell ? "sticky↓" : "",
    ].filter(Boolean).join(" · ") || "—";
  }
  if (tab === "lmacd") {
    const m = s.lmacd || {};
    const parts = [];
    if (m.histogramFlippedBullish) parts.push("flip↑");
    if (m.histogramFlippedBearish) parts.push("flip↓");
    if (m.bullishCross) parts.push("cross↑");
    if (m.bearishCross) parts.push("cross↓");
    if (m.firstCrossRecent) parts.push("first cross");
    if (m.antiActive) {
      const distance = stockLmacdAntiDistance(row);
      const shown = distance === null ? null
        : distance < 0.1 ? distance.toFixed(3) : distance.toFixed(2);
      parts.push(shown === null ? "ANTI" : `ANTI ${shown}×`);
    }
    if (m.bullDivergence) parts.push("divB");
    if (m.bearDivergence) parts.push("divS");
    if (m.seqHigherLows) parts.push("higher lows");
    if (m.signalHighPivot) parts.push("sigH");
    const low = stockLmacdSignalLow(row);
    if (low && low.age <= STOCK_LMACD_PIVOT_WINDOW) {
      parts.push(`sigL ${low.age}b`);
    }
    return parts.join(" · ") || "—";
  }
  if (tab === "dss") {
    const d = s.dss || {};
    const parts = [];
    if (d.bull) parts.push("bull");
    if (d.bear) parts.push("bear");
    if (d.overbought) parts.push("OB");
    if (d.oversold) parts.push("OS");
    return parts.join(" · ") || "—";
  }
  if (tab === "cmf") {
    const c = s.cmf || {};
    const parts = [];
    if (c.flag) parts.push("flag");
    if (c.preFlag) parts.push("pre");
    if (c.rising) parts.push("rise");
    if (c.fallingHighs) parts.push("fall");
    if (c.accumulation) parts.push("accum");
    if (c.bullishDiv) parts.push("div");
    if (c.bullDivStreak) parts.push("div×2");
    return parts.join(" · ") || "—";
  }
  if (tab === "efvr") {
    const e = s.efvr || {};
    const parts = [];
    if (e.scoreCross) parts.push("cross");
    if (e.hold) parts.push("hold");
    if (e.accumulation) parts.push("accum");
    if (e.pocketPivot) parts.push("PP");
    if (e.greenDot) parts.push("green");
    if (e.redDot) parts.push("red");
    return parts.join(" · ") || "—";
  }
  if (tab === "avwap") {
    const a = s.avwap || {};
    return [a.insideBand ? "inside" : "", a.aboveBand ? "above" : "",
      a.belowBand ? "below" : "", a.gapAtrAlert ? "2×ATR" : ""]
      .filter(Boolean).join(" · ") || "—";
  }
  if (tab === "sqz") {
    const ttm = s.ttm;
    if (!ttm || ttm.squeeze == null) return "—";
    return [ttm.squeeze === 3 ? "high" : ttm.squeeze === 2 ? "mid" : ttm.squeeze === 1 ? "low" : "no squeeze",
      typeof ttm.momentum === "number" ? `MOM ${ttm.momentum.toFixed(2)} ATR` : "",
      ttm.fired ? "fired" : "", ttm.aClass ? "A-class" : "",
      ttm.bullishDivergence ? "bull div" : "", ttm.bearishDivergence ? "bear div" : "",
    ].filter(Boolean).join(" · ");
  }
  return "—";
}

/**
 * Most recent signal-line low pivot below zero, with its age in bars.
 *
 * Newer signal artifacts track this pivot independently of any later high, and
 * measure the age from the pivot bar. Older artifacts only stored the latest
 * pivot of either side, so fall back to that while the cache is regenerated.
 */
function stockLmacdSignalLow(row) {
  const m = row.signals?.lmacd || {};
  if (typeof m.lastSignalLowPivotBarsAgo === "number") {
    if (typeof m.lastSignalLowPivot === "number" && m.lastSignalLowPivot >= 0) {
      return null;
    }
    return { age: m.lastSignalLowPivotBarsAgo, value: m.lastSignalLowPivot ?? null };
  }
  if (m.lastSignalPivot === "low"
      && typeof m.lastSignalPivotBarsAgo === "number") {
    return { age: m.lastSignalPivotBarsAgo, value: null };
  }
  return null;
}

/** Optional TTM SQZ filter for the ROC recently-strong table only. */
function rocSqzFilterActive() {
  return Boolean(STOCKS.rocSqz?.on);
}

function stockSqzActive(row) {
  const sqz = STOCKS.rocSqz;
  if (!sqz?.on) return true;
  // Keep the table visible while its states are loading or being built.
  if (!sqz.ready || !sqz.states) return true;
  return Boolean(sqz.states[row.symbol]?.active);
}

function rocRecentStrongLabel() {
  const base = "RSI_ROC > 70 in past 5 bars · now ≤ 70";
  const sqz = STOCKS.rocSqz;
  return sqz?.on
    ? `${base} · SQZ active ${
      String(sqz.interval || STOCK_SQZ_DEFAULT).toUpperCase()}`
    : base;
}

/** Combined Cammo + SQZ state for one Cammo tab's lower timeframe. */
function stockCammoLtfState(interval, row) {
  const slot = STOCKS.camLtf?.[interval];
  if (slot?.ready && slot.states) return slot.states[row.symbol] || {};
  return {};
}

function stockGroups(tab, rows) {
  const groups = [];
  const defaultSort = (a, b) => {
    const ar = stockRs(a);
    const br = stockRs(b);
    if (ar === null && br === null) return a.symbol.localeCompare(b.symbol);
    if (ar === null) return 1;
    if (br === null) return -1;
    if (ar !== br) return br - ar;
    return a.symbol.localeCompare(b.symbol);
  };
  const add = (label, predicate, sorter = defaultSort, countKey = "",
               keepEmpty = false) => {
    const members = rows.filter(predicate).sort(sorter);
    if (members.length || keepEmpty) groups.push({ label, members, countKey });
  };

  if (tab === "twenty") {
    for (const direction of ["up", "down"]) {
      const members = stockTwentyRows(rows, direction);
      if (members.length) {
        groups.push({ label: stockTwentyLabel(direction), members });
      }
    }
  } else if (tab === "rt") {
    add("New buys", (row) => Boolean((row.signals?.rt || {}).buy));
    add("New sells", (row) => Boolean((row.signals?.rt || {}).sell));
    add("Pullback", (row) => Boolean((row.signals?.rt || {}).pullback));
    add("Extreme momentum", (row) => Boolean((row.signals?.rt || {}).extreme));
  } else if (tab === "roc") {
    const rocPower = (row) => stockNumber(row.rsiRoc);
    const obvPower = (row) => stockNumber(row.obvSpikeRsi);
    const rocPowerSort = (a, b) => {
      const diff = (rocPower(b) ?? -Infinity) - (rocPower(a) ?? -Infinity);
      if (diff) return diff;
      const obvDiff = (obvPower(b) ?? -Infinity) - (obvPower(a) ?? -Infinity);
      if (obvDiff) return obvDiff;
      return defaultSort(a, b);
    };
    const rocPeak = (row) => stockNumber(row.rsiRoc5Max);
    const rocPeakSort = (a, b) => {
      const diff = (rocPeak(b) ?? -Infinity) - (rocPeak(a) ?? -Infinity);
      if (diff) return diff;
      return rocPowerSort(a, b);
    };
    add("RSI_ROC > 70 + OBV spike · current bar",
      (row) => (rocPower(row) ?? -Infinity) > 70
        && (obvPower(row) ?? -Infinity) > 90,
      rocPowerSort);
    add("Strong · RSI_ROC > 70",
      (row) => (rocPower(row) ?? -Infinity) > 70, rocPowerSort);
    add(rocRecentStrongLabel(),
      (row) => rocPower(row) !== null && rocPower(row) <= 70
        && (rocPeak(row) ?? -Infinity) > 70
        && stockSqzActive(row),
      rocPeakSort, "rsiRoc5Max", rocSqzFilterActive());
    add("Weak · RSI_ROC < 30",
      (row) => rocPower(row) !== null && rocPower(row) < 30);
  } else if (tab === "pocket") {
    for (const [label, key] of STOCK_POCKET_LOOKBACKS) {
      const members = stockPocketRanked(rows, key, STOCK_POCKET_TAB_TOP);
      if (members.length) {
        const bars = label.replace(/D$/, "");
        groups.push({
          label: `Pocket pivots · ${bars} bars`,
          members,
          countKey: key,
        });
      }
    }
  } else if (tab === "ravi") {
    const delta5 = (row) => stockRaviDelta5(row);
    const value = (row) => stockRaviValue(row);
    const raviSort = (a, b) => {
      const as = delta5(a) ?? -Infinity;
      const bs = delta5(b) ?? -Infinity;
      if (as !== bs) return bs - as;
      const av = value(a) ?? -Infinity;
      const bv = value(b) ?? -Infinity;
      if (av !== bv) return bv - av;
      return defaultSort(a, b);
    };
    const coolingSort = (a, b) => {
      const as = delta5(a) ?? Infinity;
      const bs = delta5(b) ?? Infinity;
      if (as !== bs) return as - bs;
      return defaultSort(a, b);
    };
    add("Heating up fast · Δ5 ≥ 15",
      (row) => (delta5(row) ?? -Infinity) >= 15, raviSort);
    add("Heating up · Δ5 > 0",
      (row) => (delta5(row) ?? -Infinity) > 0, raviSort);
    add("Hot · RAVI ≥ 80",
      (row) => (value(row) ?? -Infinity) >= 80, raviSort);
    add("Cooling · Δ5 < 0",
      (row) => delta5(row) !== null && delta5(row) < 0, coolingSort);
    add("Cold · RAVI < 20",
      (row) => value(row) !== null && value(row) < 20, raviSort);
  } else if (tab === "rs") {
    add(STOCK_WEEKLY_GROUP,
      (row) => typeof row.rsRating === "number"
        && row.rsRating >= STOCK_WEEKLY_RS_MIN
        && typeof row.chg1w === "number" && row.chg1w > 0);
    add("Strong · RS ≥ 80",
      (row) => typeof row.rsRating === "number" && row.rsRating >= 80);
    add("Mid · RS 20–79",
      (row) => typeof row.rsRating === "number" && row.rsRating >= 20 && row.rsRating < 80);
    add("Weak · RS < 20",
      (row) => typeof row.rsRating === "number" && row.rsRating < 20);
  } else if (tab === "weis") {
    add("Bullish", (row) => Boolean((row.signals?.weis || {}).bullish));
    add("Bearish", (row) => Boolean((row.signals?.weis || {}).bearish));
    add("Sticky", (row) => Boolean((row.signals?.weis || {}).sticky));
  } else if (tab === "macd") {
    add("Bullish crossover", (row) => Boolean((row.signals?.macd || {}).bull));
    add("Bearish crossover", (row) => Boolean((row.signals?.macd || {}).bear));
    add("Accelerating", (row) => Boolean((row.signals?.macd || {}).accelerating));
    add("Decelerating", (row) => Boolean((row.signals?.macd || {}).decelerating));
    add("Bullish divergence", (row) => Boolean((row.signals?.macd || {}).bullDiv));
    add("Bearish divergence", (row) => Boolean((row.signals?.macd || {}).bearDiv));
  } else if (tab === "robo") {
    const scoreSort = (a, b) => {
      if (a.camScore !== b.camScore) return b.camScore - a.camScore;
      if (a.camWhales !== b.camWhales) return b.camWhales - a.camWhales;
      if (a.camLargeDots !== b.camLargeDots) {
        return b.camLargeDots - a.camLargeDots;
      }
      if (a.camObvSpikes !== b.camObvSpikes) {
        return b.camObvSpikes - a.camObvSpikes;
      }
      return defaultSort(a, b);
    };
    const bySymbol = new Map(rows.map((row) => [row.symbol, row]));
    const roboRow = (setup, interval) => {
      const base = bySymbol.get(setup.symbol) || { symbol: setup.symbol };
      const status = {
        entered: "Entered", partial: "50% sold · stop at BE",
        closed: `Closed · ${roboR(setup.netR)} net`,
        waiting_sqz: "Waiting SQZ", pending: "Pending",
        missed: "Missed · not traded", expired: "Expired · not traded",
        invalid: "Invalid risk · not traded",
      }[setup.status] || setup.status;
      return {
        ...base,
        camScore: Number(setup.score) || 0,
        camWhales: Number(setup.scoreWhales) || 0,
        camLargeDots: Number(setup.scoreLargeDots) || 0,
        camObvSpikes: Number(setup.scoreObvSpikes) || 0,
        camSmallDots: Number(setup.scoreSmallDots) || 0,
        roboStatus: setup.dataGap ? `${status} · data gap` : status,
        roboId: setup.id,
        roboTimeframe: interval,
        roboLine: setup.line,
        roboEntry: setup.entry,
      };
    };
    for (const [interval, label] of [["1h", "1H"], ["30m", "30M"]]) {
      const slot = STOCKS.robo?.[interval];
      const setups = slot?.setups || [];
      const pending = setups
        .filter((setup) => ["pending", "waiting_sqz"].includes(setup.status))
        .map((setup) => roboRow(setup, interval))
        .sort(scoreSort);
      const entered = setups
        .filter((setup) => ["entered", "partial"].includes(setup.status))
        .map((setup) => roboRow(setup, interval))
        .sort(scoreSort);
      if (pending.length || slot?.ready) {
        groups.push({
          label: `RoboTrader · ${label} · Pending`,
          members: pending,
          timeframe: interval,
        });
      }
      if (entered.length) {
        groups.push({
          label: `RoboTrader · ${label} · Open paper trades`,
          members: entered,
          timeframe: interval,
        });
      }
      for (const [title, statuses] of [
        ["Closed paper trades", ["closed"]],
        ["Not traded", ["missed", "expired", "invalid"]],
      ]) {
        const members = setups.filter((setup) => statuses.includes(setup.status))
          .map((setup) => roboRow(setup, interval));
        if (members.length) groups.push({
          label: `RoboTrader · ${label} · ${title}`, members, timeframe: interval,
        });
      }
    }
  } else if (isCammoTab(tab)) {
    const spec = stockCammoSpec(tab);
    const slot = STOCKS.camLtf?.[spec.interval];
    if (slot?.ready && slot.states) {
      const state = (row) => slot.states[row.symbol] || {};
      const current = (row) => state(row).barCurrent === true;
      add("BUY", (row) => current(row) && Boolean(state(row).buy));
      add("SELL", (row) => current(row) && Boolean(state(row).sell));
      if (slot.sqzReady) {
        const scoreValue = (row) => Number(state(row).score) || 0;
        const whaleValue = (row) => Number(state(row).scoreWhales) || 0;
        const largeValue = (row) => Number(state(row).scoreLargeDots) || 0;
        const obvValue = (row) => Number(state(row).scoreObvSpikes) || 0;
        const smallValue = (row) => Number(state(row).scoreSmallDots) || 0;
        const scoreSort = (a, b) => {
          if (a.camScore !== b.camScore) return b.camScore - a.camScore;
          if (a.camWhales !== b.camWhales) return b.camWhales - a.camWhales;
          if (a.camLargeDots !== b.camLargeDots) {
            return b.camLargeDots - a.camLargeDots;
          }
          if (a.camObvSpikes !== b.camObvSpikes) {
            return b.camObvSpikes - a.camObvSpikes;
          }
          return defaultSort(a, b);
        };
        const buyMembers = rows
          .filter((row) => state(row).stickyBuyQualified === true)
          .map((row) => ({
            ...row,
            camScore: scoreValue(row),
            camWhales: whaleValue(row),
            camLargeDots: largeValue(row),
            camObvSpikes: obvValue(row),
            camSmallDots: smallValue(row),
          }))
          .sort(scoreSort);
        if (buyMembers.length) {
          groups.push({
            label: `Sticky BUY · ${spec.label} · last ${
              spec.sessions} session${spec.sessions === 1 ? "" : "s"
            } · SQZ active`,
            members: buyMembers,
          });
        }
        add(`Sticky SELL · ${spec.label} · last ${
          spec.sessions} session${spec.sessions === 1 ? "" : "s"
        } · SQZ active`,
        (row) => state(row).stickySellQualified === true);
      }
    }
  } else if (tab === "lmacd") {
    const state = (row) => row.signals?.lmacd || {};
    add("Bullish cross", (row) => Boolean(state(row).bullishCross));
    add("Bearish cross", (row) => Boolean(state(row).bearishCross));
    const pivotLowSort = (a, b) => {
      const av = stockLmacdSignalLow(a);
      const bv = stockLmacdSignalLow(b);
      const aa = av ? av.age : Infinity;
      const bb = bv ? bv.age : Infinity;
      if (aa !== bb) return aa - bb;
      return a.symbol.localeCompare(b.symbol);
    };
    add("First cross", (row) => Boolean(state(row).firstCrossRecent));
    const antiSort = (a, b) => {
      const av = stockLmacdAntiDistance(a);
      const bv = stockLmacdAntiDistance(b);
      const aa = av === null ? Infinity : av;
      const bb = bv === null ? Infinity : bv;
      if (aa !== bb) return aa - bb;
      return a.symbol.localeCompare(b.symbol);
    };
    add("ANTI pullback", (row) => Boolean(state(row).antiActive), antiSort);
    add("Bullish divergence", (row) => Boolean(state(row).bullDivergence));
    add("Bearish divergence", (row) => Boolean(state(row).bearDivergence));
    add("Signal pivot low", (row) => {
      const low = stockLmacdSignalLow(row);
      return low !== null && low.age <= STOCK_LMACD_PIVOT_WINDOW;
    }, pivotLowSort);
    add("Histogram flipped bullish", (row) => Boolean(state(row).histogramFlippedBullish));
    add("Histogram flipped bearish", (row) => Boolean(state(row).histogramFlippedBearish));
  } else if (tab === "dss") {
    add("Bullish crossover", (row) => Boolean((row.signals?.dss || {}).bull));
    add("Bearish crossover", (row) => Boolean((row.signals?.dss || {}).bear));
    add("Overbought", (row) => Boolean((row.signals?.dss || {}).overbought));
    add("Oversold", (row) => Boolean((row.signals?.dss || {}).oversold));
  } else if (tab === "cmf") {
    const cmfOf = (row) => row.signals?.cmf || {};
    add("Flag", (row) => Boolean(cmfOf(row).flag));
    add("Pre-flag", (row) => Boolean(cmfOf(row).preFlag));
    add("Rising pivots", (row) => Boolean(cmfOf(row).rising));
    add("Falling highs", (row) => Boolean(cmfOf(row).fallingHighs));
    add("Accumulation", (row) => Boolean(cmfOf(row).accumulation));
    add("Bullish divergence", (row) => Boolean(cmfOf(row).bullishDiv));
    add("Divergence streak", (row) => Boolean(cmfOf(row).bullDivStreak));
  } else if (tab === "efvr") {
    const efvrOf = (row) => row.signals?.efvr || {};
    add("Score cross", (row) => Boolean(efvrOf(row).scoreCross));
    add("Hold", (row) => Boolean(efvrOf(row).hold));
    add("Accumulation", (row) => Boolean(efvrOf(row).accumulation));
    add("Pocket pivot", (row) => Boolean(efvrOf(row).pocketPivot));
    add("Green dots", (row) => Boolean(efvrOf(row).greenDot));
    add("Red dots", (row) => Boolean(efvrOf(row).redDot));
  } else if (tab === "avwap") {
    const av = (row) => row.signals?.avwap || {};
    add("Inside band", (row) => Boolean(av(row).insideBand));
    add("Above band", (row) => Boolean(av(row).aboveBand));
    add("Below band", (row) => Boolean(av(row).belowBand));
    add("Gap anchor 2×ATR breach", (row) => Boolean(av(row).gapAtrAlert));
  } else if (tab === "sqz") {
    const ttm = window.ChartTtm;
    if (ttm) {
      for (const group of ttm.TTM_GROUPS) {
        add(group.label, (row) => ttm.ttmMatches(row.signals?.ttm, group.key));
      }
    }
  }
  return groups;
}

function stockGroupId(index) {
  return `stock-group-${index}`;
}

function stockChartGroupId(index) {
  return `stock-chart-group-${index}`;
}

function stockJumpHtml(groups, idFor = stockGroupId) {
  return groups.map((group, index) => (
    `<button type="button" class="stocks-jump-item" `
    + `data-stock-jump="${idFor(index)}">`
    + `<span>${htmlEsc(group.label)}</span>`
    + `<small>${group.members.length}</small></button>`
  )).join("");
}

let stocksJumpScrollHandler = null;

function hideStocksJump() {
  const nav = $("stocks-jump");
  if (nav) nav.hidden = true;
  const rows = $("stocks-jump-rows");
  if (rows) rows.innerHTML = "";
  const view = $("view-stocks");
  if (stocksJumpScrollHandler && view) {
    view.removeEventListener("scroll", stocksJumpScrollHandler);
  }
  stocksJumpScrollHandler = null;
}

function showStocksJump(groups, idFor = stockGroupId) {
  const nav = $("stocks-jump");
  const rows = $("stocks-jump-rows");
  if (!nav || !rows || groups.length < 2) return;
  rows.innerHTML = stockJumpHtml(groups, idFor);
  nav.hidden = false;
  bindStocksJump();
}

function bindStocksJump() {
  const nav = $("stocks-jump");
  const view = $("view-stocks");
  if (!nav || !view) return;
  const items = [...nav.querySelectorAll("[data-stock-jump]")];
  const sections = items
    .map((item) => document.getElementById(item.dataset.stockJump))
    .filter(Boolean);
  if (!items.length || !sections.length) return;
  const setActive = (id) => {
    for (const item of items) {
      const active = item.dataset.stockJump === id;
      item.classList.toggle("active", active);
      if (active) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    }
  };
  for (const item of items) {
    item.onclick = () => {
      const target = document.getElementById(item.dataset.stockJump);
      if (!target) return;
      target.scrollIntoView({ behavior: "auto", block: "start" });
      setActive(item.dataset.stockJump);
    };
  }
  if (stocksJumpScrollHandler) {
    view.removeEventListener("scroll", stocksJumpScrollHandler);
  }
  stocksJumpScrollHandler = () => {
    const viewTop = view.getBoundingClientRect().top + 16;
    let activeId = sections[0].id;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= viewTop) activeId = section.id;
      else break;
    }
    setActive(activeId);
  };
  view.addEventListener("scroll", stocksJumpScrollHandler, { passive: true });
  stocksJumpScrollHandler();
}

/* ---------------- stocks dashboard ---------------- */
const STOCK_HORIZONS = [
  ["1D", "chg1d"], ["1W", "chg1w"], ["1M", "chg1m"],
  ["3M", "chg3m"], ["6M", "chg6m"], ["1Y", "chg1y"],
];

const STOCK_TWENTY_MOVE = 20;
const STOCK_TWENTY_TOP = 10;

const STOCK_TAB_LABELS = {
  dashboard: "Dashboard", twenty: "20% Study", roc: "ROC",
  pocket: "Pocket Pivot", rs: "RS", macd: "MACD",
};

const STOCK_DIST_RS = [
  { label: "Strong ≥80", tone: "up", test: (value) => value >= 80 },
  { label: "Mid 20–79", tone: "mid", test: (value) => value >= 20 && value < 80 },
  { label: "Weak <20", tone: "down", test: (value) => value < 20 },
];

const STOCK_DIST_ROC = [
  { label: "Strong >70", tone: "up", test: (value) => value > 70 },
  { label: "Neutral 30–70", tone: "mid", test: (value) => value >= 30 && value <= 70 },
  { label: "Weak <30", tone: "down", test: (value) => value < 30 },
];

const STOCK_DIST_RAVI = [
  { label: "Hot ≥80", tone: "up", test: (value) => value >= 80 },
  { label: "Warm 60–79", tone: "up", test: (value) => value >= 60 && value < 80 },
  { label: "Neutral 40–59", tone: "mid", test: (value) => value >= 40 && value < 60 },
  { label: "Cool 20–39", tone: "down", test: (value) => value >= 20 && value < 40 },
  { label: "Cold <20", tone: "down", test: (value) => value < 20 },
];

const STOCK_POCKET_LOOKBACKS = [
  ["10D", "d10"], ["25D", "d25"], ["65D", "d65"],
  ["100D", "d100"], ["200D", "d200"],
];
const STOCK_POCKET_TOP = 10;
const STOCK_POCKET_TAB_TOP = 30;
const STOCK_POCKET_MIN_ADR = 3.0;

function stockNumText(value, digits = 1) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits) : "—";
}

function stockPctText(value, digits = 2) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function stockTone(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0)
    return "flat";
  return value > 0 ? "up" : "down";
}

function stockMedian(values) {
  const nums = values
    .filter((value) => typeof value === "number" && Number.isFinite(value))
    .sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function stockBreadth(rows, key) {
  const values = rows.map((row) => stockNumber(row[key]))
    .filter((value) => value !== null);
  const up = values.filter((value) => value > 0).length;
  const down = values.filter((value) => value < 0).length;
  return {
    n: values.length,
    up,
    down,
    flat: values.length - up - down,
    median: stockMedian(values),
    pctUp: values.length ? (up / values.length) * 100 : null,
  };
}

function stockSortedBy(rows, key, descending = true) {
  return rows
    .filter((row) => typeof row[key] === "number" && Number.isFinite(row[key]))
    .sort((a, b) => (descending ? b[key] - a[key] : a[key] - b[key]));
}

function stockTwentyMove(row) {
  return stockNumber(row.chg1w);
}

function stockTwentyLabel(direction) {
  return `${direction === "up" ? "Up" : "Down"} ${STOCK_TWENTY_MOVE}%+ · 5D`;
}

function stockTwentyRows(rows, direction) {
  return rows
    .filter((row) => {
      const move = stockTwentyMove(row);
      if (move === null) return false;
      return direction === "up"
        ? move >= STOCK_TWENTY_MOVE
        : move <= -STOCK_TWENTY_MOVE;
    })
    .sort((a, b) => {
      const av = stockTwentyMove(a);
      const bv = stockTwentyMove(b);
      if (av !== bv) return direction === "up" ? bv - av : av - bv;
      return (stockRs(b) ?? -1) - (stockRs(a) ?? -1)
        || a.symbol.localeCompare(b.symbol);
    });
}

function stockGroupTone(label) {
  const text = label.toLowerCase();
  if (/buy|bull|strong|accum|rising|flag|pocket|green|above|hold|diverg|heating|warm|hot|spike/
    .test(text)) return "up";
  if (/sell|bear|weak|fall|red|below|cooling|cold/.test(text)) return "down";
  return "flat";
}

/** Accent color for a Stocks chart-section header. */
function stockSectionAccent(label) {
  const text = String(label || "").toLowerCase();
  const ttm = window.ChartTtm;
  const theme = currentTheme();
  if (STOCKS.tab === "sqz") {
    const squeeze = (state, fallback) => (
      typeof ttm?.ttmSqueezeColor === "function"
        ? ttm.ttmSqueezeColor(state, theme) : fallback);
    if (/high squeeze/.test(text)) return squeeze(3, "#ff9800");
    if (/mid squeeze/.test(text)) return squeeze(2, "#f23645");
    if (/low squeeze/.test(text)) {
      return squeeze(1, theme === "dark" ? "#94a3b8" : "#363A45");
    }
    if (/no squeeze/.test(text)) return squeeze(0, "#00e676");
    if (/bearish|diverg/.test(text)) return "#d95f5f";
    if (/a-class|bullish/.test(text)) return "#2ea86b";
    if (/started|fired|active/.test(text)) return "#f59e0b";
    return "#4da3ff";
  }
  const tone = stockGroupTone(label);
  return tone === "up" ? "#2ea86b" : tone === "down" ? "#d95f5f" : "#4da3ff";
}

function stockHeatClass(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (value > 0)
    return value >= 3 ? "heat-up-3" : value >= 1 ? "heat-up-2" : "heat-up-1";
  if (value < 0)
    return value <= -3 ? "heat-down-3" : value <= -1 ? "heat-down-2" : "heat-down-1";
  return "heat-flat";
}

function stockSummaryHtml(rows) {
  const day = stockBreadth(rows, "chg1d");
  const month = stockBreadth(rows, "chg1m");
  const rsValues = rows.map(stockRs).filter((value) => value !== null);
  const rs80 = rsValues.filter((value) => value >= 80).length;
  const highSqueeze = rows.filter(
    (row) => (row.signals?.squeeze ?? 0) === 3).length;
  const rtBuys = rows.filter(
    (row) => Boolean((row.signals?.rt || {}).buy)).length;
  const raviWarming = rows.filter((row) => {
    const delta = stockRaviDelta5(row);
    return delta !== null && delta > 0;
  }).length;
  const twentyUp = stockTwentyRows(rows, "up").length;
  const twentyDown = stockTwentyRows(rows, "down").length;
  const asOf = STOCKS.meta?.asOf;
  const filterBits = [];
  if (STOCKS.sector) filterBits.push(htmlEsc(STOCKS.sector));
  if (STOCKS.query.trim()) filterBits.push(`“${htmlEsc(STOCKS.query.trim())}”`);
  return `<div class="stocks-dash-summary">
    <span><b>${rows.length}</b> stocks${
      filterBits.length ? ` · ${filterBits.join(" · ")}` : ""}</span>
    <span class="sep"></span>
    <span><b class="up">${day.up}</b> up / <b class="down">${day.down}</b> down · 1D</span>
    <span class="sep"></span>
    <span>Median 1D <b class="${stockTone(day.median)}">${stockPctText(day.median)}</b></span>
    <span>Median 1M <b class="${stockTone(month.median)}">${stockPctText(month.median)}</b></span>
    <span class="sep"></span>
    <span><b class="up">${twentyUp}</b> up / <b class="down">${twentyDown}</b> down · 20% study 5D</span>
    <span class="sep"></span>
    <span>Median RS <b>${stockNumText(stockMedian(rsValues), 0)}</b> · <b>${rs80}</b> rated ≥80</span>
    <span class="sep"></span>
    <span><b>${highSqueeze}</b> high squeeze · <b>${rtBuys}</b> new RT buys</span>
    <span><b>${raviWarming}</b> RAVI warming · 5D</span>
    ${asOf ? `<span class="src">as of ${htmlEsc(asOf)}</span>` : ""}
  </div>`;
}

function stockBreadthTableHtml(rows) {
  const body = STOCK_HORIZONS.map(([label, key]) => {
    const breadth = stockBreadth(rows, key);
    return `<tr>
      <td>${label}</td>
      <td class="num ${stockTone(breadth.median)}">${stockPctText(breadth.median)}</td>
      <td class="num">${breadth.pctUp === null ? "—" : `${breadth.pctUp.toFixed(0)}%`}</td>
      <td class="num up">${breadth.up}</td>
      <td class="num down">${breadth.down}</td>
      <td class="num flat">${breadth.flat}</td>
    </tr>`;
  }).join("");
  return `<section class="stocks-dash-section">
    <h3>Breadth</h3>
    <div class="stock-table-wrap stocks-dash-table-wrap">
      <table class="stock-table stocks-dash-table">
        <thead><tr>
          <th>Horizon</th><th class="num">Median</th><th class="num">% up</th>
          <th class="num">Up</th><th class="num">Down</th><th class="num">Flat</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
}

function stockDistributionHtml(title, field, buckets, rows) {
  const values = rows.map((row) => stockNumber(row[field]))
    .filter((value) => value !== null);
  const counts = buckets.map((bucket) => ({
    ...bucket,
    count: values.filter(bucket.test).length,
  }));
  const total = values.length;
  const bar = counts.map((bucket) => {
    const share = total ? (bucket.count / total) * 100 : 0;
    return share
      ? `<span class="${bucket.tone}" style="width:${share.toFixed(2)}%"></span>`
      : "";
  }).join("");
  const body = counts.map((bucket) => `
    <div class="stocks-dist-row">
      <span class="dot ${bucket.tone}"></span>
      <span>${htmlEsc(bucket.label)}</span>
      <b>${bucket.count}</b>
      <small>${total ? `${Math.round((bucket.count / total) * 100)}%` : "—"}</small>
    </div>`).join("");
  return `<div class="stocks-dash-card">
    <header>
      <h4>${htmlEsc(title)}</h4>
      <span class="src">${total ? `${total} stocks` : "no data"}</span>
    </header>
    <div class="stocks-dist-bar">${bar
      || '<span class="flat" style="width:100%"></span>'}</div>
    <div class="stocks-dist-rows">${body}</div>
  </div>`;
}

function stockSignalCardsHtml(rows) {
  return STOCK_TABS.filter(stockTabAllowed).map((family) => {
    const groups = stockGroups(family, rows);
    const active = new Set();
    for (const group of groups)
      for (const member of group.members) active.add(member.symbol);
    const body = groups.length
      ? groups.map((group) => `<button type="button" class="stocks-signal-row"
          data-dash-tab="${family}" data-dash-group="${htmlEsc(group.label)}">
          <span>${htmlEsc(group.label)}</span>
          <span class="count ${stockGroupTone(group.label)}">${group.members.length}</span>
        </button>`).join("")
      : '<div class="stocks-signal-empty">No active signals</div>';
    return `<div class="stocks-signal-card">
      <button type="button" class="stocks-signal-head" data-dash-tab="${family}">
        <span>${htmlEsc(STOCK_TAB_LABELS[family])}</span>
        <small>${active.size} stocks</small>
      </button>
      <div class="stocks-signal-rows">${body}</div>
    </div>`;
  }).join("");
}

function stockLeaderHtml(row) {
  return row
    ? `<button type="button" class="stocks-inline-symbol"
        data-dash-symbol="${htmlEsc(row.symbol)}">${htmlEsc(row.symbol)}${sugarMark(row.symbol)}</button>`
    : "—";
}

function stockSectorTableHtml(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const name = stockSector(row) || "Unclassified";
    if (!grouped.has(name)) grouped.set(name, []);
    grouped.get(name).push(row);
  }
  const stats = [...grouped.entries()].map(([name, members]) => {
    const day = stockBreadth(members, "chg1d");
    const month = stockBreadth(members, "chg1m");
    const ratings = members.map(stockRs).filter((value) => value !== null);
    return {
      name,
      count: members.length,
      day,
      month,
      medianRs: stockMedian(ratings),
      rs80: ratings.filter((value) => value >= 80).length,
      leader: stockSortedBy(members, "chg1d")[0],
    };
  }).sort((a, b) => (b.day.median ?? -Infinity) - (a.day.median ?? -Infinity)
    || a.name.localeCompare(b.name));
  const body = stats.map((item) => `<tr
      data-dash-sector="${htmlEsc(item.name)}"
      class="${item.name === STOCKS.sector ? "active" : ""}"
      title="Filter stocks to ${htmlEsc(item.name)}">
      <td><b>${htmlEsc(item.name)}</b></td>
      <td class="num">${item.count}</td>
      <td class="num">${item.day.pctUp === null ? "—" : `${item.day.pctUp.toFixed(0)}%`}</td>
      <td class="num ${stockHeatClass(item.day.median)}">${stockPctText(item.day.median)}</td>
      <td class="num ${stockHeatClass(item.month.median)}">${stockPctText(item.month.median)}</td>
      <td class="num">${stockNumText(item.medianRs, 0)}</td>
      <td class="num">${item.rs80}</td>
      <td>${stockLeaderHtml(item.leader)}</td>
    </tr>`).join("");
  return `<section class="stocks-dash-section">
    <h3>Sectors</h3>
    <div class="stock-table-wrap stocks-dash-table-wrap">
      <table class="stock-table stocks-dash-table">
        <thead><tr>
          <th>Sector</th><th class="num">Stocks</th><th class="num">1D % up</th>
          <th class="num">Med 1D</th><th class="num">Med 1M</th>
          <th class="num">Med RS</th><th class="num">RS ≥80</th><th>Leader</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
}

function stockIndustryTableHtml(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const name = stockIndustry(row) || "Unclassified";
    if (!grouped.has(name)) grouped.set(name, []);
    grouped.get(name).push(row);
  }
  const stats = [...grouped.entries()].map(([name, members]) => {
    const month = stockBreadth(members, "chg1m");
    return {
      name,
      count: members.length,
      month,
      leader: stockSortedBy(members, "chg1m")[0],
    };
  }).sort((a, b) => (b.month.median ?? -Infinity) - (a.month.median ?? -Infinity)
    || a.name.localeCompare(b.name)).slice(0, 10);
  const body = stats.map((item) => `<tr
      data-dash-industry="${htmlEsc(item.name)}"
      title="View ${htmlEsc(item.name)} stocks">
      <td><b>${htmlEsc(item.name)}</b></td>
      <td class="num">${item.count}</td>
      <td class="num ${stockHeatClass(item.month.median)}">${stockPctText(item.month.median)}</td>
      <td class="num">${item.month.pctUp === null ? "—" : `${item.month.pctUp.toFixed(0)}%`}</td>
      <td>${stockLeaderHtml(item.leader)}</td>
    </tr>`).join("");
  return `<section class="stocks-dash-section">
    <h3>Industry leaders · 1M</h3>
    <div class="stock-table-wrap stocks-dash-table-wrap">
      <table class="stock-table stocks-dash-table">
        <thead><tr>
          <th>Industry</th><th class="num">Stocks</th><th class="num">Med 1M</th>
          <th class="num">% up</th><th>Leader</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
}

function stockMoverCardHtml(title, rows, key, descending, kind = "pct") {
  const list = stockSortedBy(rows, key, descending).slice(0, 5);
  const body = list.length ? list.map((row) => {
    const value = row[key];
    const text = kind === "rs" ? stockNumText(value, 0)
      : kind === "num" ? stockNumText(value, 1)
        : kind === "delta" ? `${value >= 0 ? "+" : ""}${stockNumText(value, 0)}`
          : stockPctText(value);
    const tone = kind === "pct" ? stockTone(value) : "";
    return `<li><button type="button" class="stocks-mover-row"
        data-dash-symbol="${htmlEsc(row.symbol)}">
        <span class="sym">${htmlEsc(row.symbol)}${sugarMark(row.symbol)}</span>
        <span class="sec">${htmlEsc(stockSector(row) || "—")}</span>
        <span class="val ${tone}">${text}</span>
      </button></li>`;
  }).join("") : '<li class="stocks-mover-empty">No data</li>';
  return `<div class="stocks-mover">
    <h4>${htmlEsc(title)}</h4>
    <ol>${body}</ol>
  </div>`;
}

function stockWeeklyValue(row, key) {
  if (key === "symbol") return row.symbol || "";
  if (key === "sector") return stockSector(row);
  if (key === "industry") return stockIndustry(row);
  return stockNumber(row[key]);
}

function stockWeeklyCompare(a, b, key, dir) {
  const sign = dir === "asc" ? 1 : -1;
  const av = stockWeeklyValue(a, key);
  const bv = stockWeeklyValue(b, key);
  const aMissing = av === null || av === undefined || av === "";
  const bMissing = bv === null || bv === undefined || bv === "";
  if (aMissing !== bMissing) return aMissing ? 1 : -1;
  if (!aMissing) {
    if (typeof av === "number" && typeof bv === "number") {
      if (av !== bv) return (av - bv) * sign;
    } else {
      const cmp = String(av).localeCompare(String(bv));
      if (cmp !== 0) return cmp * sign;
    }
  }
  const ar = stockNumber(a.rsRating);
  const br = stockNumber(b.rsRating);
  if (ar !== null && br !== null && ar !== br) return br - ar;
  if (ar === null && br !== null) return 1;
  if (br === null && ar !== null) return -1;
  return (a.symbol || "").localeCompare(b.symbol || "");
}

function stockWeeklyLeaders(rows) {
  const { industry, sortKey, sortDir } = STOCKS.weekly;
  return rows.filter((row) => typeof row.rsRating === "number"
    && row.rsRating >= STOCK_WEEKLY_RS_MIN
    && typeof row.chg1w === "number" && row.chg1w > 0
    && (!industry || stockIndustry(row) === industry))
    .sort((a, b) => stockWeeklyCompare(a, b, sortKey, sortDir));
}

function stockWeeklyLeadersHtml(rows) {
  const weekly = STOCKS.weekly;
  const highRsAll = rows.filter((row) => typeof row.rsRating === "number"
    && row.rsRating >= STOCK_WEEKLY_RS_MIN);
  const industries = [...new Set(highRsAll.map(stockIndustry).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  if (weekly.industry && !industries.includes(weekly.industry))
    weekly.industry = "";
  const highRs = highRsAll.filter((row) => !weekly.industry
    || stockIndustry(row) === weekly.industry);
  const highRsWeek = highRs.filter((row) => typeof row.chg1w === "number");
  const leaders = stockWeeklyLeaders(rows);
  const visible = leaders.slice(0, 10);
  const median = stockMedian(leaders.map((row) => row.chg1w));
  const scope = weekly.industry ? `${htmlEsc(weekly.industry)} · ` : "";
  const note = highRsWeek.length
    ? `${scope}RS ≥ 80 · ${leaders.length} of ${highRsWeek.length} are up this week`
      + `${median === null ? "" : ` · median 1W ${stockPctText(median)}`}`
    : highRs.length
      ? `${scope}No weekly data for the RS ≥80 names in this filter.`
      : `${scope}No RS ≥80 names in the current filter.`;
  const action = leaders.length > visible.length
    ? `<button type="button" class="stocks-dash-action"
        data-weekly-view-all="${htmlEsc(weekly.industry)}">
        View all ${leaders.length}
      </button>`
    : "";
  const industrySelect = industries.length > 1
    ? `<label class="stocks-weekly-filter">Industry
        <select data-weekly-industry aria-label="Filter weekly leaders by industry">
          <option value="">All industries</option>
          ${industries.map((name) => `<option value="${htmlEsc(name)}"
            ${name === weekly.industry ? "selected" : ""}>${htmlEsc(name)}</option>`).join("")}
        </select>
      </label>`
    : "";
  const header = (name, label, numeric = false) => {
    const active = weekly.sortKey === name;
    const dir = active ? (weekly.sortDir === "asc" ? "ascending" : "descending") : "none";
    const arrow = active ? (weekly.sortDir === "asc" ? " ▲" : " ▼") : "";
    return `<th class="${numeric ? "num" : ""}" aria-sort="${dir}"><button
      type="button" data-weekly-sort="${name}">${label}${arrow}</button></th>`;
  };
  const body = visible.map((row) => `<tr data-dash-symbol="${htmlEsc(row.symbol)}"
      title="Open ${htmlEsc(row.symbol)} detail">
      <td><b>${htmlEsc(row.symbol)}</b>${sugarMark(row.symbol)}</td>
      <td>${htmlEsc(stockSector(row) || "—")}</td>
      <td>${htmlEsc(stockIndustry(row) || "—")}</td>
      <td class="num ${stockTone(row.chg1w)}">${stockPctText(row.chg1w)}</td>
      <td class="num ${stockTone(row.chg1d)}">${stockPctText(row.chg1d)}</td>
      <td class="num ${stockTone(row.chg1m)}">${stockPctText(row.chg1m)}</td>
      <td class="num">${stockNumText(row.rsRating, 0)}</td>
    </tr>`).join("");
  const table = visible.length
    ? `<div class="stock-table-wrap stocks-dash-table-wrap">
        <table class="stock-table stocks-dash-table">
          <thead><tr>
            ${header("symbol", "Symbol")}${header("sector", "Sector")}
            ${header("industry", "Industry")}${header("chg1w", "1W", true)}
            ${header("chg1d", "1D", true)}${header("chg1m", "1M", true)}
            ${header("rsRating", "RS", true)}
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>`
    : highRsWeek.length
      ? `<div class="stocks-dash-empty">No high-RS leaders are up this week${
        weekly.industry ? ` in ${htmlEsc(weekly.industry)}` : " for the current filter"}.</div>`
      : "";
  return `<section class="stocks-dash-section">
    <div class="stocks-dash-section-head">
      <div>
        <h3>Weekly leaders · high RS</h3>
        <p class="src">${note}</p>
      </div>
      <div class="stocks-weekly-controls">
        ${industrySelect}
        ${action}
      </div>
    </div>
    ${table}
  </section>`;
}

function stockPocketCount(row, key) {
  const value = row.pocketCounts?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stockPocketAdr(row) {
  const value = row.adr;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stockPocketEligible(row, key) {
  const adr = stockPocketAdr(row);
  return (stockPocketCount(row, key) ?? 0) > 0
    && adr !== null && adr > STOCK_POCKET_MIN_ADR;
}

function stockPocketRanked(rows, key, limit) {
  return rows
    .filter((row) => stockPocketEligible(row, key))
    .sort((a, b) => (stockPocketCount(b, key) ?? 0)
      - (stockPocketCount(a, key) ?? 0)
      || (stockRs(b) ?? -1) - (stockRs(a) ?? -1)
      || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
}

function stockPocketTableHtml(rows) {
  const hasCounts = rows.some((row) => STOCK_POCKET_LOOKBACKS
    .some(([, key]) => stockPocketCount(row, key) !== null));
  if (!hasCounts || !rows.some((row) => stockPocketAdr(row) !== null)) return "";
  const tables = STOCK_POCKET_LOOKBACKS.map(([label, key]) => {
    const ranked = stockPocketRanked(rows, key, STOCK_POCKET_TOP);
    const eligible = rows.filter((row) => stockPocketEligible(row, key)).length;
    const body = ranked.map((row) => `<tr data-dash-symbol="${htmlEsc(row.symbol)}"
        title="Open ${htmlEsc(row.symbol)} detail">
        <td><b>${htmlEsc(row.symbol)}</b>${sugarMark(row.symbol)}</td>
        <td>${htmlEsc(stockIndustry(row) || "—")}</td>
        <td class="num">${stockPocketCount(row, key) ?? 0}</td>
        <td class="num">${stockPocketAdr(row).toFixed(1)}%</td>
        <td class="num">${stockNumText(row.rsRating, 0)}</td>
      </tr>`).join("");
    return `<div class="stocks-dash-card stocks-pocket-card">
      <header>
        <h4>${label}</h4>
        <span class="src">${ranked.length
          ? `${ranked.length} of ${eligible}`
          : "none"}</span>
      </header>
      ${ranked.length ? `<div class="stock-table-wrap stocks-dash-table-wrap">
        <table class="stock-table stocks-dash-table">
          <thead><tr>
            <th>Symbol</th><th>Industry</th>
            <th class="num">PP</th><th class="num">ADR</th><th class="num">RS</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>` : '<div class="stocks-dash-empty">No pocket pivots.</div>'}
    </div>`;
  }).join("");
  return `<section class="stocks-dash-section">
    <div class="stocks-dash-section-head">
      <div>
        <h3>Pocket pivots · EFFvR</h3>
        <p class="src">Top ${STOCK_POCKET_TOP} by completed pocket pivots per lookback
          · 10 / 25 / 65 / 100 / 200 bars · ADR &gt; ${
            STOCK_POCKET_MIN_ADR.toFixed(1)}% (20 sessions)</p>
      </div>
      <button type="button" class="stocks-dash-action"
        data-dash-tab="pocket">Open tab</button>
    </div>
    <div class="stocks-pocket-grid">${tables}</div>
  </section>`;
}

function stockTwentyCardHtml(rows, direction) {
  const label = stockTwentyLabel(direction);
  const members = stockTwentyRows(rows, direction);
  const visible = members.slice(0, STOCK_TWENTY_TOP);
  const median = stockMedian(members.map((row) => row.chg1w));
  const medianDay = stockMedian(members.map((row) => row.chg1d));
  const action = members.length > visible.length
    ? `<button type="button" class="stocks-dash-action"
        data-dash-tab="twenty" data-dash-group="${htmlEsc(label)}">
        View all ${members.length}</button>`
    : "";
  const body = visible.map((row) => `<tr data-dash-symbol="${htmlEsc(row.symbol)}"
      title="Open ${htmlEsc(row.symbol)} detail">
      <td><b>${htmlEsc(row.symbol)}</b>${sugarMark(row.symbol)}</td>
      <td>${htmlEsc(stockIndustry(row) || "—")}</td>
      <td class="num">${stockNumText(row.last, 2)}</td>
      <td class="num ${stockTone(row.chg1w)}">${stockPctText(row.chg1w)}</td>
      <td class="num ${stockTone(row.chg1d)}">${stockPctText(row.chg1d)}</td>
      <td class="num ${stockTone(row.chg1m)}">${stockPctText(row.chg1m)}</td>
      <td class="num">${stockNumText(row.rsRating, 0)}</td>
      <td class="num">${typeof row.adr === "number"
        ? `${row.adr.toFixed(1)}%` : "—"}</td>
    </tr>`).join("");
  return `<div class="stocks-dash-card stocks-twenty-card">
    <header>
      <h4>${htmlEsc(label)}</h4>
      <div class="stocks-twenty-meta">
        <span class="src">${members.length
          ? `${members.length} names · med 5D ${stockPctText(median)}`
            + `${medianDay === null ? "" : ` · med 1D ${stockPctText(medianDay)}`}`
          : "none"}</span>
        ${action}
      </div>
    </header>
    ${visible.length ? `<div class="stock-table-wrap stocks-dash-table-wrap">
      <table class="stock-table stocks-dash-table">
        <thead><tr>
          <th>Symbol</th><th>Industry</th><th class="num">Last</th>
          <th class="num">5D</th><th class="num">1D</th><th class="num">1M</th>
          <th class="num">RS</th><th class="num">ADR</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>` : `<div class="stocks-dash-empty">No stocks ${
      direction === "up" ? "up" : "down"} 20%+ over the last five sessions
      in this filter.</div>`}
  </div>`;
}


function stockTwentyTableHtml(rows) {
  const up = stockTwentyRows(rows, "up").length;
  const down = stockTwentyRows(rows, "down").length;
  const covered = rows.filter((row) => stockTwentyMove(row) !== null).length;
  return `<section class="stocks-dash-section">
    <div class="stocks-dash-section-head">
      <div>
        <h3>20% study · ±20% in 5 sessions</h3>
        <p class="src">Stockbee 20% study · ${up} up / ${down} down of ${
          covered} stocks with 5D data in the current filter</p>
      </div>
    </div>
    <div class="stocks-twenty-grid">
      ${stockTwentyCardHtml(rows, "up")}
      ${stockTwentyCardHtml(rows, "down")}
    </div>
  </section>`;
}

function stockDashboardHtml(rows) {
  return `<div class="stocks-dash">
    ${stockSummaryHtml(rows)}
    <div class="stocks-dash-grid">
      ${stockBreadthTableHtml(rows)}
      ${stockDistributionHtml("RS rating", "rsRating", STOCK_DIST_RS, rows)}
      ${stockDistributionHtml("RSI_ROC", "rsiRoc", STOCK_DIST_ROC, rows)}
      ${stockDistributionHtml("RAVI heat", "ravi", STOCK_DIST_RAVI, rows)}
    </div>
    <section class="stocks-dash-section">
      <h3>Signals</h3>
      <div class="stocks-signal-grid">${stockSignalCardsHtml(rows)}</div>
    </section>
    <div class="stocks-dash-grid stocks-dash-grid-wide">
      ${stockSectorTableHtml(rows)}
      ${stockIndustryTableHtml(rows)}
    </div>
    ${stockWeeklyLeadersHtml(rows)}
    ${stockTabAllowed("twenty") ? stockTwentyTableHtml(rows) : ""}
    <section class="stocks-dash-section">
      <h3>Movers &amp; leaders</h3>
      <div class="stocks-mover-grid">
        ${stockMoverCardHtml("Top gainers · 1D", rows, "chg1d", true)}
        ${stockMoverCardHtml("Top losers · 1D", rows, "chg1d", false)}
        ${stockMoverCardHtml("Top gainers · 1M", rows, "chg1m", true)}
        ${stockMoverCardHtml("Highest RS", rows, "rsRating", true, "rs")}
        ${stockMoverCardHtml("Fastest warming · 5D", rows, "raviDelta5", true, "delta")}
      </div>
    </section>
    ${stockTabAllowed("pocket") ? stockPocketTableHtml(rows) : ""}
  </div>`;
}

function stockRowHtml(tab, row, countKey = "") {
  const pct = (value) => typeof value === "number"
    ? `<span class="${value >= 0 ? "up" : "down"}">${value >= 0 ? "+" : ""}${value.toFixed(2)}%</span>`
    : "—";
  const num = (value, digits = 2) => typeof value === "number" ? value.toFixed(digits) : "—";
  return `<tr data-stock-symbol="${htmlEsc(row.symbol)}">
    <td><b>${htmlEsc(row.symbol)}</b>${sugarMark(row.symbol)}</td>
    <td>${htmlEsc(stockSector(row) || "—")}</td>
    <td>${htmlEsc(stockIndustry(row) || "—")}</td>
    <td class="num">${num(row.last)}</td>
    <td class="num">${pct(row.chg1d)}</td>
    <td class="num">${pct(row.chg1m)}</td>
    <td class="num">${row.rsRating ?? "—"}</td>
    <td>${htmlEsc(stockSignalText(tab, row, countKey))}</td>
  </tr>`;
}

function syncStockTabs() {
  const tabs = $("stocks-tabs");
  if (!tabs) return;
  for (const button of tabs.querySelectorAll("[data-stocktab]")) {
    const active = button.dataset.stocktab === STOCKS.tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  }
}

/** True when this user may open a Stocks tab (older servers allow all). */
function stockTabAllowed(tab) {
  if (!ME) return true;
  if (ME.role === "admin") return true;
  const allowed = ME.stocks_tabs;
  if (!Array.isArray(allowed)) return true;
  return allowed.includes(tab);
}

/** Hide the tabs — and their dashboard links — that are admin-only. */
function applyStocksTabVisibility() {
  const tabs = $("stocks-tabs");
  if (tabs) {
    for (const button of tabs.querySelectorAll("[data-stocktab]")) {
      button.style.display = stockTabAllowed(button.dataset.stocktab)
        ? "" : "none";
    }
    for (const sep of tabs.querySelectorAll(".stocks-tab-sep")) {
      const prev = sep.previousElementSibling;
      const next = sep.nextElementSibling;
      const prevHidden = !prev || (prev.matches("[data-stocktab]")
        && prev.style.display === "none");
      const nextHidden = !next || (next.matches("[data-stocktab]")
        && next.style.display === "none");
      sep.style.display = (prevHidden || nextHidden) ? "none" : "";
    }
  }
  if (!stockTabAllowed(STOCKS.tab)) STOCKS.tab = "dashboard";
}

function renderStocks() {
  syncStockTabs();
  syncStocksTimeframeControl();
  const sector = $("stocks-sector");
  if (sector && sector.options.length <= 1) {
    const sectors = [...new Set(STOCKS.list.map(stockSector).filter(Boolean))].sort();
    sector.innerHTML = `<option value="">All sectors</option>`
      + sectors.map((name) => `<option value="${htmlEsc(name)}">${htmlEsc(name)}</option>`).join("");
  }
  if (sector && sector.value !== STOCKS.sector) sector.value = STOCKS.sector;
  const search = $("stocks-search");
  if (search && search.value !== STOCKS.query) search.value = STOCKS.query;

  const rows = stockFiltered();
  const camStatus = isCammoTab(STOCKS.tab)
    ? camStatusHtml() : (STOCKS.tab === "robo" ? roboStatusHtml() : "");
  const count = $("stocks-count");
  if (count) count.textContent = `${rows.length} of ${STOCKS.list.length} stocks`;
  const status = $("stocks-status");
  const results = $("stocks-results");
  if (!results) return;
  hideStocksJump();
  if (!rows.length) {
    if (status) status.textContent = "No stocks match the filter.";
    results.innerHTML = stocksLiquidityFilterHtml() + camStatus;
    bindStocksLiquidityFilter(results);
    
    queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
    return;
  }
  if (STOCKS.tab === "dashboard") {
    if (status) status.textContent = "";
    results.innerHTML = stockDashboardHtml(rows);
    return;
  }

  let groups = stockGroups(STOCKS.tab, rows);
  if (STOCKS.group) {
    const match = groups.filter((group) => group.label === STOCKS.group);
    if (match.length) groups = match;
    else STOCKS.group = "";
  }
  if (!groups.length) {
    if (status) status.textContent = "No active signals in this family for the current filter.";
    results.innerHTML = stocksLiquidityFilterHtml() + camStatus;
    bindStocksLiquidityFilter(results);
    
    queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
    return;
  }
  const liquidity = stockLiquiditySpec();
  if (status) {
    if (STOCKS.group) {
      const total = groups.reduce((sum, group) => sum + group.members.length, 0);
      status.innerHTML = `Showing ${total} · ${htmlEsc(STOCKS.group)} `
        + '<button type="button" class="stocks-clear" data-stock-clear-group>Clear</button>';
      const clear = status.querySelector("[data-stock-clear-group]");
      if (clear) clear.onclick = () => { STOCKS.group = ""; renderStocks(); };
    } else if (liquidity && liquidity.on) {
      status.textContent = `${stockLiquidityLabel(liquidity)} · ${
        rows.length} stocks`;
    } else {
      status.textContent = "";
    }
  }
  results.innerHTML = stocksLiquidityFilterHtml() + camStatus + groups.map((group, index) => {
    const visible = group.members.slice(0, STOCK_GROUP_LIMIT);
    const more = group.members.length > visible.length
      ? ` · showing ${visible.length}` : "";
    return `<section class="stock-group" id="${stockGroupId(index)}">
      <h3>${htmlEsc(group.label)} · ${group.members.length}${more}</h3>
      ${group.countKey === "rsiRoc5Max" ? rocSqzFilterHtml() : ""}
      <div class="stock-table-wrap">
        <table class="stock-table">
          <thead><tr>
            <th>Symbol</th><th>Sector</th><th>Industry</th>
            <th class="num">Last</th><th class="num">1D</th><th class="num">1M</th>
            <th class="num">RS</th><th>Signal</th>
          </tr></thead>
          <tbody>${visible.length
            ? visible.map((row) => stockRowHtml(
              STOCKS.tab, row, group.countKey)).join("")
            : '<tr><td colspan="8" class="empty">No stocks match this filter.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
  }).join("");
  bindStocksLiquidityFilter(results);
  bindRocSqzFilter(results);
  
  showStocksJump(groups);
  results.querySelectorAll("[data-stock-symbol]").forEach((row) => {
    row.onclick = () => openStockDetail(row.dataset.stockSymbol);
  });
  queueMicrotask(maybeLoadRocSqzStates);
  queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
}

/** Chart interval a tab opens with; the signal list keeps its own timeframe. */
function stockTabChartInterval(tab) {
  return stockCammoInterval(tab) || null;
}

function stockChartIndicators(tab) {
  const tabIndicators = {
    rt: "rt", roc: "rsiRoc", ravi: "ravi", rs: "rs", weis: "weis",
    macd: "macd", lmacd: "lmacd", dss: "dss", cmf: "cmf", efvr: "efvr",
    pocket: "efvr",
    avwap: "avwap", sqz: "ttm",
  };
  if (STOCKS.indicatorTab !== tab) {
    STOCKS.indicatorTab = tab;
    const pane = tabIndicators[tab];
    if (pane) STOCKS.chartIndicators[pane] = true;
    if (isCammoTab(tab)) {
      STOCKS.chartViz = "cammotrader";
      STOCKS.chartIndicators.ttm = true;
    }
    if (tab === "robo") {
      STOCKS.chartIndicators.ttm = true;
    }
    const interval = stockTabChartInterval(tab);
    if (interval && intradayAvailable()) STOCKS.chartInterval = interval;
  }
  return { ...STOCKS.chartIndicators };
}

function stockChartSections(tab, rows) {
  if (tab === "dashboard") return [{ label: "All stocks", members: rows }];
  return stockGroups(tab, rows);
}

function disposeStockCharts() {
  STOCKS.chartToken += 1;
  if (STOCKS.chartObserver) {
    STOCKS.chartObserver.disconnect();
    STOCKS.chartObserver = null;
  }
  for (const chart of STOCKS.charts) {
    try { chart.remove(); } catch { /* already gone */ }
  }
  STOCKS.charts = [];
}

function stockChartsHtml(sections, layout = "pair") {
  const camSpec = stockCammoSpec(STOCKS.tab);
  const cammo = Boolean(camSpec);
  const robo = STOCKS.tab === "robo";
  const sectionLayout = (cammo || robo) ? "dual" : layout;
  return sections.map((section, index) => {
    const accent = stockSectionAccent(section.label);
    const dualLtf = cammo ? camSpec.interval
      : (robo ? (section.timeframe || "1h") : "");
    return `<section class="stocks-chart-section"
        id="${stockChartGroupId(index)}"
        data-section-label="${htmlEsc(section.label)}"
        style="--section-accent: ${accent}">
      <h3 class="stocks-chart-section-head">
        <span class="stocks-section-dot" aria-hidden="true"></span>
        <span>${htmlEsc(section.label)}</span>
        <small>${section.members.length}</small>
      </h3>
      ${section.countKey === "rsiRoc5Max" ? rocSqzFilterHtml() : ""}
      ${section.members.length
        ? screenChartsHtml(section.members, new Set(),
          { pickable: false,
            chartViz: robo ? "cammotrader" : STOCKS.chartViz,
            layout: sectionLayout, dualLtf,
            dualDailyViz: (cammo || robo) ? "off" : "",
            dualLtfViz: (cammo || robo)
              ? (robo ? "cammotrader" : STOCKS.chartViz) : "" })
        : '<p class="empty">No stocks.</p>'}
    </section>`;
  }).join("");
}

async function drawStockCharts() {
  const host = $("stocks-charts-results");
  if (!host) return;
  if (!host.dataset.advancedDouble) {
    host.dataset.advancedDouble = "1";
    host.addEventListener("dblclick", (event) => {
      if (event.defaultPrevented) return;
      if (event.target.closest("button, a, input, select, textarea, [role=button]")) return;
      const card = event.target.closest(".screen-chart-card");
      const chart = card?.querySelector("[data-screen-chart]");
      if (!card || !chart) return;
      event.preventDefault();
      openChartCardAdvanced(card, chart.dataset.screenChart);
    });
    host.addEventListener("click", (event) => {
      const button = event.target.closest("[data-advanced-chart]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      openChartCardAdvanced(button.closest(".screen-chart-card"),
        button.dataset.advancedChart);
    });
  }
  const containers = [...host.querySelectorAll("[data-screen-chart]")];
  if (!containers.length) return;
  if (!window.LightweightCharts) {
    containers.forEach((container) => {
      container.innerHTML = "<p class='empty'>chart library unavailable</p>";
    });
    return;
  }
  const token = STOCKS.chartToken;
  const generation = SCREEN.barsGeneration;
  const indicators = stockChartIndicators(STOCKS.tab);
  const cammoInterval = stockCammoInterval(STOCKS.tab);
  const robo = STOCKS.tab === "robo";
  const navSymbols = cleanChartNavSymbols(
    containers.map((container) => container.dataset.screenChart));
  const draw = async (container) => {
    if (token !== STOCKS.chartToken) return;
    const paneInterval = container.dataset.screenChartInterval || "";
    const paneViz = container.dataset.screenChartViz || STOCKS.chartViz;
    const interval = chartPaneInterval(container, STOCKS.chartInterval);
    const paneTf = stockCammoChartRange(STOCKS.tab, interval)
      || stockRoboChartRange(STOCKS.tab, interval)
      || STOCKS.chartTf;
    const roboSetup = robo && interval !== "daily"
      ? STOCKS.robo?.[interval]?.setups?.find(
        (setup) => container.dataset.roboId ? setup.id === container.dataset.roboId
          : setup.symbol === container.dataset.screenChart)
      : null;
    if (isIntradayTimeframe(interval) && !intradayAvailable()) {
      container.innerHTML = `<p class="empty">${htmlEsc(intradayReason())}</p>`;
      return;
    }
    try {
      const chart = await drawSymbolChart(
        container, container.dataset.screenChart,
        interval, paneTf, indicators,
        { chartViz: paneViz, avwapAnchor: STOCKS.avwapAnchor,
          indicatorAlerts: STOCKS.chartAlerts,
          cammoDots: Boolean(cammoInterval || robo),
          cammoWhaleSweeps: Boolean(cammoInterval || robo),
          cammoTrendline: roboSetup?.line,
          cammoEntry: roboSetup?.entry,
          skipDailyMetrics: paneInterval === "1h" });
      if (token !== STOCKS.chartToken
          || generation !== SCREEN.barsGeneration) {
        try { chart?.remove(); } catch { /* superseded */ }
        return;
      }
      if (cammoInterval && interval === cammoInterval
          && chart?.__lastBarTime != null) {
        refreshCammoLtfIfNewer(cammoInterval,
          container.dataset.screenChart, chart.__lastBarTime);
      }
      if (chart) STOCKS.charts.push(chart);
    } catch (e) {
      if (e?.stale) return;
      if (token === STOCKS.chartToken) {
        container.innerHTML = `<p class="empty">${htmlEsc(e.message || e)}</p>`;
      }
    }
  };
  if (!("IntersectionObserver" in window)) {
    for (const container of containers) await draw(container);
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      void draw(entry.target);
    }
  }, { rootMargin: "300px 0px" });
  STOCKS.chartObserver = observer;
  containers.forEach((container) => observer.observe(container));
}

function renderStocksCharts() {
  syncStockTabs();
  // Apply the tab's preferred chart interval before the controls are built.
  stockChartIndicators(STOCKS.tab);
  syncStockChartControls();
  syncStocksTimeframeControl();
  const host = $("stocks-charts-results");
  const status = $("stocks-charts-status");
  if (!host) return;
  hideStocksJump();
  disposeStockCharts();
  const rows = stockFiltered();
  const camStatus = isCammoTab(STOCKS.tab)
    ? camStatusHtml() : (STOCKS.tab === "robo" ? roboStatusHtml() : "");
  if (!rows.length) {
    if (status) status.textContent = "No stocks match the filter.";
    host.innerHTML = stocksLiquidityFilterHtml() + camStatus;
    bindStocksLiquidityFilter(host);
    
    queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
    return;
  }
  const sections = stockChartSections(STOCKS.tab, rows);
  if (!sections.length) {
    if (status) status.textContent = "No active signals in this family for the current filter.";
    host.innerHTML = stocksLiquidityFilterHtml() + camStatus;
    bindStocksLiquidityFilter(host);
    
    queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
    return;
  }
  if (status) {
    const shown = new Set(sections.flatMap(
      (section) => section.members.map((row) => row.symbol))).size;
    const liquidity = stockLiquiditySpec();
    status.textContent = `${shown} stocks · ${sections.length} section${
      sections.length === 1 ? "" : "s"}${
      liquidity && liquidity.on
        ? ` · ${stockLiquidityLabel(liquidity)}` : ""}`;
  }
  host.innerHTML = `${stocksLiquidityFilterHtml()}${camStatus}${
    stockChartsHtml(sections, STOCKS.chartLayout)}`;
  bindStocksLiquidityFilter(host);
  bindRocSqzFilter(host);
  
  showStocksJump(sections, stockChartGroupId);
  void drawStockCharts();
  queueMicrotask(maybeLoadRocSqzStates);
  queueMicrotask(maybeLoadCamLtfStates);
  queueMicrotask(maybeLoadRobo);
}

function syncStockChartControls() {
  const cammo = isCammoTab(STOCKS.tab);
  const fixedDual = cammo || STOCKS.tab === "robo";
  const tf = $("stocks-chart-tf");
  if (tf && tf.value !== STOCKS.chartTf) tf.value = STOCKS.chartTf;
  const layout = STOCKS.chartLayout === "dual" ? "dual" : "pair";
  const layoutWrap = $("stocks-layout-wrap");
  if (layoutWrap) layoutWrap.hidden = fixedDual;
  const layoutBtn = $("stocks-layout-btn");
  if (layoutBtn) {
    layoutBtn.textContent = `Layout: ${layout === "dual" ? "D/1H" : "2-up"} ▾`;
  }
  document.querySelectorAll("[data-stocks-layout]").forEach((button) => {
    const value = button.dataset.stocksLayout;
    button.setAttribute("aria-checked", String(value === layout));
    if (value === "dual") {
      const disabled = !intradayAvailable();
      button.disabled = disabled;
      if (disabled) button.title = intradayReason();
      else button.removeAttribute("title");
    }
  });
  const intervalGroup = $("stocks-chart-intervals");
  if (intervalGroup) {
    intervalGroup.hidden = fixedDual || layout === "dual";
    intervalGroup.innerHTML = ["daily", "weekly", ...INTRADAY_TIMEFRAMES]
      .map((value) => {
        const label = value === "daily" ? "D" : value === "weekly" ? "W"
          : value.toUpperCase();
        const active = STOCKS.chartInterval === value;
        const disabled = isIntradayTimeframe(value) && !intradayAvailable();
        return `<button type="button" class="interval-btn${
          active ? " active" : ""}" data-stocks-chart-interval="${value}"
          aria-pressed="${active}"${disabled
            ? ` disabled title="${htmlEsc(intradayReason())}"` : ""}>${
          label}</button>`;
      }).join("");
    intervalGroup.querySelectorAll("[data-stocks-chart-interval]")
      .forEach((button) => {
        button.onclick = () => {
          const next = normalizeInterval(
            button.dataset.stocksChartInterval);
          // D/W drive the signal universe too; intraday stays chart-only.
          if (next === "daily" || next === "weekly") {
            applyStocksTimeframe(next);
            return;
          }
          STOCKS.chartInterval = next;
          renderStocksCharts();
        };
      });
  }
  const optionsHost = $("stocks-chart-options");
  if (optionsHost) {
    stockChartIndicators(STOCKS.tab);
    optionsHost.innerHTML = chartIndicatorControlsHtml(
      STOCKS, "stocks", { highlight: false });
    bindChartIndicatorControls(optionsHost, STOCKS, "stocks",
      { highlight: false }, () => renderStocksCharts());
  }
}

/** Signal-evaluation timeframe for the Stocks tabs; daily/weekly are precomputed. */
function stocksTimeframe() {
  return STOCKS.timeframe === "weekly" ? "weekly" : "daily";
}

/** Cache key for one universe/timeframe pair. */
function stocksListKey(universe = STOCKS.universe,
                       timeframe = stocksTimeframe()) {
  const mode = universe === "sugarbabies" ? "sugarbabies" : "all";
  return `${mode}:${timeframe}`;
}

/** Sugar Babies is the same Stocks workspace with a filtered universe. */
function switchStocksUniverse(universe) {
  const next = universe === "sugarbabies" ? "sugarbabies" : "all";
  if (STOCKS.universe === next) return;
  STOCKS.universe = next;
  STOCKS.group = "";
  STOCKS.query = "";
  STOCKS.sector = "";
  const sector = $("stocks-sector");
  if (sector) sector.innerHTML = '<option value="">All sectors</option>';
  const search = $("stocks-search");
  if (search) search.value = "";
  const cached = STOCKS.lists[stocksListKey(next, stocksTimeframe())];
  STOCKS.list = cached || [];
  STOCKS.meta = {};
  STOCKS.loaded = Boolean(cached);
  updateStocksHeader();
}

function updateStocksHeader() {
  const sugar = STOCKS.universe === "sugarbabies";
  const title = $("stocks-title");
  const subtitle = $("stocks-subtitle");
  if (title) title.textContent = sugar ? "Sugar Babies" : "Stocks";
  if (subtitle) {
    subtitle.textContent = sugar
      ? "Top 300 EP9 Sugar Babies by score · same breadth, signals and charts."
      : "Universe breadth, signals and relative strength.";
  }
}

/**
 * Header timeframe options: the signal timeframes in List mode, plus the
 * advanced-chart intervals in Charts mode. Intraday stays chart-only because
 * no per-symbol intraday signal state feeds the tabs.
 */
function stocksTimeframeOptions() {
  const options = [
    { id: "daily", label: "Daily" },
    { id: "weekly", label: "Weekly" },
  ];
  const cam = isCammoTab(STOCKS.tab);
  if (!cam && STOCKS.view !== "charts") return options;
  const available = intradayAvailable();
  for (const id of INTRADAY_TIMEFRAMES) {
    options.push({ id, label: id.toUpperCase(), disabled: !available });
  }
  return options;
}

/** Selected value for the current view: signal timeframe or chart interval. */
function stocksTimeframeValue() {
  if (isCammoTab(STOCKS.tab)) {
    const interval = stockCammoInterval(STOCKS.tab);
    if (interval && (!isIntradayTimeframe(interval) || intradayAvailable())) {
      return interval;
    }
    return stocksTimeframe();
  }
  if (STOCKS.view !== "charts") return stocksTimeframe();
  const interval = normalizeInterval(STOCKS.chartInterval);
  if (isIntradayTimeframe(interval) && !intradayAvailable()) {
    return stocksTimeframe();
  }
  return interval;
}

function syncStocksTimeframeControl() {
  const select = $("stocks-timeframe");
  if (!select) return;
  const field = $("stocks-timeframe-field");
  if (field) field.hidden = isCammoTab(STOCKS.tab) || STOCKS.tab === "robo";
  const options = stocksTimeframeOptions();
  const signature = options
    .map((option) => `${option.id}:${option.disabled ? 0 : 1}`)
    .join(",");
  if (select.dataset.options !== signature) {
    select.innerHTML = options.map((option) => `<option value="${
      option.id}"${option.disabled ? " disabled" : ""}>${
      htmlEsc(option.label)}</option>`).join("");
    select.dataset.options = signature;
  }
  const value = stocksTimeframeValue();
  if (select.value !== value) select.value = value;
  const label = document.querySelector(".stocks-timeframe-label");
  if (label) {
    label.textContent = STOCKS.view === "charts"
      ? "Chart timeframe" : "Timeframe";
  }
}

/** Switch the signal timeframe, reloading that universe when it is uncached. */
function applyStocksTimeframe(value) {
  const timeframe = value === "weekly" ? "weekly" : "daily";
  if (STOCKS.timeframe !== timeframe) {
    STOCKS.timeframe = timeframe;
    STOCKS.group = "";
    const cached = STOCKS.lists[stocksListKey(STOCKS.universe, timeframe)];
    STOCKS.list = cached || [];
    STOCKS.loaded = Boolean(cached);
  }
  STOCKS.chartInterval = timeframe;
  syncStocksTimeframeControl();
  if (!STOCKS.loaded) {
    void initStocks();
    return;
  }
  if (STOCKS.view === "charts") renderStocksCharts();
  else renderStocks();
}

function refreshStocks() {
  if (STOCKS.view === "charts") renderStocksCharts();
  else renderStocks();
}

function renderStocksView() {
  const charts = STOCKS.view === "charts";
  updateStocksHeader();
  hideStocksJump();
  syncStocksTimeframeControl();
  const panel = $("stocks-list-panel");
  const chartPanel = $("stocks-charts-panel");
  if (panel) panel.hidden = charts;
  if (chartPanel) chartPanel.hidden = !charts;
  document.querySelectorAll(
    ".stocks-filters > label:not(.stocks-timeframe-field), #stocks-count")
    .forEach((node) => {
      node.hidden = charts;
    });
  document.querySelectorAll("[data-stocks-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.stocksView === STOCKS.view);
  });
  if (charts) {
    if (!STOCKS.loaded) {
      void initStocks();
      return;
    }
    syncStockChartControls();
    renderStocksCharts();
  } else {
    disposeStockCharts();
    if (!STOCKS.loaded) void initStocks();
    else renderStocks();
  }
}

async function initStocks() {
  if (STOCKS.loading) return;
  const universe = STOCKS.universe === "sugarbabies" ? "sugarbabies" : "all";
  const timeframe = stocksTimeframe();
  const key = stocksListKey(universe, timeframe);
  const cached = STOCKS.lists[key];
  if (cached) {
    STOCKS.list = cached;
    STOCKS.loaded = true;
    if (STOCKS.view === "charts") renderStocksCharts();
    else renderStocks();
    return;
  }
  STOCKS.loading = true;
  STOCKS.loaded = false;
  void loadSugarSymbols(true);   // retry while the first fetch may have lost a race
  const status = $(STOCKS.view === "charts" ? "stocks-charts-status" : "stocks-status");
  const label = universe === "sugarbabies" ? "Sugar Baby" : "stock";
  if (status) {
    status.textContent = timeframe === "weekly"
      ? `Loading weekly ${label} universe…`
      : `Loading ${label} universe…`;
  }
  try {
    const data = await api(
      `/api/stocks?timeframe=${timeframe}&universe=${universe}`);
    STOCKS.lists[key] = data.stocks || [];
    if (STOCKS.universe !== universe || stocksTimeframe() !== timeframe) return;
    STOCKS.list = STOCKS.lists[key];
    STOCKS.meta = data.meta || {};
    STOCKS.loaded = true;
    setTabFreshness("stocks", STOCKS.meta.asOf, STOCKS.meta.generatedAt);
    if (STOCKS.view === "charts") renderStocksCharts();
    else renderStocks();
  } catch (e) {
    if (status) status.textContent = e.message || String(e);
  } finally {
    STOCKS.loading = false;
    if (STOCKS.universe !== universe || stocksTimeframe() !== timeframe) {
      void initStocks();
    }
  }
}

function syncStockDetailControls() {
  const detail = STOCKS.detail;
  if (!detail) return;
  const interval = $("stock-detail-interval");
  if (interval) {
    interval.value = detail.interval;
    [...interval.options].forEach((option) => {
      option.disabled = isIntradayTimeframe(option.value)
        && !intradayAvailable();
    });
  }
  const range = $("stock-detail-range");
  if (range) range.value = detail.tf;
  const viz = $("stock-detail-viz");
  if (viz && STOCKS.chartViz === "off") {
    viz.hidden = true;
    viz.textContent = "";
  }
  const optionsHost = $("stock-detail-options");
  if (optionsHost) {
    stockChartIndicators(STOCKS.tab);
    optionsHost.innerHTML = chartIndicatorControlsHtml(
      STOCKS, "stock-detail", { highlight: false });
    bindChartIndicatorControls(optionsHost, STOCKS, "stock-detail",
      { highlight: false }, () => void renderStockDetail());
  }
}

async function renderStockDetail() {
  const detail = STOCKS.detail;
  const body = $("stock-detail-body");
  if (!detail || !body) return;
  const token = ++STOCKS.detailToken;
  if (STOCKS.detailChart) {
    try { STOCKS.detailChart.remove(); } catch { /* already gone */ }
    STOCKS.detailChart = null;
  }
  body.innerHTML = "";
  syncStockDetailControls();
  if (isIntradayTimeframe(detail.interval) && !intradayAvailable()) {
    body.innerHTML = `<p class="empty">${htmlEsc(intradayReason())}</p>`;
    return;
  }
  const chart = await drawSymbolChart(
    body, detail.symbol, detail.interval, detail.tf,
    stockChartIndicators(STOCKS.tab),
    { chartViz: STOCKS.chartViz, avwapAnchor: STOCKS.avwapAnchor,
      indicatorAlerts: STOCKS.chartAlerts,
      cammoDots: isCammoTab(STOCKS.tab),
      cammoWhaleSweeps: isCammoTab(STOCKS.tab),
      skipDailyMetrics: true });
  if (token !== STOCKS.detailToken) {
    try { chart?.remove(); } catch { /* superseded */ }
    return;
  }
  STOCKS.detailChart = chart;
}

function openStockDetail(symbol) {
  const row = STOCKS.list.find((item) => item.symbol === symbol);
  const modal = $("stock-detail-modal");
  if (!row || !modal) return;
  const detailInterval = STOCKS.detail?.interval || stocksTimeframe()
    || STOCKS.detailInterval || "daily";
  const cammoDefault = stockCammoChartRange(STOCKS.tab, detailInterval);
  STOCKS.detail = {
    symbol,
    interval: detailInterval,
    tf: STOCKS.detail?.tf || cammoDefault || STOCKS.detailTf || "1Y",
  };
  $("stock-detail-title").textContent = `${symbol} · ${stockSector(row) || "—"}`;
  modal.hidden = false;
  void renderStockDetail();
}

function closeStockDetail() {
  STOCKS.detailToken += 1;
  const modal = $("stock-detail-modal");
  if (modal) modal.hidden = true;
  if (STOCKS.detailChart) {
    try { STOCKS.detailChart.remove(); } catch { /* already gone */ }
    STOCKS.detailChart = null;
  }
  if (STOCKS.detail) {
    STOCKS.detailInterval = STOCKS.detail.interval;
    STOCKS.detailTf = STOCKS.detail.tf;
  }
  STOCKS.detail = null;
  if (STOCKS.view === "charts") renderStocksCharts();
}

function initStocksEvents() {
  const viewToggle = document.querySelector(".stocks-view-toggle");
  if (viewToggle) {
    viewToggle.onclick = (event) => {
      const button = event.target.closest("[data-stocks-view]");
      if (!button) return;
      STOCKS.view = button.dataset.stocksView === "charts" ? "charts" : "list";
      renderStocksView();
    };
  }
  const tabs = $("stocks-tabs");
  if (tabs) {
    tabs.onclick = (event) => {
      const button = event.target.closest("[data-stocktab]");
      if (!button) return;
      STOCKS.tab = button.dataset.stocktab;
      STOCKS.group = "";
      refreshStocks();
    };
  }
  const search = $("stocks-search");
  if (search) {
    search.oninput = () => {
      STOCKS.query = search.value;
      refreshStocks();
    };
  }
  const sector = $("stocks-sector");
  if (sector) {
    sector.onchange = () => {
      STOCKS.sector = sector.value;
      STOCKS.group = "";
      refreshStocks();
    };
  }
  const timeframe = $("stocks-timeframe");
  if (timeframe) {
    timeframe.onchange = () => {
      const value = normalizeInterval(timeframe.value);
      if (STOCKS.view === "charts" && isIntradayTimeframe(value)) {
        // Intraday is a chart-only interval: the signal universe stays D/W.
        STOCKS.chartInterval = value;
        syncStocksTimeframeControl();
        renderStocksCharts();
        return;
      }
      applyStocksTimeframe(value);
    };
  }
  const chartTf = $("stocks-chart-tf");
  if (chartTf) {
    chartTf.onchange = () => {
      STOCKS.chartTf = chartTf.value;
      renderStocksCharts();
    };
  }
  const stocksLayoutBtn = $("stocks-layout-btn");
  const stocksLayoutMenu = $("stocks-layout-menu");
  if (stocksLayoutBtn && stocksLayoutMenu) {
    stocksLayoutBtn.onclick = (event) => {
      event.stopPropagation();
      stocksLayoutMenu.hidden = !stocksLayoutMenu.hidden;
      stocksLayoutBtn.setAttribute("aria-expanded",
        String(!stocksLayoutMenu.hidden));
    };
    document.querySelectorAll("[data-stocks-layout]").forEach((button) => {
      button.onclick = () => {
        if (button.disabled) return;
        const next = button.dataset.stocksLayout === "dual" ? "dual" : "pair";
        stocksLayoutMenu.hidden = true;
        stocksLayoutBtn.setAttribute("aria-expanded", "false");
        if (STOCKS.chartLayout === next) return;
        STOCKS.chartLayout = next;
        syncStockChartControls();
        renderStocksCharts();
      };
    });
  }
  const results = $("stocks-results");
  if (results) {
    results.onclick = (event) => {
      const symbol = event.target.closest("[data-dash-symbol]");
      if (symbol) {
        openStockDetail(symbol.dataset.dashSymbol);
        return;
      }
      const viewAll = event.target.closest("[data-weekly-view-all]");
      if (viewAll) {
        const industry = viewAll.dataset.weeklyViewAll;
        if (industry) STOCKS.query = industry;
        STOCKS.tab = "rs";
        STOCKS.group = STOCK_WEEKLY_GROUP;
        renderStocks();
        return;
      }
      const sort = event.target.closest("[data-weekly-sort]");
      if (sort) {
        const next = sort.dataset.weeklySort;
        const text = next === "symbol" || next === "sector"
          || next === "industry";
        if (STOCKS.weekly.sortKey === next) {
          STOCKS.weekly.sortDir = STOCKS.weekly.sortDir === "desc" ? "asc" : "desc";
        } else {
          STOCKS.weekly.sortKey = next;
          STOCKS.weekly.sortDir = text ? "asc" : "desc";
        }
        renderStocks();
        return;
      }
      const group = event.target.closest("[data-dash-group]");
      if (group) {
        STOCKS.tab = group.dataset.dashTab;
        STOCKS.group = group.dataset.dashGroup;
        renderStocks();
        return;
      }
      const tab = event.target.closest("[data-dash-tab]");
      if (tab) {
        STOCKS.tab = tab.dataset.dashTab;
        STOCKS.group = "";
        renderStocks();
        return;
      }
      const sectorRow = event.target.closest("[data-dash-sector]");
      if (sectorRow) {
        STOCKS.sector = sectorRow.dataset.dashSector;
        STOCKS.tab = "rt";
        STOCKS.group = "";
        renderStocks();
        return;
      }
      const industryRow = event.target.closest("[data-dash-industry]");
      if (industryRow) {
        STOCKS.query = industryRow.dataset.dashIndustry;
        STOCKS.tab = "rt";
        STOCKS.group = "";
        renderStocks();
      }
    };
    results.onchange = (event) => {
      const select = event.target.closest("[data-weekly-industry]");
      if (!select) return;
      STOCKS.weekly.industry = select.value;
      renderStocks();
    };
  }
  const modal = $("stock-detail-modal");
  if (modal) {
    modal.onclick = (event) => { if (event.target === modal) closeStockDetail(); };
    $("stock-detail-close").onclick = closeStockDetail;
    const interval = $("stock-detail-interval");
    if (interval) {
      interval.onchange = () => {
        if (!STOCKS.detail) return;
        STOCKS.detail.interval = normalizeInterval(interval.value);
        const cammoDefault = stockCammoChartRange(
          STOCKS.tab, STOCKS.detail.interval);
        if (cammoDefault) STOCKS.detail.tf = cammoDefault;
        void renderStockDetail();
      };
    }
    const range = $("stock-detail-range");
    if (range) {
      range.onchange = () => {
        if (!STOCKS.detail) return;
        STOCKS.detail.tf = range.value;
        void renderStockDetail();
      };
    }
  }
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Home") return;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (target instanceof Element
      && target.closest("input, textarea, select, [contenteditable='true']")) return;
  event.preventDefault();
  scrollActivePageTop();
});

/* ---------------- journal ---------------- */
function journalLocalDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function journalValidDate(value) {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00`);
  return !Number.isNaN(parsed.getTime()) && journalLocalDate(parsed) === text;
}

function journalShiftDate(date, days) {
  const [year, month, day] = String(date).split("-").map(Number);
  return journalLocalDate(new Date(year, month - 1, day + days));
}

function journalRouteDate() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return parts[0] === "journal" && journalValidDate(parts[1]) ? parts[1] : "";
}

function renderJournalStatus() {
  const status = $("journal-status");
  if (!status) return;
  let text = "No notes for this day";
  if (JOURNAL.error) text = JOURNAL.error;
  else if (JOURNAL.loading) text = "Loading…";
  else if (JOURNAL.saving) text = "Saving…";
  else if (JOURNAL.dirty) text = "Unsaved changes";
  else if (JOURNAL.savedAt) {
    text = "Saved " + new Date(JOURNAL.savedAt * 1000).toLocaleTimeString([], {
      hour: "2-digit", minute: "2-digit",
    });
  }
  status.textContent = text;
  status.classList.toggle("error", Boolean(JOURNAL.error));
}

function renderJournalPreview() {
  const preview = $("journal-preview");
  if (!preview) return;
  preview.innerHTML = JOURNAL.body.trim()
    ? miniMarkdown(JOURNAL.body)
    : "<p class='empty'>No notes for this day.</p>";
}

function applyJournalMode() {
  const previewMode = JOURNAL.mode === "preview";
  const body = $("journal-body"), preview = $("journal-preview");
  if (body) body.hidden = previewMode;
  if (preview) preview.hidden = !previewMode;
  const writeTab = $("journal-write-tab"), previewTab = $("journal-preview-tab");
  if (writeTab) {
    writeTab.classList.toggle("active", !previewMode);
    writeTab.setAttribute("aria-selected", String(!previewMode));
  }
  if (previewTab) {
    previewTab.classList.toggle("active", previewMode);
    previewTab.setAttribute("aria-selected", String(previewMode));
  }
  if (previewMode) renderJournalPreview();
}

function renderJournal(fill = false) {
  const dateInput = $("journal-date");
  if (dateInput && dateInput.value !== JOURNAL.date) dateInput.value = JOURNAL.date;
  const body = $("journal-body");
  if (body) {
    if (fill) body.value = JOURNAL.body;
    body.disabled = !JOURNAL.loaded;
    body.setAttribute("aria-label", `Journal entry for ${JOURNAL.date}`);
  }
  renderJournalStatus();
  applyJournalMode();
}

async function loadJournal(date) {
  const token = ++JOURNAL.token;
  JOURNAL.date = date;
  JOURNAL.body = "";
  JOURNAL.savedBody = "";
  JOURNAL.savedAt = 0;
  JOURNAL.loaded = false;
  JOURNAL.loading = true;
  JOURNAL.dirty = false;
  JOURNAL.error = "";
  renderJournal(true);
  try {
    const data = await api(
      `/api/journal?date=${encodeURIComponent(date)}`);
    if (token !== JOURNAL.token || date !== JOURNAL.date) return;
    JOURNAL.body = data.body || "";
    JOURNAL.savedBody = JOURNAL.body;
    JOURNAL.savedAt = Number(data.updated_at) || 0;
    JOURNAL.loaded = true;
    renderJournal(true);
  } catch (err) {
    if (token !== JOURNAL.token) return;
    JOURNAL.error = `Could not load notes: ${err.message || err}`;
    JOURNAL.loaded = false;
    renderJournal(true);
  } finally {
    if (token === JOURNAL.token) {
      JOURNAL.loading = false;
      renderJournal();
    }
  }
}

async function initJournal() {
  bindJournalControls();
  if (VIEW_TAB !== "journal") return;
  const routeDate = journalRouteDate();
  const date = routeDate
    || (journalValidDate(JOURNAL.date) ? JOURNAL.date : journalLocalDate());
  if (JOURNAL.date && date !== JOURNAL.date && JOURNAL.dirty) {
    if (!(await flushJournalSave())) {
      setHash(`/journal/${JOURNAL.date}`, true);
      renderJournal();
      return;
    }
  }
  if (VIEW_TAB !== "journal") return;
  setHash(`/journal/${date}`, true);
  if (JOURNAL.date === date && (JOURNAL.loaded || JOURNAL.loading)) {
    renderJournal();
    return;
  }
  await loadJournal(date);
}

function setJournalMode(mode) {
  JOURNAL.mode = mode === "preview" ? "preview" : "write";
  applyJournalMode();
  if (JOURNAL.mode === "write") $("journal-body")?.focus();
}

function scheduleJournalSave() {
  clearTimeout(JOURNAL.saveTimer);
  if (!JOURNAL.dirty) return;
  JOURNAL.saveTimer = setTimeout(() => { void saveJournal(); }, JOURNAL_SAVE_MS);
}

async function saveJournal() {
  if (JOURNAL.saving && JOURNAL.savePromise) {
    await JOURNAL.savePromise;
    if (JOURNAL.dirty) scheduleJournalSave();
    return !JOURNAL.dirty;
  }
  if (!JOURNAL.loaded || !JOURNAL.dirty) return !JOURNAL.dirty;
  const date = JOURNAL.date;
  const body = JOURNAL.body;
  JOURNAL.saving = true;
  JOURNAL.error = "";
  renderJournalStatus();
  JOURNAL.savePromise = (async () => {
    try {
      const data = await api("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, body }),
      });
      if (date === JOURNAL.date) {
        JOURNAL.savedAt = Number(data.updated_at) || 0;
        if (body === JOURNAL.body) {
          JOURNAL.savedBody = body;
          JOURNAL.dirty = false;
        }
      }
      return true;
    } catch (err) {
      if (date === JOURNAL.date) {
        JOURNAL.error = `Not saved: ${err.message || err}`;
      }
      return false;
    } finally {
      JOURNAL.saving = false;
      JOURNAL.savePromise = null;
      if (date === JOURNAL.date) renderJournalStatus();
    }
  })();
  return JOURNAL.savePromise;
}

async function flushJournalSave() {
  clearTimeout(JOURNAL.saveTimer);
  for (let attempt = 0; attempt < 4 && JOURNAL.dirty; attempt += 1) {
    if (!(await saveJournal())) return false;
  }
  return !JOURNAL.dirty;
}

async function journalGo(date) {
  if (!journalValidDate(date)) {
    renderJournal();
    return;
  }
  if (date === JOURNAL.date) {
    if (JOURNAL.loaded || JOURNAL.loading) {
      renderJournal();
      return;
    }
    await loadJournal(date);
    return;
  }
  if (!(await flushJournalSave())) {
    renderJournal();
    return;
  }
  if (VIEW_TAB !== "journal") return;
  setHash(`/journal/${date}`, true);
  await loadJournal(date);
}

function journalBeaconSave() {
  if (!JOURNAL.dirty || !JOURNAL.loaded) return;
  const payload = JSON.stringify({ date: JOURNAL.date, body: JOURNAL.body });
  if (payload.length > 40000) return;
  try {
    navigator.sendBeacon("/api/journal",
      new Blob([payload], { type: "application/json" }));
  } catch { /* best effort while the page is going away */ }
}

function bindJournalControls() {
  if (JOURNAL_BOUND) return;
  JOURNAL_BOUND = true;
  $("journal-date")?.addEventListener("change", () => {
    void journalGo($("journal-date").value);
  });
  $("journal-prev")?.addEventListener(
    "click", () => { void journalGo(journalShiftDate(JOURNAL.date, -1)); });
  $("journal-today")?.addEventListener(
    "click", () => { void journalGo(journalLocalDate()); });
  $("journal-next")?.addEventListener(
    "click", () => { void journalGo(journalShiftDate(JOURNAL.date, 1)); });
  for (const button of document.querySelectorAll("[data-journal-mode]")) {
    button.addEventListener("click", () => setJournalMode(button.dataset.journalMode));
  }
  $("journal-body")?.addEventListener("input", (event) => {
    JOURNAL.body = event.target.value;
    JOURNAL.dirty = JOURNAL.body !== JOURNAL.savedBody;
    JOURNAL.error = "";
    renderJournalStatus();
    scheduleJournalSave();
  });
  $("journal-body")?.addEventListener("blur", () => { void flushJournalSave(); });
  window.addEventListener("pagehide", journalBeaconSave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") journalBeaconSave();
  });
}

/* ---------------- Sugar Babies mark ---------------- */
const SUGAR = { symbols: new Set(), promise: null };

function loadSugarSymbols(force = false) {
  if (!force && SUGAR.promise) return SUGAR.promise;
  if (force && SUGAR.symbols.size) return SUGAR.promise;
  SUGAR.promise = (async () => {
    try {
      const data = await apiQ("/api/sugarbabies");
      SUGAR.symbols = new Set((data.symbols || [])
        .map((symbol) => String(symbol).trim().toUpperCase()));
    } catch { /* marks stay hidden; the list may just not be warm */ }
    return SUGAR.symbols;
  })();
  return SUGAR.promise;
}

function isSugarBaby(symbol) {
  if (STOCKS?.universe === "sugarbabies") return false;
  return SUGAR.symbols.has(String(symbol || "").trim().toUpperCase());
}

/** Small pink dot marking a top-300 EP9 Sugar Baby ticker. */
function sugarMark(symbol) {
  return isSugarBaby(symbol)
    ? `<span class="sugar-mark" title="Sugar Baby (top 300 EP9)" `
      + `aria-label="Sugar Baby"></span>`
    : "";
}

/* ---------------- views ---------------- */
function switchView(name) {
  const requested = name;
  if (name === "sugarbabies") name = "stocks";
  if (!["pipeline", "admin", "screener", "journal"].includes(name)
      && !sectionAllowed(name)) {
    name = firstAllowedView() || name;
  }
  VIEW_TAB = name;
  renderFreshnessBadges();
  const activeNav = name === "stocks" && requested === "sugarbabies"
    ? "sugarbabies" : name;
  for (const b of document.querySelectorAll(".navbtn"))
    if (b.dataset.view) b.classList.toggle("active", b.dataset.view === activeNav);
  $("view-sa").hidden = name !== "sa";
  $("view-runs").hidden = name !== "runs";
  $("view-industries").hidden = name !== "industries";
  $("view-themes").hidden = name !== "themes";
  $("view-stocks").hidden = name !== "stocks";
  $("view-watchlists").hidden = name !== "watchlists";
  $("view-news").hidden = name !== "news";
  $("view-screener").hidden = name !== "screener";
  $("view-journal").hidden = name !== "journal";
  $("view-pipeline").hidden = name !== "pipeline";
  $("view-admin").hidden = name !== "admin";
  if (name === "admin" && !ADMIN) void loadAdmin();
  if (name === "journal") void initJournal();
  if (name === "screener") {
    if (SCREENER_STATE.catalog.status !== "ready") void initScreener();
    else void loadScreenLists().then(() => {
      if (SCREEN.view === "charts") refreshScreenChartLabels();
    });
  }
  if (name === "stocks") {
    switchStocksUniverse(
      requested === "sugarbabies" ? "sugarbabies" : "all");
    renderStocksView();
  }
  if (name === "industries") {
    const frame = $("industries-frame");
    if (frame.dataset.loaded !== "1") {
      const admin = ME && ME.role === "admin" ? "1" : "0";
      frame.src = `/industries/?embed=1&admin=${admin}`;
      frame.dataset.loaded = "1";
    } else if (frame.contentWindow) {
      frame.contentWindow.postMessage(
        { type: "refresh-watchlists" },
        window.location.origin,
      );
    }
  }
  if (name === "themes") {
    const frame = $("themes-frame");
    if (frame.dataset.loaded !== "1") {
      const admin = ME && ME.role === "admin" ? "1" : "0";
      frame.src = `/industries/?embed=1&dataset=themes&admin=${admin}`;
      frame.dataset.loaded = "1";
    } else if (frame.contentWindow) {
      frame.contentWindow.postMessage(
        { type: "refresh-watchlists" },
        window.location.origin,
      );
    }
  }
  if (name === "watchlists") {
    const frame = $("watchlists-frame");
    if (frame.dataset.loaded !== "1") {
      const admin = ME && ME.role === "admin" ? "1" : "0";
      frame.src = `/industries/?embed=1&view=watchlists&admin=${admin}`;
      frame.dataset.loaded = "1";
    } else if (frame.contentWindow) {
      frame.contentWindow.postMessage(
        { type: "refresh-watchlists" },
        window.location.origin,
      );
    }
  }
  if (name === "news") void initNewsView();
  if (name === "sa") ensureSaData();
}

let DATA_REFRESHING = false;

function setDataRefreshButton(text, disabled) {
  const button = $("data-refresh");
  if (!button) return;
  button.textContent = text;
  button.disabled = disabled;
  renderDataRefreshWhen();
}

function clearMarketCaches() {
  cancelScreenerRun();
  SCREEN.barsGeneration = (SCREEN.barsGeneration || 0) + 1;
  SCREEN.bars.clear();
  if (SCREEN.barRequests) SCREEN.barRequests.clear();
  else SCREEN.barRequests = new Map();
  if (typeof resetAdvancedPrefetch === "function") resetAdvancedPrefetch();
  SCREEN_HIGHLIGHT_CACHE.clear();
  SCREEN_ALERT_MASK_CACHE.clear();
  PANE_ALERT_CACHE.clear();
  SCREEN.meta = null;
  SCREEN.result = null;
  SCREEN.selection = [];
  SCREEN.status = "";
  SCREEN.intradayWindow = { interval: null, sessions: 0 };
  disposeScreenCharts();
  hideScreenHover();
  closeScreenChartModal();
  closeStockDetail();
  disposeStockCharts();
  STOCKS.loaded = false;
  STOCKS.list = [];
  STOCKS.meta = {};
  STOCKS.lists = {};
  STOCKS.robo = { "1h": roboSlot(), "30m": roboSlot() };
  setTabFreshness("stocks", null, null);
  setTabFreshness("screener", null, null);
  if ($("screen-results")) renderScreenResults();
  if (typeof renderScreenStatus === "function") renderScreenStatus();
}

const REFRESH_ACKS = new Map();
const REFRESH_ACK_TIMEOUT = 20000;
const IFRAME_REFRESH_LABELS = {
  "industries-frame": "Industries",
  "themes-frame": "Themes",
  "watchlists-frame": "Watchlists",
};

function installRefreshAckListener() {
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data || {};
    if (data.type !== "refresh-ack" || !data.requestId) return;
    const pending = REFRESH_ACKS.get(data.requestId);
    if (!pending) return;
    REFRESH_ACKS.delete(data.requestId);
    pending(data);
  });
}

function refreshIframe(id) {
  const frame = $(id);
  if (!frame?.contentWindow || frame.dataset.loaded !== "1") {
    return Promise.resolve({ id, skipped: true, ok: true });
  }
  const requestId = `${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      REFRESH_ACKS.delete(requestId);
      resolve({ id, ok: false, error: "reload timed out" });
    }, REFRESH_ACK_TIMEOUT);
    REFRESH_ACKS.set(requestId, (data) => {
      window.clearTimeout(timer);
      resolve({ id, ok: data.ok !== false, error: data.error || "" });
    });
    frame.contentWindow.postMessage(
      { type: "refresh-data", requestId }, window.location.origin);
  });
}

function refreshDataIframes() {
  return Promise.all(
    ["industries-frame", "themes-frame", "watchlists-frame"].map(refreshIframe));
}

async function refreshDataViews() {
  const hadScreenerResult = Boolean(SCREEN.result);
  clearMarketCaches();
  invalidateSaCaches();
  const frameResults = await refreshDataIframes();
  if (VIEW_TAB === "stocks") {
    await initStocks();
  } else if (VIEW_TAB === "screener") {
    await runScreen();
  } else if (VIEW_TAB === "sa") {
    await refreshSaAll();
  } else if (VIEW_TAB === "news") {
    await fetchNews(true);
  } else if (VIEW_TAB === "runs") {
    await loadRuns();
  }
  if (hadScreenerResult && VIEW_TAB !== "screener") {
    // Rebuild the hidden Screener so its charts are current when opened.
    await runScreen();
  }
  return frameResults
    .filter((result) => !result.skipped && !result.ok)
    .map((result) => `${IFRAME_REFRESH_LABELS[result.id] || result.id}: ${
      result.error || "did not reload"}`);
}

async function refreshData() {
  if (DATA_REFRESHING) return;
  if (!window.confirm(
    "Full refresh: download fresh market data for all symbols? "
    + "This re-downloads the full price history and can take several minutes.",
  )) return;
  DATA_REFRESHING = true;
  setDataRefreshButton("Starting…", true);
  let finalStatus = null;
  try {
    await api("/api/industries/refresh", { method: "POST" });
    for (;;) {
      const status = await api("/api/industries/refresh/status");
      finalStatus = status;
      if (status.running) {
        setDataRefreshButton(
          status.total > 0
            ? `Refreshing ${status.done}/${status.total}`
            : "Refreshing…",
          true,
        );
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      if (status.error) throw new Error(status.error);
      break;
    }
  } catch (err) {
    window.alert(`Refresh failed: ${err.message || err}`);
    DATA_REFRESHING = false;
    setDataRefreshButton("Refresh data", false);
    void loadDataFreshness();
    return;
  }
  setDataRefreshButton("Reloading views…", true);
  try {
    const warnings = await refreshDataViews();
    const fetch = finalStatus?.fetch || {};
    const failed = Array.isArray(fetch.failed) ? fetch.failed : [];
    const stale = Array.isArray(fetch.stale) ? fetch.stale : [];
    if (failed.length) {
      warnings.unshift(
        `${failed.length} symbol${failed.length === 1 ? "" : "s"} not downloaded: `
        + `${failed.slice(0, 8).join(", ")}${failed.length > 8 ? "…" : ""}`);
    }
    if (stale.length) {
      warnings.unshift(
        `${stale.length} symbol${stale.length === 1 ? "" : "s"} still stale`
        + `${fetch.expectedDate ? ` at ${fetch.expectedDate}` : ""}: `
        + `${stale.slice(0, 8).join(", ")}${stale.length > 8 ? "…" : ""}`);
    }
    if (warnings.length) {
      window.alert("Data refreshed, but some views are incomplete:\n\n"
        + warnings.join("\n"));
    }
  } catch (err) {
    window.alert(`Data refreshed, but the current view could not reload: ${
      err.message || err}`);
  } finally {
    DATA_REFRESHING = false;
    setDataRefreshButton("Refresh data", false);
    void loadDataFreshness();
  }
}

function renderLiveChip(status) {
  const chip = $("live-chip");
  if (!chip) return;
  const state = status?.state || "idle";
  chip.classList.remove("live-on", "live-warn", "live-off");
  if (state === "open") {
    chip.hidden = false;
    chip.textContent = status.marketOpen === false ? "live · closed" : "● live";
    chip.title = status.marketOpen === false
      ? "Live bar stream connected; the US regular session is closed."
      : "Live intraday bars streaming from Massive (delayed aggregates).";
    chip.classList.add(status.marketOpen === false ? "live-warn" : "live-on");
  } else if (state === "disabled") {
    chip.hidden = false;
    chip.textContent = "live off";
    chip.title = status?.error || "Live bars are unavailable.";
    chip.classList.add("live-off");
  } else if (state === "connecting" || state === "closed") {
    chip.hidden = false;
    chip.textContent = state === "connecting" ? "live…" : "live retry";
    chip.title = "Connecting to the live bar stream.";
    chip.classList.add("live-warn");
  } else {
    chip.hidden = true;
  }
}

function installMessageBridge() {
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const frame = ["industries-frame", "themes-frame", "watchlists-frame"]
      .map((id) => $(id))
      .find((item) => item && event.source === item.contentWindow);
    if (!frame) return;
    const data = event.data || {};
    const symbol = String(data.symbol || "").trim().toUpperCase();
    const validSymbol = /^[A-Z][A-Z0-9.\-=]{0,11}$/.test(symbol);
    if (data.type === "open-advanced-chart") {
      if (!validSymbol) return;
      void openScreenChartModal(symbol, {
        interval: data.interval === "weekly" ? "weekly" : "daily",
        tf: watchlistAdvancedRange(data.tf),
        indicators: watchlistAdvancedIndicators(data.indicators),
        chartViz: "off",
        highlight: null,
        asOf: null,
        forceLayout: true,
        navSymbols: cleanChartNavSymbols(data.symbols),
      });
      return;
    }
    if (data.type !== "analyze-symbol" || !validSymbol) return;
    switchView("runs");
    setHash("/run");
    openModal();
    const input = $("nr-ticker");
    if (input) input.value = symbol;
  });
}

function showStartupError(error) {
  console.error("[viewer] startup error", error);
  if (!document.body) return;
  let banner = document.getElementById("startup-error");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "startup-error";
    banner.className = "startup-error";
    banner.setAttribute("role", "alert");
    document.body.prepend(banner);
  }
  banner.textContent = `Startup error: ${error?.message || error}`;
  banner.hidden = false;
}

function installChartDoubleClick() {
  document.addEventListener("dblclick", (event) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#chart-modal")) return;
    if (target.closest("button, a, input, select, textarea, [role=button], [contenteditable='true']")) return;
    const card = target.closest("#screen-results .screen-chart-card, #stocks-charts-results .screen-chart-card");
    if (card) {
      const chart = card.querySelector("[data-screen-chart]");
      if (!chart) return;
      event.preventDefault();
      event.stopPropagation();
      openChartCardAdvanced(card, chart.dataset.screenChart);
      return;
    }
    if (target.closest("#stock-detail-body") && STOCKS.detail) {
      const detail = STOCKS.detail;
      event.preventDefault();
      event.stopPropagation();
      void openScreenChartModal(detail.symbol, {
        interval: detail.interval,
        tf: detail.tf,
        indicators: stockChartIndicators(STOCKS.tab),
        chartViz: STOCKS.chartViz,
        highlight: null,
        asOf: null,
        row: STOCKS.list.find((item) => item.symbol === detail.symbol) || null,
        navSymbols: cleanChartNavSymbols(STOCKS.list.map((item) => item.symbol)),
      });
      return;
    }
    if (target.closest("#screen-hover-chart") && SCREEN.hoverSymbol) {
      event.preventDefault();
      event.stopPropagation();
      void openScreenChartModal(SCREEN.hoverSymbol, {
        interval: "daily",
        tf: SCREEN.tf,
        indicators: SCREEN.chartIndicators,
        chartViz: "off",
        highlight: null,
        asOf: null,
        navSymbols: screenSortedRows().map((row) => row.symbol),
      });
    }
  }, true);
}

window.addEventListener("error", (event) => {
  if (event.error) showStartupError(event.error);
});
window.addEventListener("unhandledrejection", (event) => {
  showStartupError(event.reason);
});

async function init() {
  installRefreshAckListener();
  ME = await api("/api/me");
  applyStocksTabVisibility();
  loadSugarSymbols();               // pink dots; resolves in the background
  try {
    await loadChartMarkers();
  } catch { /* charts still render; Study reports the load error */ }
  const isSingle = ME.mode === "single";
  $("user-info").textContent = isSingle
    ? "single-user (admin)"
    : `${ME.username}${ME.role === "admin" ? " (admin)" : ""}`;
  $("logout-btn").hidden = isSingle;
  if (!isSingle) {
    $("logout-btn").onclick = async () => {
      await fetch("/api/logout", { method: "POST" }); location.href = "/login";
    };
  }
  const isAdmin = ME.role === "admin";
  $("nav-admin").hidden = !isAdmin;
  const dataRefresh = $("data-refresh");
  if (dataRefresh) {
    dataRefresh.hidden = !isAdmin;
    dataRefresh.onclick = () => { void refreshData(); };
  }
  renderDataRefreshWhen();
  SCREEN.filtersOpen = filtersShouldStartOpen();
  const filtersToggle = $("screen-filters-toggle");
  if (filtersToggle) {
    filtersToggle.onclick = () => setFiltersOpen(!SCREEN.filtersOpen);
  }
  $("screen-filters-collapse")?.addEventListener(
    "click", () => setFiltersOpen(false));
  $("screen-filters-rail")?.addEventListener(
    "click", () => setFiltersOpen(true));
  $("screen-filters-backdrop")?.addEventListener(
    "click", () => setFiltersOpen(false));
  window.addEventListener("resize", syncFiltersUi);
  syncFiltersUi();
  for (const [view, id] of [["sa", "nav-sa"], ["runs", "nav-runs"],
    ["industries", "nav-industries"], ["themes", "nav-themes"],
    ["watchlists", "nav-watchlists"], ["news", "nav-news"]]) {
    const el = $(id);
    if (el) el.hidden = !sectionAllowed(view);
  }

  for (const b of document.querySelectorAll(".navbtn")) {
    if (!b.dataset.view) continue;
    if (b.dataset.view === "pipeline" && !isAdmin) continue;
    if (b.dataset.view === "admin" && !isAdmin) continue;
    b.onclick = () => {
      const frag = b.dataset.view === "sa" ? "/sa"
        : b.dataset.view === "runs" ? "/run"
          : b.dataset.view === "industries" ? "/industries"
            : b.dataset.view === "themes" ? "/themes"
              : b.dataset.view === "stocks" ? "/stocks"
                : b.dataset.view === "sugarbabies" ? "/sugarbabies"
                  : b.dataset.view === "watchlists" ? "/watchlists"
                  : b.dataset.view === "news" ? "/news"
                    : b.dataset.view === "screener" ? "/screener"
                      : b.dataset.view === "journal" ? "/journal"
                      : b.dataset.view === "admin" ? "/admin"
                        : `/pipeline/${PIPE_TAB}`;
      setHash(frag);
      switchView(b.dataset.view);
      if (b.dataset.view === "pipeline") loadPipelineTab(PIPE_TAB);
      else if (b.dataset.view === "runs" && !CURRENT && RUNS.length) autoSelect();
    };
  }
  for (const b of document.querySelectorAll(".atab"))
    b.onclick = () => {
      ADMIN_TAB = b.dataset.atab;
      for (const x of document.querySelectorAll(".atab"))
        x.classList.toggle("active", x === b);
      setHash(`/admin/${ADMIN_TAB}`, true);
      renderAdmin();
    };
  $("admin-refresh").onclick = () => {
    if (ADMIN_TAB === "events") { ADMIN_EVENTS = null; void loadAdminEvents(); }
    else void loadAdmin();
  };
  $("admin-modal-close").onclick = closeAdminModal;
  $("admin-modal").onclick = (e) => { if (e.target === $("admin-modal")) closeAdminModal(); };
  $("admin-edit-form").addEventListener("submit", submitAdminEdit);
  $("admin-content").addEventListener("click", onAdminClick);
  $("admin-content").addEventListener("submit", onAdminSubmit);
  $("admin-content").addEventListener("change", onAdminChange);
  document.addEventListener("click", (event) => {
    if (event.target.closest("#screen-layout-wrap")) return;
    const menu = $("screen-layout-menu");
    const button = $("screen-layout-btn");
    if (menu) menu.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("#stocks-layout-wrap")) return;
    const menu = $("stocks-layout-menu");
    const button = $("stocks-layout-btn");
    if (menu) menu.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const [menuId, buttonId] of [
      ["screen-layout-menu", "screen-layout-btn"],
      ["stocks-layout-menu", "stocks-layout-btn"],
    ]) {
      const menu = $(menuId);
      const button = $(buttonId);
      if (!menu || menu.hidden) continue;
      menu.hidden = true;
      if (button) {
        button.setAttribute("aria-expanded", "false");
        button.focus();
      }
    }
  });
  initFormulaDialog();
  initStocksEvents();
  if (window.LiveBars?.onStatus) window.LiveBars.onStatus(renderLiveChip);
  $("screen-run").onclick = () => { void runScreen(); };
  $("screen-stop")?.addEventListener("click", () => {
    if (!SCREEN.running) return;
    cancelScreenerRun();
    SCREEN.status = "Stopped";
    renderScreenStatus();
  });
  $("screen-asof-date")?.addEventListener("change", () => {
    applyScreenHistoricalMode();
    renderScreenStatus();
  });
  const screenSearch = $("screen-search");
  if (screenSearch) {
    screenSearch.oninput = () => {
      SCREEN.query = screenSearch.value;
      SCREEN.page = 1;
      renderScreenResults();
    };
  }
  $("screen-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void runScreen();
  });
  $("screen-form").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      $("screen-form").querySelectorAll("details.sf-pop[open]")
        .forEach((detail) => { detail.open = false; });
      return;
    }
    if (event.key !== "Enter" || event.target.tagName !== "INPUT") return;
    event.preventDefault();
    void runScreen();
  });
  $("screen-form").addEventListener("input", markScreenDirty);
  $("screen-form").addEventListener("change", (event) => {
    if (event.target?.name === "timeframe") {
      syncScreenTimeframe(event.target);
      // Commit every pending form value before re-rendering the lookback labels.
      SCREEN.filters = screenFiltersFromForm();
      renderScreenForm();
      renderScreenSignals();
    }
    markScreenDirty();
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("details.sf-pop")) return;
    document.querySelectorAll("details.sf-pop[open]")
      .forEach((detail) => { detail.open = false; });
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("details.adv-ind-pop")) return;
    if (event.target.closest(".chart-draw-canvas")) return;
    document.querySelectorAll("details.adv-ind-pop[open]")
      .forEach((detail) => { detail.open = false; });
  });
  document.addEventListener("mouseover", (event) => {
    const link = event.target.closest("[data-screen-hover]");
    if (!link) return;
    if (SCREEN.hoverSymbol === link.dataset.screenHover && SCREEN.hoverTimer) return;
    scheduleScreenHover(link.dataset.screenHover, link);
  });
  document.addEventListener("mouseout", (event) => {
    if (event.target.closest("[data-screen-hover]")) hideScreenHover();
  });
  document.addEventListener("scroll", hideScreenHover, true);
  document.addEventListener("click", (event) => {
    hideScreenHover();
    const watchlist = event.target.closest("[data-screen-watchlist]");
    if (watchlist) {
      event.preventDefault();
      event.stopPropagation();
      void toggleScreenWatchlist(
        watchlist.dataset.screenWatchlistSymbol,
        Number(watchlist.dataset.screenWatchlist));
      return;
    }
    if (event.target.closest("#screen-signals")) return;
    if (!SCREEN.signalOpen) return;
    SCREEN.signalOpen = null;
    renderScreenSignals();
  });
  $("chart-modal-close").onclick = closeScreenChartModal;
  $("chart-modal").onclick = (event) => {
    if (event.target === $("chart-modal")) closeScreenChartModal();
  };
  document.addEventListener("keydown", (event) => {
    const layoutModal = $("chart-layout-modal");
    if (layoutModal && !layoutModal.hidden) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeChartLayoutDialog();
      }
      return;
    }
    if (event.key === "Escape") {
      hideScreenHover();
      closeScreenChartModal();
      return;
    }
    const modal = $("chart-modal");
    if (!modal || modal.hidden) return;
    if (event.key === "f" || event.key === "F") {
      const tag = String(event.target?.tagName || "").toLowerCase();
      if (tag !== "input" && tag !== "select" && tag !== "textarea") {
        event.preventDefault();
        toggleAdvancedFullscreen();
        return;
      }
    }
    const target = event.target;
    if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
    if ((event.code === "Space" || event.key === " ") && target?.closest?.("button")) return;
    const step = (event.key === "ArrowRight"
      || event.code === "Space" || event.key === " ") ? 1
      : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    navigateScreenChart(step);
  });
  for (const b of document.querySelectorAll(".ptab"))
    b.onclick = () => {
      PIPE_TAB = b.dataset.ptab;
      for (const x of document.querySelectorAll(".ptab")) x.classList.toggle("active", x === b);
      setHash(`/pipeline/${PIPE_TAB}`, true);
      loadPipelineTab(PIPE_TAB);
    };
  updateThemeButton();
  applyTheme(currentTheme(), false);
  $("theme-toggle").onclick = () => {
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
  };
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY) applyTheme(event.newValue, false);
  });
  $("sa-refresh").onclick = () => { void refreshSaAll(); };
  $("sa-date").addEventListener("change", (event) => {
    const value = event.target.value;
    const max = SA.data?.range?.maxDate;
    const selected = !value || (max && value >= max) ? null : value;
    void loadSa(false, selected);
  });
  $("sa-latest").onclick = () => {
    void loadSa(false, null);
  };
  $("sa-council-run").onclick = () => {
    const force = COUNCIL.payload?.status === "done";
    void startCouncil(force);
  };
  $("sa-history-refresh").onclick = () => { void loadSaHistory(); };
  const historyList = $("sa-history-list");
  const openHistoryItem = (event) => {
    if (event.target.closest("a")) return;
    const council = event.target.closest("[data-council-id]");
    if (council) {
      void openCouncil(Number(council.dataset.councilId));
      return;
    }
    const snapshot = event.target.closest("[data-snapshot-date]");
    if (snapshot) {
      const date = snapshot.dataset.snapshotDate;
      const latest = SA.data?.range?.maxDate;
      void loadSa(false, !date || (latest && date >= latest) ? null : date);
    }
  };
  historyList?.addEventListener("click", openHistoryItem);
  historyList?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openHistoryItem(event);
    }
  });
  $("news-add-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("news-ticker-input");
    if (addNewsTicker(input.value)) input.value = "";
  });
  $("news-tickers").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-news-symbol]");
    if (!chip) return;
    removeNewsTicker(chip.dataset.newsSymbol);
  });
  $("news-watchlists").onclick = () => { void loadNewsWatchlists(); };
  $("news-refresh").onclick = () => { void fetchNews(true); };
  $("news-sources").addEventListener("change", () => {
    NEWS.sources = [...document.querySelectorAll("#news-sources input:checked")]
      .map((input) => input.value);
    newsInvalidate("headlines");
    NEWS.notice = "Sources changed — press Refresh to update.";
    renderNews();
  });
  for (const tab of document.querySelectorAll(".news-tab")) {
    tab.onclick = () => {
      const next = tab.dataset.newsFilter;
      if (!next || next === NEWS.filter) return;
      NEWS.filter = next;
      NEWS.loading = false;
      newsLoadSnapshot(next);
      renderNews();
      if (next === "earnings" && !NEWS.archiveLoaded) {
        void loadEarningsArchive();
      }
    };
  }
  $("news-auto-add").addEventListener("change", (event) => {
    NEWS.autoAdd = event.target.checked;
    localStorage.setItem("rea-news-auto-add", NEWS.autoAdd ? "1" : "0");
    NEWS.notice = NEWS.autoAdd
      ? "Auto-save will run on the next Earnings Refresh."
      : "Auto-save disabled.";
    if (NEWS.filter === "earnings") renderNews();
  });
  $("news-saved-refresh").onclick = () => { void loadEarningsArchive(); };
  $("news-saved-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-archive-id]");
    if (!button) return;
    void removeArchivedNews(Number(button.dataset.archiveId));
  });
  $("refresh-btn").onclick = () => loadRuns();
  $("scope-all").onclick = () => setScope("all");
  $("scope-mine").onclick = () => setScope("mine");
  $("new-run-link").onclick = openModal;
  $("modal-close").onclick = closeModal;
  $("run-modal").onclick = (e) => { if (e.target === $("run-modal")) closeModal(); };
  $("job-chip").onclick = openModal;
  $("nr-run").onclick = submitRun;
  $("nr-date").value = new Date().toISOString().slice(0, 10);
  if (sectionAllowed("runs")) loadProfiles();
  window.addEventListener("hashchange", () => { if (!suppressHash) applyHash(); });

  localStorage.removeItem("viewer.lastRun");   // pre-multiuser key
  await loadUsage();
  await checkJobChip();
  await refreshOnline();
  void loadDataFreshness();
  setInterval(() => { checkJobChip(); loadUsage(); }, 4000);
  setInterval(refreshOnline, 10000);
  setInterval(() => { void loadDataFreshness(); }, 60000);
  if (sectionAllowed("runs")) await loadRuns(); else RUNS = [];
  if (applyHash()) return;
  if (sectionAllowed(DEFAULT_VIEW)) {
    setHash(`/${DEFAULT_VIEW}`);
    switchView(DEFAULT_VIEW);
    return;
  }
  if (sectionAllowed("runs")) autoSelect(true);
  else switchView(firstAllowedView() || "runs");
}
function autoSelect(preferLast = false) {
  const last = preferLast && localStorage.getItem("viewer.lastRun." + ME.username);
  const target = (last && RUNS.some(r => String(r.id) === String(last))) ? Number(last)
    : (RUNS[0] && RUNS[0].id);
  if (target) { setHash(`/run/${target}`); selectRun(target); }
}
installMessageBridge();
installChartDoubleClick();
init();
