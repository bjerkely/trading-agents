import type { IndexRecord, Timeframe } from '../shared/types.ts';
import type { TtmState } from '../shared/ttm-squeeze.ts';
import { isSignalIndex } from '../shared/index-filter.ts';
import { buildTtm, type TtmData } from './chart.ts';

export interface TtmSnapshot {
  record: IndexRecord;
  state: TtmState;
  data: TtmData;
}

export function scanTtm(indexes: IndexRecord[], tf: Timeframe = '1Y'): TtmSnapshot[] {
  return indexes.filter(isSignalIndex).flatMap((record) => {
    const data = buildTtm(record, tf);
    return data ? [{ record, state: data.last, data }] : [];
  });
}
