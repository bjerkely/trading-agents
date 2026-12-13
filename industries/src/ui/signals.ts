import type { IndexRecord } from '../shared/types.ts';
import { isSignalIndex } from '../shared/index-filter.ts';
import { buildDss, buildMacd, buildRsiRoc } from './chart.ts';

export interface MacdSnapshot {
  record: IndexRecord;
  value: number;
  signal: number;
  hist: number;
  cross: { kind: 'bull' | 'bear'; barsAgo: number } | null;
  accel: 'accelerating' | 'decelerating' | 'flat';
}

/** Pair two same-day series, keeping only dates present in both. */
function alignByDate(
  left: Array<{ d: string; v: number }>,
  right: Array<{ d: string; v: number }>,
): Array<{ d: string; left: number; right: number }> {
  const rightByDate = new Map(right.map((p) => [p.d, p.v]));
  const out: Array<{ d: string; left: number; right: number }> = [];
  for (const point of left) {
    const value = rightByDate.get(point.d);
    if (value === undefined) continue;
    out.push({ d: point.d, left: point.v, right: value });
  }
  return out;
}

export function scanMacd(indexes: IndexRecord[]): MacdSnapshot[] {
  const out: MacdSnapshot[] = [];
  for (const record of indexes) {
    if (!isSignalIndex(record)) continue;
    const data = buildMacd(record, '1Y');
    if (!data?.macd.length || !data.signal.length) continue;
    const paired = alignByDate(data.macd, data.signal);
    if (!paired.length) continue;
    const last = paired.length - 1;
    let cross: MacdSnapshot['cross'] = null;
    for (let i = last; i >= 1 && i >= last - 4; i -= 1) {
      const previousLine = paired[i - 1].left;
      const previousSignal = paired[i - 1].right;
      const line = paired[i].left;
      const signal = paired[i].right;
      if (previousLine <= previousSignal && line > signal) {
        cross = { kind: 'bull', barsAgo: last - i };
        break;
      }
      if (previousLine >= previousSignal && line < signal) {
        cross = { kind: 'bear', barsAgo: last - i };
        break;
      }
    }
    const hist = data.hist[data.hist.length - 1];
    out.push({
      record,
      value: paired[last].left,
      signal: paired[last].right,
      hist: hist?.v ?? 0,
      cross,
      accel: hist?.accel ?? 'flat',
    });
  }
  return out;
}

export interface DssSnapshot {
  record: IndexRecord;
  dss: number;
  trigger: number;
  cross: { kind: 'bull' | 'bear'; barsAgo: number } | null;
}

export function scanDss(indexes: IndexRecord[]): DssSnapshot[] {
  const out: DssSnapshot[] = [];
  for (const record of indexes) {
    if (!isSignalIndex(record)) continue;
    const data = buildDss(record, '1Y');
    if (!data?.dss.length || !data.trigger.length) continue;
    const paired = alignByDate(data.dss, data.trigger);
    if (!paired.length) continue;
    const last = paired.length - 1;
    let cross: DssSnapshot['cross'] = null;
    for (let i = last; i >= 1 && i >= last - 4; i -= 1) {
      const previousDss = paired[i - 1].left;
      const previousTrigger = paired[i - 1].right;
      const dss = paired[i].left;
      const trigger = paired[i].right;
      if (previousDss <= previousTrigger && dss > trigger) {
        cross = { kind: 'bull', barsAgo: last - i };
        break;
      }
      if (previousDss >= previousTrigger && dss < trigger) {
        cross = { kind: 'bear', barsAgo: last - i };
        break;
      }
    }
    out.push({
      record,
      dss: paired[last].left,
      trigger: paired[last].right,
      cross,
    });
  }
  return out;
}

export interface RocSnapshot {
  record: IndexRecord;
  rsiRoc: number;
  roc: number;
}

/** Latest RSI(3) of ROC(1) for each industry index. */
export function scanRoc(indexes: IndexRecord[]): RocSnapshot[] {
  const out: RocSnapshot[] = [];
  for (const record of indexes) {
    if (!isSignalIndex(record)) continue;
    const data = buildRsiRoc(record, '1Y');
    if (data?.last === null || data?.last === undefined) continue;
    out.push({
      record,
      rsiRoc: data.last,
      roc: data.lastRoc ?? 0,
    });
  }
  return out;
}
