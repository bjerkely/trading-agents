/* Native Screener counterpart of industries/src/ui/theme.tsx.
   Keep chart colors independent of button colors. Parity is regression-tested
   against the Stocks/Industries palette and overlay colors. */
"use strict";

(function () {
  const palettes = {
    dark: {
      up: "#2fbf71", down: "#ef4d5a", flat: "#7d879b",
      text: "#8b93a7", grid: "rgba(255,255,255,0.04)",
      border: "rgba(255,255,255,0.08)",
      volumeUp: "rgba(47,191,113,0.42)", volumeDown: "rgba(239,77,90,0.42)",
      volumeAverage: "#5b8cff",
      weisUp: "#2fbf71", weisUpSoft: "rgba(47,191,113,0.55)",
      weisDown: "#ef4d5a", weisDownSoft: "rgba(239,77,90,0.55)",
      weisFlat: "rgba(139,147,167,0.4)", zeroLine: "rgba(233,236,244,0.22)",
      macdHistUp: "96,165,250", macdHistDown: "251,146,60",
      kstHistUp: "168,85,247", kstHistDown: "245,158,11",
      macdLine: "#5b8cff", macdSignal: "#f2b544",
      lmacdLine: "#2fbf71", lmacdSignal: "#0e74fa",
      rtFillUp: "rgba(47,191,113,0.22)", rtFillDown: "rgba(239,77,90,0.22)",
      zvrExtreme: "#e879f9", zvrHigh: "#ef4d5a",
      zvrNormal: "rgba(139,147,167,0.7)", zvrLight: "#22d3ee", zvrDryOut: "#3b82f6",
      cammoGreen: "#2fbf71", cammoRed: "#ef4d5a", cammoYellow: "#e7d63b",
      cammoTrailUp: "#2fbf71", cammoTrailDown: "#ef4d5a",
      cammoEma: "#5b8cff", cammoSma: "#f2b544",
    },
    light: {
      up: "#15803d", down: "#dc2626", flat: "#64748b",
      text: "#475569", grid: "rgba(15,23,42,0.07)",
      border: "rgba(15,23,42,0.16)",
      volumeUp: "rgba(21,128,61,0.30)", volumeDown: "rgba(220,38,38,0.30)",
      volumeAverage: "#2563eb",
      weisUp: "#15803d", weisUpSoft: "rgba(21,128,61,0.48)",
      weisDown: "#dc2626", weisDownSoft: "rgba(220,38,38,0.48)",
      weisFlat: "rgba(100,116,139,0.42)", zeroLine: "rgba(15,23,42,0.2)",
      macdHistUp: "29,78,216", macdHistDown: "194,65,12",
      kstHistUp: "126,34,206", kstHistDown: "180,83,9",
      macdLine: "#2563eb", macdSignal: "#b45309",
      lmacdLine: "#15803d", lmacdSignal: "#1d4ed8",
      rtFillUp: "rgba(21,128,61,0.16)", rtFillDown: "rgba(220,38,38,0.16)",
      zvrExtreme: "#c026d3", zvrHigh: "#dc2626",
      zvrNormal: "rgba(100,116,139,0.75)", zvrLight: "#0891b2", zvrDryOut: "#2563eb",
      cammoGreen: "#15803d", cammoRed: "#dc2626", cammoYellow: "#a16207",
      cammoTrailUp: "#15803d", cammoTrailDown: "#dc2626",
      cammoEma: "#2563eb", cammoSma: "#b45309",
    },
  };

  const lightOverlays = {
    ma10: "rgba(180,83,9,0.85)", ma21: "rgba(37,99,235,0.82)",
    ma55: "rgba(109,40,217,0.82)",
    "guppy-3": "#15803d", "guppy-5": "#16a34a", "guppy-8": "#65a30d",
    "guppy-10": "#ca8a04", "guppy-12": "#d97706", "guppy-15": "#ea580c",
    "guppy-30": "#0284c7", "guppy-35": "#2563eb", "guppy-40": "#4f46e5",
    "guppy-45": "#7c3aed", "guppy-50": "#9333ea", "guppy-60": "#c026d3",
  };

  function chartColors(theme) {
    return palettes[theme === "light" ? "light" : "dark"];
  }

  function overlayColor(key, fallback, theme) {
    return theme === "light" ? lightOverlays[key] ?? fallback : fallback;
  }

  function zvrColor(category, colors) {
    switch (category) {
      case "extreme": return colors.zvrExtreme;
      case "high": return colors.zvrHigh;
      case "light": return colors.zvrLight;
      case "dry-out": return colors.zvrDryOut;
      default: return colors.zvrNormal;
    }
  }

  function withAlpha(color, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    if (color.startsWith("rgba(")) {
      return `rgba(${color.slice(5, -1).split(",").slice(0, 3).join(",")},${a})`;
    }
    if (color.startsWith("rgb(")) return `rgba(${color.slice(4, -1)},${a})`;
    if (/^#[0-9a-f]{6}$/i.test(color)) {
      const rgb = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
      return `rgba(${rgb.join(",")},${a})`;
    }
    return color;
  }

  function kstHistogramColor(previous, value, colors) {
    const flat = previous == null || value === previous;
    const away = !flat && (value >= 0 ? value > previous : value < previous);
    const alpha = flat ? 0.65 : away ? 0.95 : 0.3;
    const rgb = value >= 0 ? colors.kstHistUp : colors.kstHistDown;
    return `rgba(${rgb},${alpha})`;
  }

  function macdHistogramColor(previous, value, colors) {
    // Same sign/acceleration rule as histogramAcceleration + DetailChart.
    const flat = previous == null || value === previous;
    const away = !flat && (value >= 0 ? value > previous : value < previous);
    const alpha = flat ? 0.65 : away ? 0.95 : 0.3;
    const rgb = value >= 0 ? colors.macdHistUp : colors.macdHistDown;
    return `rgba(${rgb},${alpha})`;
  }

  function squeezeColor(state, colors) {
    return withAlpha(state >= 3 ? colors.macdSignal : state === 2 ? colors.down : colors.flat, 0.65);
  }

  window.ScreenerChartColors = {
    chartColors, overlayColor, zvrColor, withAlpha, macdHistogramColor,
    kstHistogramColor,
    squeezeColor,
  };
})();
