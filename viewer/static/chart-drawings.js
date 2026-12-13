/**
 * Lightweight drawing layer for the advanced chart.
 * Mounted over the price pane of a Lightweight Charts instance.
 * Tools: trend, horizontal line, rectangle, fib retracement, measure, text.
 * Drawings persist per ticker across candle timeframes in localStorage; Renko
 * keeps its own per-ticker store.
 */
(function () {
  const STORAGE_PREFIX = "rea-chart-drawings";
  const STORAGE_VERSION = "v2";
  const COLORS = ["#4da3ff", "#f0c36b", "#22c55e", "#ef4444", "#c084fc"];
  const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const ET_DATE = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
  });

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function cleanTime(value) {
    if (value && typeof value === "object" && "year" in value) {
      return `${value.year}-${pad(value.month)}-${pad(value.day)}`;
    }
    return value;
  }

  function storageKey(options) {
    const mode = options.chartType === "renko" ? "renko" : "time";
    return `${STORAGE_PREFIX}:${STORAGE_VERSION}:${options.symbol}:${mode}`;
  }

  function legacyKeys(symbol, chartType) {
    const keys = [];
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key || !key.startsWith(`${STORAGE_PREFIX}:`)
            || key.startsWith(`${STORAGE_PREFIX}:${STORAGE_VERSION}:`)) continue;
        const parts = key.slice(STORAGE_PREFIX.length + 1).split(":");
        if (parts.length < 3 || parts[0] !== symbol) continue;
        if ((parts[parts.length - 1] === "renko") !== (chartType === "renko")) continue;
        keys.push(key);
      }
    } catch { /* storage is best effort */ }
    return keys;
  }

  function load(key) {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(raw) ? raw.filter((item) => item && item.kind) : [];
    } catch {
      return [];
    }
  }

  function save(key, items) {
    try {
      localStorage.setItem(key, JSON.stringify(items));
    } catch { /* storage is best effort */ }
  }

  function loadMigrated(key, options) {
    try {
      if (localStorage.getItem(key) !== null) return load(key);
      const merged = [];
      const seen = new Set();
      for (const legacyKey of legacyKeys(options.symbol, options.chartType)) {
        for (const item of load(legacyKey)) {
          const marker = JSON.stringify(item);
          if (seen.has(marker)) continue;
          seen.add(marker);
          merged.push(item);
        }
      }
      if (merged.length) save(key, merged);
      return merged;
    } catch {
      return load(key);
    }
  }

  function mount(options) {
    const { container, chart, series } = options;
    if (!container || !chart || !series) return null;
    const key = storageKey(options);
    const chartBars = Array.isArray(options.bars) ? options.bars : [];
    let items = loadMigrated(key, options);
    let tool = options.tool || "cursor";
    let draft = null;
    let editor = null;
    let color = options.color || COLORS[0];

    function sessionKey(value) {
      const clean = cleanTime(value);
      if (typeof clean === "number") {
        const date = new Date(clean * 1000);
        return Number.isFinite(date.getTime()) ? ET_DATE.format(date) : "";
      }
      const text = String(clean || "");
      if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
      if (/^\d{10,}$/.test(text)) {
        const date = new Date(Number(text) * 1000);
        return Number.isFinite(date.getTime()) ? ET_DATE.format(date) : text;
      }
      const ms = Date.parse(text);
      return Number.isFinite(ms) ? ET_DATE.format(new Date(ms)) : text;
    }

    function resolveTime(value) {
      const clean = cleanTime(value);
      if (!chartBars.length) return clean;
      const exact = chartBars.find((bar) => String(bar[0]) === String(clean));
      if (exact) return exact[0];
      const target = sessionKey(clean);
      const candidates = chartBars.filter(
        (bar) => sessionKey(bar[0]) === target);
      if (!candidates.length) {
        let best = null;
        let bestDiff = Infinity;
        const targetMs = Date.parse(target);
        if (Number.isFinite(targetMs)) {
          for (const bar of chartBars) {
            const ms = Date.parse(sessionKey(bar[0]));
            if (!Number.isFinite(ms)) continue;
            const diff = Math.abs(ms - targetMs);
            if (diff < bestDiff) { bestDiff = diff; best = bar; }
          }
        }
        return best ? best[0] : clean;
      }
      if (typeof clean === "number"
          && candidates.every((bar) => typeof bar[0] === "number")) {
        let best = candidates[0];
        let bestDiff = Infinity;
        for (const bar of candidates) {
          const diff = Math.abs(Number(bar[0]) - clean);
          if (diff < bestDiff) { bestDiff = diff; best = bar; }
        }
        return best[0];
      }
      return candidates[0][0];
    }

    const canvas = document.createElement("canvas");
    canvas.className = "chart-draw-canvas";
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

    function toPoint(event) {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || x > plotWidth() || y < 0 || y > paneHeight()) return null;
      let time = null;
      let price = null;
      try {
        time = cleanTime(chart.timeScale().coordinateToTime(x));
        price = series.coordinateToPrice(y);
      } catch { /* invalid */ }
      if (time == null || !Number.isFinite(price)) return null;
      return { time, price };
    }

    function screen(point) {
      if (!point) return null;
      try {
        const x = chart.timeScale().timeToCoordinate(resolveTime(point.time));
        const y = series.priceToCoordinate(point.price);
        if (x == null || y == null) return null;
        return { x, y };
      } catch {
        return null;
      }
    }

    function line(a, b, style = {}) {
      ctx.save();
      ctx.strokeStyle = style.color || color;
      ctx.lineWidth = style.width || 1.5;
      ctx.setLineDash(style.dash || []);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
    }

    const TEXT_FONT = "11px ui-monospace, monospace";
    const TEXT_LINE_HEIGHT = 13;
    const TEXT_PAD = 4;

    function textLayout(item) {
      const point = screen(item.points?.[0]);
      const text = String(item.text || "");
      if (!point || !text) return null;
      const lines = text.split(/\r?\n/);
      ctx.save();
      ctx.font = TEXT_FONT;
      const width = Math.max(
        ...lines.map((line) => ctx.measureText(line).width), 0);
      ctx.restore();
      return {
        point, lines, width, x: point.x + 4, y: point.y + 4,
        height: lines.length * TEXT_LINE_HEIGHT,
      };
    }

    function textBox(item) {
      const layout = textLayout(item);
      if (!layout) return null;
      return {
        x: layout.x - TEXT_PAD, y: layout.y - TEXT_PAD,
        width: layout.width + TEXT_PAD * 2,
        height: layout.height + TEXT_PAD * 2,
      };
    }

    function drawItem(item) {
      const points = (item.points || []).map(screen);
      if (!points.length || points.some((point) => !point)) return;
      const itemColor = item.color || color;
      const width = plotWidth();
      const height = paneHeight();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
      if (item.kind === "hline") {
        const y = points[0].y;
        ctx.strokeStyle = itemColor;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = itemColor;
        ctx.font = "10px ui-monospace, monospace";
        ctx.fillText(Number(item.points[0].price).toFixed(2), 6, Math.max(10, y - 4));
      } else if (item.kind === "rect" && points.length > 1) {
        const [a, b] = points;
        ctx.fillStyle = "rgba(77,163,255,0.12)";
        ctx.strokeStyle = itemColor;
        ctx.lineWidth = 1.3;
        ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
        ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      } else if (item.kind === "trend" && points.length > 1) {
        line(points[0], points[1], { color: itemColor });
      } else if (item.kind === "fib" && points.length > 1) {
        const [a, b] = points;
        const top = Math.min(a.y, b.y);
        const bottom = Math.max(a.y, b.y);
        ctx.font = "10px ui-monospace, monospace";
        for (const level of FIB_LEVELS) {
          const y = bottom + (top - bottom) * level;
          ctx.strokeStyle = level === 0 || level === 1 ? itemColor : "rgba(77,163,255,0.5)";
          ctx.lineWidth = level === 0.5 ? 1.5 : 1;
          ctx.setLineDash(level === 0 || level === 1 ? [] : [4, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.min(a.x, b.x), y);
          ctx.lineTo(Math.max(a.x, b.x), y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(214,222,232,0.8)";
          ctx.fillText(`${(level * 100).toFixed(1)}%`, Math.max(a.x, b.x) + 4, y + 3);
        }
      } else if (item.kind === "measure" && points.length > 1) {
        const [a, b] = points;
        line(a, b, { color: itemColor, width: 1.4 });
        const p0 = Number(item.points[0].price);
        const p1 = Number(item.points[1].price);
        const diff = p1 - p0;
        const pct = p0 ? (diff / p0) * 100 : 0;
        const label = `${diff >= 0 ? "+" : ""}${diff.toFixed(2)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        ctx.font = "10px ui-monospace, monospace";
        const widthText = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(13,18,24,0.85)";
        ctx.fillRect(midX - widthText / 2 - 4, midY - 12, widthText + 8, 16);
        ctx.fillStyle = itemColor;
        ctx.fillText(label, midX - widthText / 2, midY);
        ctx.beginPath();
        ctx.arc(a.x, a.y, 2.5, 0, Math.PI * 2);
        ctx.arc(b.x, b.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (item.kind === "text") {
        const layout = textLayout(item);
        if (!layout) return;
        const left = layout.x - TEXT_PAD;
        const top = layout.y - TEXT_PAD;
        const width = layout.width + TEXT_PAD * 2;
        const height = layout.height + TEXT_PAD * 2;
        ctx.fillStyle = "rgba(10,15,22,0.86)";
        ctx.fillRect(left, top, width, height);
        ctx.strokeStyle = itemColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(left, top, width, height);
        ctx.fillStyle = itemColor;
        ctx.font = TEXT_FONT;
        layout.lines.forEach((text, index) => {
          ctx.fillText(text, layout.x,
            layout.y + TEXT_LINE_HEIGHT * (index + 1) - 3);
        });
      }
      ctx.restore();
    }

    function draw() {
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
      for (const item of items) {
        if (editor && editor.item === item) continue;
        drawItem(item);
      }
      if (draft) drawItem(draft);
    }

    function commit(item) {
      items.push({ ...item, color });
      save(key, items);
      draft = null;
      draw();
      options.onChange?.(items.slice());
    }

    function closeEditor(commitChanges) {
      if (!editor) return;
      const current = editor;
      const text = current.el.value.trim();
      editor = null;
      current.el.remove();
      if (!commitChanges) {
        draw();
        return;
      }
      if (current.item) {
        if (!text) items = items.filter((item) => item !== current.item);
        else current.item.text = text;
      } else if (text) {
        items.push({
          kind: "text", points: [current.point], text, color,
        });
      }
      save(key, items);
      draw();
      options.onChange?.(items.slice());
    }

    function openTextEditor(item, point) {
      if (editor) closeEditor(true);
      const position = screen(point);
      if (!position) return;
      const el = document.createElement("textarea");
      el.className = "chart-draw-text-editor";
      el.value = item?.text || "";
      el.placeholder = "Text annotation";
      el.style.left = `${Math.max(4, position.x + 4)}px`;
      el.style.top = `${Math.max(4, position.y + 4)}px`;
      container.appendChild(el);
      editor = { el, item: item || null, point };
      draw();
      el.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeEditor(false);
        } else if (event.key === "Enter"
            && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          closeEditor(true);
        }
      });
      el.addEventListener("blur", () => closeEditor(true));
      window.setTimeout(() => {
        el.focus();
        if (item) el.select();
      }, 0);
    }

    function textAt(x, y) {
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item.kind !== "text") continue;
        const box = textBox(item);
        if (!box) continue;
        if (x >= box.x && x <= box.x + box.width
            && y >= box.y && y <= box.y + box.height) return item;
      }
      return null;
    }

    function onPointerDown(event) {
      if (tool === "cursor") return;
      const point = toPoint(event);
      if (!point) return;
      event.preventDefault();
      event.stopPropagation();
      if (tool === "text") {
        openTextEditor(null, point);
        return;
      }
      if (tool === "hline") {
        commit({ kind: "hline", points: [point] });
        return;
      }
      draft = { kind: tool, points: [point, point], color };
      try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      draw();
    }

    function onDoubleClick(event) {
      if (editor) return;
      const rect = canvas.getBoundingClientRect();
      const item = textAt(event.clientX - rect.left, event.clientY - rect.top);
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      openTextEditor(item, item.points[0]);
    }

    function onPointerMove(event) {
      if (!draft) return;
      const point = toPoint(event);
      if (!point) return;
      draft.points[1] = point;
      draw();
    }

    function onPointerUp(event) {
      if (!draft) return;
      const point = toPoint(event);
      if (point) draft.points[1] = point;
      const first = draft.points[0];
      const last = draft.points[1];
      if (first && last && (first.time !== last.time || first.price !== last.price)) {
        commit(draft);
      } else {
        draft = null;
        draw();
      }
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    }

    function onCancel() {
      draft = null;
      draw();
    }

    function setTool(next) {
      if (editor) closeEditor(true);
      tool = next || "cursor";
      draft = null;
      canvas.style.pointerEvents = tool === "cursor" ? "none" : "auto";
      canvas.style.cursor = tool === "cursor" ? "default" : "crosshair";
      draw();
    }

    function undo() {
      items.pop();
      save(key, items);
      draw();
      options.onChange?.(items.slice());
    }

    function clear() {
      items = [];
      save(key, items);
      draw();
      options.onChange?.(items.slice());
    }

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onCancel);
    // Listen on the container so cursor mode can still edit text boxes while
    // the canvas itself keeps pointer-events disabled for chart navigation.
    container.addEventListener("dblclick", onDoubleClick, true);

    const observer = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => resize()) : null;
    if (observer) observer.observe(container);
    try {
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => draw());
    } catch { /* ignore */ }
    setTool(tool);
    resize();

    return {
      setTool,
      undo,
      clear,
      resize,
      setItems(next) {
        if (editor) closeEditor(false);
        items = Array.isArray(next) ? next.slice() : [];
        save(key, items);
        draw();
      },
      destroy() {
        if (editor) {
          editor.el.remove();
          editor = null;
        }
        observer?.disconnect();
        container.removeEventListener("dblclick", onDoubleClick, true);
        canvas.remove();
      },
      getItems() { return items.slice(); },
    };
  }

  window.ChartDrawings = { mount, COLORS };
})();
