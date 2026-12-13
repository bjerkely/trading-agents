import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  bulkWatchlistMemberships,
  clearWatchlist,
  createWatchlist,
  deleteWatchlist,
  getWatchlists,
  renameWatchlist,
  setWatchlistMemberships,
  getChartAnnotations,
  type ChartAnnotation,
  type Watchlist,
} from './api.ts';

interface WatchlistsContextValue {
  lists: Watchlist[] | null;
  error: string | null;
  loading: boolean;
  /** True while the automatic lists are still being fetched. */
  computedLoading: boolean;
  /** Increments after each refresh-watchlists message so views can react. */
  refreshRevision: number;
  /** Increments when the automatic lists arrive for the first time. */
  computedRevision: number;
  refresh: (options?: { computed?: boolean }) => Promise<void>;
  clearError: () => void;
  toggle: (symbol: string, slot: number) => Promise<boolean>;
  create: (name: string) => Promise<boolean>;
  rename: (slot: number, name: string) => Promise<boolean>;
  remove: (slot: number) => Promise<boolean>;
  clear: (slot: number) => Promise<boolean>;
  bulk: (symbols: string[], add: number[], remove: number[]) => Promise<boolean>;
  annotationsFor: (symbol: string) => ChartAnnotation[];
  refreshAnnotations: () => Promise<void>;
}

const WatchlistsContext = createContext<WatchlistsContextValue | null>(null);

const EMPTY_ANNOTATIONS: ChartAnnotation[] = [];

export interface TickerNewsNote {
  note: string;
  at: string;
  /** "news" for a headline marker, "analysis" for a tracked analysis. */
  kind?: 'news' | 'analysis';
}

export function latestNewsNote(
  lists: Watchlist[] | null,
  symbol: string,
): TickerNewsNote | null {
  if (!lists) return null;
  let latest: TickerNewsNote | null = null;
  for (const list of lists) {
    if (list.system) continue;
    const note = list.notes?.[symbol];
    if (!note) continue;
    const at = list.notesAt?.[symbol] || "";
    if (!latest || at > latest.at) latest = { note, at, kind: 'news' };
  }
  return latest;
}

/** Slot of the computed top-300 EP9 "Sugar Babies" watchlist. */
const SUGAR_SLOT = -7;

/** True when a symbol is a computed Sugar Baby (top-300 EP9 score). */
export function isSugarBabySymbol(
  lists: Watchlist[] | null,
  symbol: string,
): boolean {
  if (!lists) return false;
  const sugar = lists.find((list) => list.slot === SUGAR_SLOT);
  return Boolean(sugar && sugar.symbols?.includes(
    String(symbol || '').trim().toUpperCase()));
}

