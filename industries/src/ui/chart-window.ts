export interface ChartWindow {
  start: number;
  end: number;
}

/** Page window that contains one ticker, clamped to the visible list. */
export function chartWindowForIndex(
  index: number,
  page: number,
  total: number,
): ChartWindow {
  const size = Math.max(1, Math.trunc(page));
  const count = Math.max(0, Math.trunc(total));
  if (!count) return { start: 0, end: 0 };
  const item = Math.max(0, Math.min(count - 1, Math.trunc(index)));
  const start = Math.floor(item / size) * size;
  return { start, end: Math.min(count, start + size) };
}
