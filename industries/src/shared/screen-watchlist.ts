/** Screen-generated watchlist additions and their marker dates. */

export interface ScreenWatchAdd {
  date: string;
  color: string;
  name: string;
}

export interface ScreenWatchlistLike {
  source?: string;
  color?: string;
  name?: string;
  symbols?: string[];
  addedOn?: Record<string, string>;
}

export function screenWatchAdds(
  symbol: string,
  lists: readonly ScreenWatchlistLike[] | null | undefined,
): ScreenWatchAdd[] {
  const clean = String(symbol || '').trim().toUpperCase();
  if (!clean) return [];
  const out: ScreenWatchAdd[] = [];
  for (const list of lists || []) {
    if (list.source !== 'screen') continue;
    if (!Array.isArray(list.symbols) || !list.symbols.includes(clean)) continue;
    const date = list.addedOn?.[clean];
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    out.push({
      date,
      color: list.color || '#f59e0b',
      name: list.name || 'screen list',
    });
  }
  return out;
}
