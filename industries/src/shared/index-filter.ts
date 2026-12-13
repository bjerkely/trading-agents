import type { IndexRecord } from './types.ts';

/** Indexes with fewer members than this are not published or scanned. */
export const MIN_INDEX_CONSTITUENTS = 3;

export function isVisibleIndex(
  record: Pick<IndexRecord, 'count'>,
): boolean {
  return record.count >= MIN_INDEX_CONSTITUENTS;
}

/** Signals only use visible industry indexes, never sector aggregates. */
export function isSignalIndex(
  record: Pick<IndexRecord, 'count' | 'section'>,
): boolean {
  return record.section !== '' && isVisibleIndex(record);
}
