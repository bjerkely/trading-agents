/**
 * Which watchlists appear as dots on a chart card.
 *
 * This mirrors the Stocks chart rule: the six protected defaults are always
 * offered so a ticker can be added in one click, custom lists appear only once
 * the ticker is already a member, and computed/read-only lists are excluded.
 */
export interface ChartLabelList {
  slot: number;
  name: string;
  color: string;
  symbols: string[];
  system?: boolean;
  readOnly?: boolean;
  deletable?: boolean;
}

export function chartLabelLists<T extends ChartLabelList>(
  lists: readonly T[] | null | undefined,
  symbol: string,
): T[] {
  const target = String(symbol || '').trim().toUpperCase();
  if (!target) return [];
  return (lists || []).filter((list) => Boolean(list)
    && !list.system
    && (list.symbols.includes(target) || !list.deletable));
}