/** Small pink dot shown next to Sugar Baby tickers. */
export function SugarDot({ symbol }: { symbol: string }) {
  const lists = useContext(WatchlistsContext)?.lists ?? null;
  if (!isSugarBabySymbol(lists, symbol)) return null;
  return (
    <span
      className="sugar-dot"
      title="Sugar Baby (top 300 EP9)"
      aria-label="Sugar Baby"
    />
  );
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True for the derived lists (Tracked, leaders, LTF, Sugar). */
export function isComputedList(list: Watchlist): boolean {
  return Boolean(list.system) && !list.group;
}

/** Paint stored lists first, then ask for the automatic lists after this. */
const COMPUTED_DELAY_MS = 250;

export function WatchlistsProvider({ children }: { children: ReactNode }) {
  const [lists, setLists] = useState<Watchlist[] | null>(null);
  const [annotations, setAnnotations] = useState<ChartAnnotation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [computedLoading, setComputedLoading] = useState(true);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [computedRevision, setComputedRevision] = useState(0);
  const listsRef = useRef<Watchlist[] | null>(null);

  const apply = useCallback((next: Watchlist[]) => {
    listsRef.current = next;
    setLists(next);
  }, []);

  const refresh = useCallback(async (options?: { computed?: boolean }) => {
    const computed = options?.computed !== false;
    setLoading(true);
    if (computed) setComputedLoading(true);
    try {
      const [nextLists, annotationPayload] = await Promise.all([
        getWatchlists({ computed }),
        getChartAnnotations().catch(() => null),
      ]);
      const hadComputed = (listsRef.current ?? []).some(isComputedList);
      apply(nextLists);
      if (computed && !hadComputed && nextLists.some(isComputedList)) {
        setComputedRevision((value) => value + 1);
      }
      if (annotationPayload) {
        setAnnotations(annotationPayload.annotations ?? []);
      }
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoading(false);
      if (computed) setComputedLoading(false);
    }
  }, [apply]);

  const refreshAnnotations = useCallback(async () => {
    try {
      const payload = await getChartAnnotations();
      setAnnotations(payload.annotations ?? []);
    } catch {
      /* keep the last annotations visible */
    }
  }, []);

  const annotationsBySymbol = useMemo(() => {
    const grouped: Record<string, ChartAnnotation[]> = {};
    for (const annotation of annotations) {
      const symbol = String(annotation.symbol || '').trim().toUpperCase();
      if (!symbol) continue;
      (grouped[symbol] ??= []).push(annotation);
    }
    for (const items of Object.values(grouped)) {
      items.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    }
    return grouped;
  }, [annotations]);

  const annotationsFor = useCallback(
    (symbol: string) => annotationsBySymbol[symbol.trim().toUpperCase()]
      ?? EMPTY_ANNOTATIONS,
    [annotationsBySymbol],
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    void (async () => {
      // Stored lists paint immediately; the automatic lists (snapshot build,
      // leaders, LTF, Sugar) follow once the first render is on screen.
      await refresh({ computed: false });
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void refresh();
      }, COMPUTED_DELAY_MS);
    })();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshAnnotations();
    }, 60000);
    return () => window.clearInterval(timer);
  }, [refreshAnnotations]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const type = event.data?.type;
      if (type === 'refresh-data') {
        // The App handles Industries/Themes; only the Watchlists view owns
        // its own reload acknowledgement.
        if (new URLSearchParams(window.location.search).get('view') !== 'watchlists') return;
        const requestId = event.data?.requestId;
        void Promise.all([refresh(), refreshAnnotations()]).then(
          () => {
            setRefreshRevision((value) => value + 1);
            if (requestId) {
              window.parent.postMessage(
                { type: 'refresh-ack', requestId, ok: true }, event.origin);
            }
          },
          (err: unknown) => {
            if (requestId) {
              window.parent.postMessage({
                type: 'refresh-ack',
                requestId,
                ok: false,
                error: (err as Error)?.message || 'watchlists reload failed',
              }, event.origin);
            }
          },
        );
        return;
      }
      if (type === 'refresh-leaders') {
        void refresh().then(() => setRefreshRevision((value) => value + 1));
        return;
      }
      if (type !== 'refresh-watchlists') return;
      void refresh();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [refresh, refreshAnnotations]);

  const run = useCallback(async (request: Promise<Watchlist[]>) => {
    try {
      apply(await request);
      setError(null);
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    }
  }, [apply]);

  const toggle = useCallback(async (symbol: string, slot: number): Promise<boolean> => {
    const current = listsRef.current;
    if (!current) return false;
    const clean = symbol.trim().toUpperCase();
    const writable = current.filter((list) => !list.readOnly && !list.system);
    const slots = writable
      .filter((list) => list.symbols.includes(clean))
      .map((list) => list.slot);
    const next = slots.includes(slot)
      ? slots.filter((value) => value !== slot)
      : [...slots, slot];
    const previous = current;
    apply(current.map((list) => {
      if (list.readOnly || list.system) return list;
      const has = list.symbols.includes(clean);
      const should = next.includes(list.slot);
      if (has === should) return list;
      return {
        ...list,
        symbols: should
          ? [...list.symbols, clean]
          : list.symbols.filter((value) => value !== clean),
      };
    }));
    try {
      apply(await setWatchlistMemberships(clean, next));
      setError(null);
      return true;
    } catch (err) {
      apply(previous);
      setError(message(err));
      return false;
    }
  }, [apply]);

  const create = useCallback((name: string) => run(createWatchlist(name)), [run]);
  const rename = useCallback((slot: number, name: string) => (
    run(renameWatchlist(slot, name))
  ), [run]);
  const remove = useCallback((slot: number) => run(deleteWatchlist(slot)), [run]);
  const clear = useCallback((slot: number) => run(clearWatchlist(slot)), [run]);
  const bulk = useCallback((
    symbols: string[], add: number[], removeSlots: number[],
  ) => run(bulkWatchlistMemberships(symbols, add, removeSlots)), [run]);

  const value: WatchlistsContextValue = {
    lists,
    error,
    loading,
    computedLoading,
    refreshRevision,
    computedRevision,
    refresh,
    clearError: () => setError(null),
    toggle,
    create,
    rename,
    remove,
    clear,
    bulk,
    annotationsFor,
    refreshAnnotations,
  };

  return (
    <WatchlistsContext.Provider value={value}>
      {children}
    </WatchlistsContext.Provider>
  );
}

export function useWatchlists(): WatchlistsContextValue {
  const value = useContext(WatchlistsContext);
  if (!value) throw new Error('useWatchlists must be used inside WatchlistsProvider');
  return value;
}
