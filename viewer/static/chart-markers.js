/**
 * Named bar/region markers for every Lightweight Charts instance.
 *
 * Markers are stored server-side per user and shared by all charts of the same
 * symbol and interval. Inline charts are read-only; the enlarged chart arms the
 * marker tool to create a bar marker (click) or a time region (drag).
 */
(function () {
  const DATE_FMT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
  });
  const TIME_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const INTERVALS = ["daily", "weekly", "5m", "15m", "30m", "1h", "2h", "195m"];

  let markers = [];
  const instances = new Set();
  const listeners = new Set();

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function isIntraday(interval) {
    return !["daily", "weekly"].includes(String(interval || "daily"));
  }

  function etDate(value) {
    const text = String(value ?? "").trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text);
    if (!Number.isFinite(ms)) return text;
    return DATE_FMT.format(new Date(ms));
  }

  function etTime(value) {
    const ms = /^\d+$/.test(String(value)) ? Number(value) * 1000 : Date.parse(value);
    if (!Number.isFinite(ms)) return "";
    return TIME_FMT.format(new Date(ms));
  }

  /** Chart axis value for a stored marker time. */
  function axisTime(interval, raw) {
    if (isIntraday(interval)) {
      if (typeof raw === "number") return Math.floor(raw);
      const text = String(raw ?? "").trim();
      if (/^\d+$/.test(text)) return Number(text);
      const ms = Date.parse(text);
      return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    return etDate(raw);
  }

  function normalizeAxisValue(interval, value) {
    if (value && typeof value === "object" && "year" in value) {
      return `${value.year}-${pad(value.month)}-${pad(value.day)}`;
    }
    if (isIntraday(interval)) {
      if (typeof value === "number") return Math.floor(value);
      const text = String(value ?? "").trim();
      if (/^\d+$/.test(text)) return Number(text);
      const ms = Date.parse(text);
      return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    return etDate(value);
  }

  function sameAxisTime(interval, a, b) {
    const left = normalizeAxisValue(interval, a);
    const right = normalizeAxisValue(interval, b);
    return left != null && right != null && left === right;
  }

  function whenLabel(interval, marker) {
    const start = isIntraday(interval)
      ? `${etDate(marker.start_time)} ${etTime(marker.start_time)}`
      : etDate(marker.start_time);
    if (marker.kind !== "region" || !marker.end_time) return start;
    const end = isIntraday(interval)
      ? `${etDate(marker.end_time)} ${etTime(marker.end_time)}`
      : etDate(marker.end_time);
    return `${start} → ${end}`;
  }

  function markerLabel(interval, marker) {
    return String(marker.name || "").trim() || whenLabel(interval, marker);
  }

  function setData(next) {
    markers = Array.isArray(next) ? next.slice() : [];
    for (const instance of instances) instance.refresh();
    for (const listener of listeners) {
      try { listener(markers.slice()); } catch { /* ignore */ }
    }
  }

  function getData() {
    return markers.slice();
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function roundedRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, height / 2, width / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  function mount(options) {
    const { container, chart } = options;
    if (!container || !chart) return null;
    const symbol = String(options.symbol || "").trim().toUpperCase();
    const interval = INTERVALS.includes(String(options.interval || "").trim().toLowerCase())
      ? String(options.interval).trim().toLowerCase() : "daily";
    const intraday = isIntraday(interval);
    let tool = options.tool === "marker" ? "marker" : "cursor";
    let draft = null;

    if (getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }
    const canvas = document.createElement("canvas");
    canvas.className = "chart-marker-canvas";
    canvas.setAttribute("aria-hidden", "true");
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");

    function paneHeight() {
      try {
        const pane = chart.panes?.()[0];
        if (pane && typeof pane.getHeight === "function") return pane.getHeight();
      } catch { /* fall back */ }
      return canvas.clientHeight;
    }

    function plotWidth() {
      try {
        const width = chart.timeScale?.().width?.();
        if (Number.isFinite(width) && width > 0) return width;
      } catch { /* fall back */ }
      return canvas.clientWidth;
    }

    function visibleMarkers() {
      return markers.filter(
        (marker) => String(marker.symbol || "").toUpperCase() === symbol
          && String(marker.interval || "daily").toLowerCase() === interval);
    }

    function timeToX(value) {
      const time = axisTime(interval, value);
      if (time == null) return null;
      try {
        const x = chart.timeScale().timeToCoordinate(time);
        return Number.isFinite(x) ? x : null;
      } catch {
        return null;
      }
    }

    function drawLabel(text, x, y, color) {
      const font = "10px ui-monospace, monospace";
      ctx.font = font;
      const width = Math.min(
        Math.max(28, ctx.measureText(text).width + 10),
        Math.max(40, plotWidth() - 8));
      const left = Math.max(4, Math.min(x + 5, plotWidth() - width - 4));
      ctx.fillStyle = "rgba(10,15,22,0.88)";
      roundedRect(ctx, left, y, width, 15, 3);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillText(text, left + 5, y + 11, width - 8);
    }

    function drawMarker(marker, active) {
      const x1 = timeToX(marker.start_time);
      if (x1 == null) return;
      const height = paneHeight();
      const color = marker.color || "#f0c36b";
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotWidth(), height);
      ctx.clip();
      if (marker.kind === "region" && marker.end_time) {
        const x2 = timeToX(marker.end_time);
        if (x2 != null) {
          const left = Math.min(x1, x2);
          const right = Math.max(x1, x2);
          ctx.fillStyle = `${color}22`;
          ctx.fillRect(left, 0, Math.max(1, right - left), height);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(x1, 0);
          ctx.lineTo(x1, height);
          ctx.moveTo(x2, 0);
          ctx.lineTo(x2, height);
          ctx.stroke();
          ctx.setLineDash([]);
          drawLabel(markerLabel(interval, marker), left, 5, color);
        }
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = active ? 1.6 : 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, 0);
        ctx.lineTo(x1, height);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, 5);
        ctx.lineTo(x1 + 9, 10);
        ctx.lineTo(x1, 15);
        ctx.closePath();
        ctx.fill();
        drawLabel(markerLabel(interval, marker), x1, 5, color);
      }
      ctx.restore();
    }

    function drawDraft() {
      if (!draft) return;
      const height = paneHeight();
      const color = options.color || "#f0c36b";
      const x1 = timeToX(draft.start);
      const x2 = timeToX(draft.end);
      if (x1 == null || x2 == null) return;
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      if (right - left < 1) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotWidth(), height);
      ctx.clip();
      ctx.fillStyle = `${color}1f`;
      ctx.fillRect(left, 0, right - left, height);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(left, 0);
      ctx.lineTo(left, height);
      ctx.moveTo(right, 0);
      ctx.lineTo(right, height);
      ctx.stroke();
      ctx.restore();
    }

    function draw() {
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
      for (const marker of visibleMarkers()) drawMarker(marker, false);
      if (draft) drawDraft();
    }

    function resize() {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    function eventPoint(event) {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || x > plotWidth() || y < 0 || y > paneHeight()) return null;
      let time = null;
      try { time = chart.timeScale().coordinateToTime(x); } catch { /* ignore */ }
      if (time == null) return null;
      return { x, y, time, startTime: normalizeAxisValue(interval, time) };
    }

    function orderAxisTimes(a, b) {
      if (isIntraday(interval)) {
        return Number(a) <= Number(b) ? [a, b] : [b, a];
      }
      return String(a) <= String(b) ? [a, b] : [b, a];
    }

    async function commitDraft() {
      if (!draft) return;
      const same = sameAxisTime(interval, draft.start, draft.end);
      const [start, end] = orderAxisTimes(draft.start, draft.end);
      const anchor = { x: draft.x, y: draft.y };
      const kind = same ? "bar" : "region";
      const payload = kind === "bar"
        ? { kind, start_time: String(start) }
        : { kind, start_time: String(start), end_time: String(end) };
      const request = options.onCreate;
      draft = null;
      draw();
      if (typeof request !== "function") return;
      try {
        await request({
          ...payload,
          x: anchor.x,
          y: anchor.y,
          container,
          chartType: options.chartType || "candles",
          range: options.range || "",
          interval,
          symbol,
        });
      } finally {
        draw();
      }
    }

    function onPointerDown(event) {
      if (tool !== "marker" || event.button !== 0) return;
      const point = eventPoint(event);
      if (!point) return;
      event.preventDefault();
      event.stopPropagation();
      draft = { start: point.startTime, end: point.startTime,
        x: point.x, y: point.y };
      try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      draw();
    }

    function onPointerMove(event) {
      if (!draft) return;
      const point = eventPoint(event);
      if (!point) return;
      event.preventDefault();
      draft.end = point.startTime;
      draw();
    }

    function onPointerUp(event) {
      if (!draft) return;
      const point = eventPoint(event);
      if (point) draft.end = point.startTime;
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      void commitDraft();
    }

    function onPointerCancel() {
      draft = null;
      draw();
    }

    function onKeyDown(event) {
      if (event.key !== "Escape" || !draft) return;
      event.preventDefault();
      draft = null;
      draw();
    }

    function setTool(next) {
      tool = next === "marker" ? "marker" : "cursor";
      draft = null;
      canvas.style.pointerEvents = tool === "marker" ? "auto" : "none";
      canvas.style.cursor = tool === "marker" ? "crosshair" : "default";
      draw();
    }

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    const observer = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => resize()) : null;
    if (observer) observer.observe(container);
    try {
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => draw());
    } catch { /* ignore */ }

    const api = {
      setTool,
      refresh: draw,
      resize,
      interval,
      symbol,
      destroy() {
        observer?.disconnect();
        window.removeEventListener("keydown", onKeyDown);
        canvas.remove();
        instances.delete(api);
      },
    };
    instances.add(api);
    setTool(tool);
    resize();
    // Every chart teardown path ends in chart.remove(); make sure the overlay
    // is detached with the chart instead of lingering over a reused container.
    const removeChart = chart.remove?.bind(chart);
    if (removeChart) {
      chart.remove = (...args) => {
        api.destroy();
        return removeChart(...args);
      };
    }
    return api;
  }

  window.ChartMarkers = {
    mount,
    setData,
    getData,
    subscribe,
    labelFor: markerLabel,
    whenFor: whenLabel,
    dateFor: (interval, value) => etDate(value),
    intervalNames: INTERVALS.slice(),
  };
})();
