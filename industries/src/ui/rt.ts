import type { IndexRecord } from '../shared/types.ts';
import { isSignalIndex } from '../shared/index-filter.ts';
import { buildRtCore } from './chart.ts';

export interface RtSnapshot {
  record: IndexRecord;
  rt: number;
  short: number;
  long: number;
  cross: { kind: 'buy' | 'sell'; barsAgo: number } | null;
  pullback: boolean;
  extreme: boolean;
  squeeze: number | null;
}

/** Latest RT state plus any 1.0 crossover in the last 5 sessions. */
export function scanRt(indexes: IndexRecord[]): RtSnapshot[] {
  const out: RtSnapshot[] = [];
  for (const record of indexes) {
    if (!isSignalIndex(record)) continue; // industry indexes with enough members
    const data = buildRtCore(record, '1Y');
    const points = data?.rt ?? [];
    if (!points.length) continue;
    const rt = points[points.length - 1].v;
    let cross: RtSnapshot['cross'] = null;
    for (let i = points.length - 1; i >= 1 && i >= points.length - 5; i -= 1) {
      const previous = points[i - 1].v;
      const current = points[i].v;
      if (previous <= 1 && current > 1) {
        cross = { kind: 'buy', barsAgo: points.length - 1 - i };
        break;
      }
      if (previous >= 1 && current < 1) {
        cross = { kind: 'sell', barsAgo: points.length - 1 - i };
        break;
      }
    }
    const lastShort = data?.short.length
      ? data.short[data.short.length - 1].v
      : 0;
    const lastLong = data?.long.length
      ? data.long[data.long.length - 1].v
      : 0;
    out.push({
      record,
      rt,
      short: lastShort,
      long: lastLong,
      cross,
      pullback: data?.pullback ?? false,
      extreme: data?.extreme ?? false,
      squeeze: data?.latestSqueeze ?? null,
    });
  }
  return out;
}
