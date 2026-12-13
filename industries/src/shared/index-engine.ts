/**
 * Synthetic equal-weight index engine.
 *
 * Shares-based (like a real fund) rather than chain-linked, so that:
 *   - the level is continuous through rebalances by construction;
 *   - adding/removing a constituent never rewrites history;
 *   - a late IPO joins at the next monthly rebalance instead of distorting
 *     the early part of the curve.
 *
 *   at rebalance r:  s_i = (I_r / |M|) / P_i,r
 *   between:         I_t = Σ s_i · P_i,t
 */
import type { Bar, CompactBar, IsoDate } from './types.ts';

export const BASE_LEVEL = 1000;

export function expandBar(c: CompactBar): Bar {
  return { d: c[0], o: c[1], h: c[2], l: c[3], c: c[4], a: c[5], v: c[6] };
}

export interface SeriesPoint {
  d: IsoDate;
  v: number;
  o: number;
  h: number;
  l: number;
  /** Aggregate constituent share volume for the session (ZVR input). */
  vol?: number;
}

export interface EngineInput {
  symbols: string[];
  /** Ascending bars per symbol. */
  bars: Map<string, Bar[]>;
  /** Global ascending trading calendar. */
  calendar: IsoDate[];
  baseDate: IsoDate;
  /** Extra dates that force a rebalance (e.g. the display base date). */
  extraRebalances?: IsoDate[];
}

export interface EngineResult {
  series: SeriesPoint[];
  /** Shares held per constituent, as of the last iteration. */
  shares: Map<string, number>;
  /** Last known adjusted price per symbol, as of the last iteration. */
  prices: Map<string, number>;
  /** State at the previous close (used for daily contribution attribution). */
  prevShares: Map<string, number>;
  prevPrices: Map<string, number>;
  prevLevel: number;
  level: number;
  rebalances: IsoDate[];
  /** Symbols that were ever a member. */
  everMembers: Set<string>;
}

const DAY_MS = 86_400_000;

/** Last calendar date of each YYYY-MM, from a sorted calendar. */
export function lastTradingDayOfMonth(calendar: IsoDate[]): Map<string, IsoDate> {
  const out = new Map<string, IsoDate>();
  for (const d of calendar) out.set(d.slice(0, 7), d);
  return out;
}

export function buildIndex(input: EngineInput): EngineResult {
  const { symbols, bars, calendar, baseDate } = input;

  const first = new Map<string, IsoDate>();
  const last = new Map<string, IsoDate>();
  for (const s of symbols) {
    const arr = bars.get(s);
    if (arr && arr.length) {
      first.set(s, arr[0].d);
      last.set(s, arr[arr.length - 1].d);
    }
  }

  const ptr = new Map<string, number>(symbols.map((s) => [s, 0]));
  const prices = new Map<string, number>();
  let shares = new Map<string, number>();
  let level = BASE_LEVEL;

  let prevShares = new Map<string, number>();
  let prevPrices = new Map<string, number>();
  let prevLevel = BASE_LEVEL;

  const series: SeriesPoint[] = [];
  const rebalances: IsoDate[] = [];
  const everMembers = new Set<string>();
  const monthEnds = lastTradingDayOfMonth(calendar);
  const forcedRebalances = new Set(input.extraRebalances ?? []);
  const toleranceDays = 10;

  for (const date of calendar) {
    if (date < baseDate) continue;

    prevShares = new Map(shares);
    prevPrices = new Map(prices);
    prevLevel = level;

    // Roll each symbol's price forward, remembering today's bar if it exists.
    const todays = new Map<string, Bar>();
    for (const s of symbols) {
      const arr = bars.get(s);
      if (!arr || !arr.length) continue;
      let i = ptr.get(s) ?? 0;
      while (i < arr.length && arr[i].d <= date) {
        if (arr[i].d === date) todays.set(s, arr[i]);
        prices.set(s, arr[i].a);
        i += 1;
      }
      ptr.set(s, i);
    }

    const isFirst = series.length === 0;
    const isRebalance = monthEnds.get(date.slice(0, 7)) === date || forcedRebalances.has(date);

    // 1. Mark to market with the shares that were in force during the day.
    let v = 0;
    let o = 0;
    let h = 0;
    let l = 0;
    let vol = 0;
    let counted = 0;
    for (const [s, sh] of shares) {
      const p = prices.get(s);
      if (!p) continue;
      const bar = todays.get(s);
      v += sh * p;
      o += sh * (bar ? bar.o : p);
      h += sh * (bar ? bar.h : p);
      l += sh * (bar ? bar.l : p);
      if (bar) vol += bar.v;
      counted += 1;
    }

    if (counted > 0) {
      level = v;
    } else if (isFirst) {
      level = BASE_LEVEL;
      o = h = l = v = BASE_LEVEL;
    } else {
      continue;
    }

    series.push({ d: date, v, o, h, l, vol });

    // 2. Rebalance at the close: equal weights at the new level.
    if (isFirst || isRebalance) {
      const cutoff = new Date(Date.parse(date) - toleranceDays * DAY_MS).toISOString().slice(0, 10);
      const eligible = symbols.filter((s) => {
        const f = first.get(s);
        const lst = last.get(s);
        if (!f || !lst) return false;
        if (f > date) return false; // not trading yet -> joins next rebalance
        return lst >= cutoff; // still listed (or halted within the tolerance)
      });

      const next = new Map<string, number>();
      for (const s of eligible) {
        const p = prices.get(s);
        if (p && p > 0 && Number.isFinite(p)) {
          next.set(s, level / eligible.length / p);
          everMembers.add(s);
        }
      }
      if (next.size > 0) {
        shares = next;
        rebalances.push(date);
      }
    }
  }

  return {
    series,
    shares,
    prices,
    prevShares,
    prevPrices,
    prevLevel,
    level,
    rebalances,
    everMembers,
  };
}
