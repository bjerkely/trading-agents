/* Configurable parameters for the advanced chart's indicator panes.

   The catalog drives both the Parameters section in the Indicators picker and
   the validation applied before the values reach ChartIndicators. Only
   indicators whose math already accepts optional arguments are listed here. */
(function () {
  const SPECS = [
    {
      key: "macd",
      label: "MACD",
      fields: [
        { id: "fast", label: "Fast", defaultValue: 12, min: 1, max: 400 },
        { id: "slow", label: "Slow", defaultValue: 26, min: 1, max: 400 },
        { id: "signal", label: "Signal", defaultValue: 9, min: 1, max: 400 },
      ],
    },
    {
      key: "lmacd",
      label: "Linda MACD",
      fields: [
        { id: "fast", label: "Fast SMA", defaultValue: 3, min: 1, max: 400 },
        { id: "slow", label: "Slow SMA", defaultValue: 10, min: 1, max: 400 },
        { id: "signal", label: "Signal SMA", defaultValue: 16, min: 1, max: 400 },
        { id: "signalPivotStrength", label: "Signal pivot strength", defaultValue: 2, min: 1, max: 20 },
        { id: "macdPivotStrength", label: "MACD pivot strength", defaultValue: 1, min: 1, max: 20 },
      ],
    },
    {
      key: "stoch",
      label: "Stochastic",
      fields: [
        { id: "kPeriod", label: "%K length", defaultValue: 14, min: 1, max: 200 },
        { id: "kSmooth", label: "%K smooth", defaultValue: 3, min: 1, max: 50 },
        { id: "dSmooth", label: "%D smooth", defaultValue: 3, min: 1, max: 50 },
      ],
    },
    {
      key: "cmf",
      label: "CMF",
      fields: [
        { id: "length", label: "Length", defaultValue: 20, min: 1, max: 400 },
        { id: "hmaLength", label: "HMA length", defaultValue: 9, min: 1, max: 100 },
      ],
    },
    {
      key: "zvr",
      label: "ZVR",
      fields: [
        { id: "lookback", label: "Lookback", defaultValue: 30, min: 1, max: 400 },
      ],
    },
    {
      key: "efvr",
      label: "EFFvR",
      fields: [
        { id: "volLength", label: "Volume length", defaultValue: 20, min: 1, max: 400 },
        { id: "atrLength", label: "ATR length", defaultValue: 14, min: 1, max: 200 },
        { id: "bandLength", label: "Band length", defaultValue: 20, min: 1, max: 400 },
      ],
    },
    {
      key: "ttm",
      label: "TTM Squeeze",
      fields: [
        { id: "length", label: "Length", defaultValue: 20, min: 1, max: 400 },
        { id: "atrLength", label: "ATR length", defaultValue: 14, min: 1, max: 200 },
        { id: "momentumLookback", label: "Momentum lookback", defaultValue: 35, min: 1, max: 400 },
        { id: "strengthLookback", label: "Strength lookback", defaultValue: 100, min: 1, max: 400 },
      ],
    },
    {
      key: "rsiRoc",
      label: "RSI_ROC",
      fields: [
        { id: "rocLength", label: "ROC length", defaultValue: 1, min: 1, max: 100 },
        { id: "rsiPeriod", label: "RSI length", defaultValue: 3, min: 1, max: 100 },
      ],
    },
  ];

  function defaults() {
    const out = {};
    for (const spec of SPECS) {
      out[spec.key] = {};
      for (const field of spec.fields) {
        out[spec.key][field.id] = field.defaultValue;
      }
    }
    return out;
  }

  function clampField(field, value) {
    if (value === null || value === undefined || value === "") {
      return field.defaultValue;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) return field.defaultValue;
    const clamped = Math.max(field.min, Math.min(field.max, number));
    if (field.integer === false) return Math.round(clamped * 10000) / 10000;
    return Math.round(clamped);
  }

  function normalize(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const out = {};
    for (const spec of SPECS) {
      const saved = source[spec.key];
      const group = saved && typeof saved === "object" ? saved : {};
      out[spec.key] = {};
      for (const field of spec.fields) {
        out[spec.key][field.id] = clampField(field, group[field.id]);
      }
    }
    return out;
  }

  window.ChartIndicatorConfig = { SPECS, defaults, normalize };
})();
