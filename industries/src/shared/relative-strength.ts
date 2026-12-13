/**
 * Relative Price Strength (RS) rating.
 *
 * The reference script (`references/RS.txt`) scores a stock by its weighted
 * 63/126/189/252-session performance relative to a benchmark, then maps that
 * score to a 1–99 percentile. We use SPY (the app's existing benchmark) and
 * rank across the app's own universe at build time.
 */
import type { Bar, IsoDate } from './types.ts';

const LOOKBACKS: Array<[number, number]> = [
  [63, 0.4],
  [126, 0.2],
  [189, 0.2],
  [252, 0.2],
];

/** Adjusted close on `date`, or the last session before it. */
function closeOnOrBefore(benchmark: Bar[], date: IsoDate): number | null {
  let low = 0;
  let high = benchmark.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (benchmark[mid].d <= date) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found >= 0 ? benchmark[found].a : null;
}

/**
 * Weighted relative-performance score (100 = same as the benchmark).
 * Lookbacks clamp to the first available bar, as in the Pine script.
 */
export function relativeStrengthScore(
  stock: Bar[],
  benchmark: Bar[],
): number | null {
  if (stock.length < 2 || benchmark.length < 2) return null;
  const last = stock[stock.length - 1];
  const benchNow = closeOnOrBefore(benchmark, last.d);
  if (!(last.a > 0) || benchNow === null || !(benchNow > 0)) return null;

  let stockPerf = 0;
  let benchPerf = 0;
  const end = stock.length - 1;
  for (const [lookback, weight] of LOOKBACKS) {
    const start = stock[Math.max(0, end - lookback)];
    const benchStart = closeOnOrBefore(benchmark, start.d);
    if (!(start.a > 0) || benchStart === null || !(benchStart > 0)) return null;
    stockPerf += weight * (last.a / start.a);
    benchPerf += weight * (benchNow / benchStart);
  }
  if (!(benchPerf > 0)) return null;
  return (stockPerf / benchPerf) * 100;
}

/** Map raw scores to 1–99 ratings by cross-sectional percentile. */
export function rankRelativeStrength(
  scores: Map<string, number>,
): Map<string, number> {
  const entries = [...scores.entries()].sort(
    (a, b) => a[1] - b[1] || a[0].localeCompare(b[0]),
  );
  const count = entries.length;
  const out = new Map<string, number>();
  entries.forEach(([symbol], index) => {
    const rating = count <= 1
      ? 50
      : Math.max(1, Math.min(99, Math.round(1 + (index / (count - 1)) * 98)));
    out.set(symbol, rating);
  });
  return out;
}

/**
 * Index/benchmark ratio normalized to 100 at the first published session.
 * Only the published window is stored for the drawer pane.
 */
export function relativeStrengthLine(
  series: Array<{ d: IsoDate; v: number }>,
  benchmark: Bar[],
  from: IsoDate,
): Array<[IsoDate, number]> {
  const out: Array<[IsoDate, number]> = [];
  let anchor: number | null = null;
  for (const point of series) {
    if (point.d < from) continue;
    const bench = closeOnOrBefore(benchmark, point.d);
    if (bench === null || bench <= 0) continue;
    const ratio = point.v / bench;
    if (anchor === null) anchor = ratio;
    out.push([point.d, Math.round((ratio / anchor) * 1_000_000) / 10_000]);
  }
  return out;
}
