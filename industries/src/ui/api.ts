import type {
  IndexDetail,
  IndexesResponse,
  SymbolBarsResponse,
} from '../shared/types.ts';

export interface RefreshStatus {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  done: number;
  total: number;
  error: string | null;
}

export interface DataFreshness {
  latestSession: string | null;
  latestFetchedAt: string | null;
  latestGeneratedAt: string | null;
  sources?: Record<string, {
    asOf?: string | null;
    generatedAt?: string | null;
    fetchedAt?: string | null;
  }>;
}

/** Market-data freshness is served by the viewer, not the industries API. */
export async function getDataFreshness(): Promise<DataFreshness> {
  const res = await fetch('/api/data-freshness');
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as DataFreshness;
}

const API = '/api/industries';

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + url, init);
  if (!res.ok && res.status !== 202) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export const getIndexes = (dataset?: 'industries' | 'themes') => json<IndexesResponse>(
  `/indexes${dataset ? `?dataset=${dataset}` : ''}`,
);
export const getIndex = (id: string) => json<IndexDetail>(`/index/${encodeURIComponent(id)}`);
export const startRefresh = () => json<RefreshStatus>('/refresh', { method: 'POST' });
export const getRefreshStatus = () => json<RefreshStatus>('/refresh/status');

/** Per-user watchlists are served by the viewer at /api/watchlists. */
export interface LeaderSource {
  /** Parent index ticker (e.g. T-SEMI). */
  index: string;
  name: string;
  dataset: 'industries' | 'themes';
  /** Index Relative Timing Core value at the last refresh. */
  rt: number;
  /** 1 or 2: position within the parent index. */
  rank: number;
}

export interface Watchlist {
  /** Stable identity: "<owner-workspace>:<slot>" (slots can collide). */
  key: string;
  /** Workspace that owns the list. */
  owner: string;
  /** True for a list shared with this account by an admin. */
  shared: boolean;
  /** Shared and computed lists cannot be edited. */
  readOnly: boolean;
  slot: number;
  name: string;
  color: string;
  deletable: boolean;
  /** Computed read-only list (e.g. Tracked). */
  system?: boolean;
  /** Computed-list section: Finviz CSV imports get their own sidebar group. */
  group?: 'finviz';
  /** "screen" for lists created by the Screener's Add to screen list. */
  source?: 'user' | 'screen';
  symbols: string[];
  /** Screen as-of date for each symbol added via Add to screen list. */
  addedOn?: Record<string, string>;
  notes?: Record<string, string>;
  notesAt?: Record<string, string>;
  /** Parent index/theme metadata for computed lists such as RT_leaders. */
  sources?: Record<string, LeaderSource>;
  /** Active Global filter formula applied to a computed list. */
  globalFilter?: string | null;
  /** RS rank and value for the computed RS_leaders list. */
  rs?: Record<string, { rank: number; value: number }>;
  /** Parent index name for the computed M_leaders list. */
  indexNames?: Record<string, {
    name: string;
    ticker: string;
    rt: number | null;
    dataset: string;
  }>;
  asOf?: string | null;
}

interface WatchlistsResponse {
  watchlists: Watchlist[];
}

export async function getWatchlists(
  opts: { computed?: boolean } = {},
): Promise<Watchlist[]> {
  const url = opts.computed === false
    ? '/api/watchlists?scope=stored'
    : '/api/watchlists';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`watchlists: ${res.status}`);
  const body = (await res.json()) as WatchlistsResponse;
  return body.watchlists ?? [];
}

export async function setWatchlistMemberships(
  symbol: string,
  slots: number[],
): Promise<Watchlist[]> {
  return postWatchlists({ action: 'memberships', symbol, slots });
}

async function postWatchlists(body: Record<string, unknown>): Promise<Watchlist[]> {
  const res = await fetch('/api/watchlists', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (await res.json().catch(() => ({}))) as Partial<WatchlistsResponse> & {
    error?: string;
  };
  if (!res.ok) throw new Error(payload.error ?? `watchlists: ${res.status}`);
  return payload.watchlists ?? [];
}

export const createWatchlist = (name: string) => postWatchlists({ action: 'create', name });
export const renameWatchlist = (slot: number, name: string) =>
  postWatchlists({ action: 'rename', slot, name });
export const deleteWatchlist = (slot: number) =>
  postWatchlists({ action: 'delete', slot });
export const clearWatchlist = (slot: number) =>
  postWatchlists({ action: 'clear', slot });

export const bulkWatchlistMemberships = (
  symbols: string[],
  add: number[],
  remove: number[],
) => postWatchlists({ action: 'bulk', symbols, add, remove });

/* --------------------------------------------------- fundamental scans */

export interface FundamentalTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
}

export interface FundamentalCompany {
  symbol: string;
  company: string;
  summary: string;
  sector: string;
  industry: string;
  theme: string;
  tam: string;
  growthPhase: string;
  age: string;
  sentiment: string;
  dataQuality: string;
}

export interface FundamentalRisks {
  oneYear: string;
  threeYear: string;
  fiveYear: string;
  dilution: string;
}

export interface FundamentalResult {
  asOf: string;
  model: string;
  promptVersion: string;
  promptHash: string;
  rankingPromptVersion?: string;
  rankingPromptHash?: string;
  companies: FundamentalCompany[];
  tables: Record<string, FundamentalTable>;
  risks: FundamentalRisks;
  rankingRationale: string;
  dataGaps: string[];
  disclaimer: string;
  rawOutput?: string;
  catalysts?: Array<Record<string, unknown>>;
  sources?: Array<{ name?: string; url?: string }>;
  batches?: Array<{
    index: number;
    symbols: string[];
    model?: string;
    ranking?: FundamentalTable;
  }>;
}

export interface FundamentalProgress {
  stage?: string;
  percent?: number;
  message?: string;
  error?: string;
}

export interface FundamentalScan {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  asOf: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  owner?: string;
  symbols: string[];
  model: string;
  promptHash: string;
  promptVersion: string;
  tokensIn: number;
  tokensOut: number;
  error: string | null;
  result: FundamentalResult | null;
  progress: FundamentalProgress | null;
  rawOutput?: string | null;
  active?: boolean;
}

export interface FundamentalMeta {
  model: string;
  fallback: string | null;
  label: string;
  promptVersion: string;
  promptHash: string;
  rankingPromptVersion?: string;
  cap: number;
}

interface FundamentalResponse {
  scan: FundamentalScan | null;
  meta: FundamentalMeta;
}

async function viewerJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

export interface FundamentalRank {
  symbol: string;
  rank: number;
}

export interface FundamentalRanks {
  status: 'none' | 'queued' | 'running' | 'done' | 'failed' | string;
  asOf: string | null;
  updatedAt: number | null;
  ranks: FundamentalRank[];
}

export const getFundamentalRanks = () => viewerJson<FundamentalRanks>(
  '/api/fundamental/catalyst/ranks',
);

export interface ChartAnnotation {
  id: string | number;
  symbol: string;
  kind: 'note' | 'catalyst' | 'drawing' | string;
  date: string;
  text: string;
  source?: string;
  url?: string;
  payload?: Record<string, unknown>;
}

export interface ChartAnnotationsResponse {
  annotations: ChartAnnotation[];
}

export const getChartAnnotations = () => viewerJson<ChartAnnotationsResponse>(
  '/api/annotations',
);

export const getLatestFundamentalScan = () => viewerJson<FundamentalResponse>(
  '/api/fundamental/catalyst/latest',
);

export const getFundamentalScan = (id: number) => viewerJson<FundamentalResponse>(
  `/api/fundamental/catalyst/scan/${id}`,
);

export const startFundamentalScan = (asOf?: string) => viewerJson<FundamentalResponse>(
  '/api/fundamental/catalyst/scan',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(asOf ? { as_of: asOf } : {}),
  },
);

const SYMBOL_CACHE_MAX = 128;
/** Match the browser's typical per-host connection limit. */
const SYMBOL_FETCH_CONCURRENCY = 6;
const symbolBarsCache = new Map<string, SymbolBarsResponse>();
const symbolBarsInflight = new Map<string, Promise<SymbolBarsResponse>>();
const symbolFetchQueue: Array<() => void> = [];
let symbolFetchActive = 0;
let symbolBarsGeneration = 0;

function enqueueSymbolFetch<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      symbolFetchActive += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          symbolFetchActive -= 1;
          const next = symbolFetchQueue.shift();
          if (next) next();
        });
    };
    if (symbolFetchActive < SYMBOL_FETCH_CONCURRENCY) run();
    else symbolFetchQueue.push(run);
  });
}

/** Drop per-symbol OHLCV caches after a market-data refresh. */
export function clearSymbolBarsCache(): void {
  symbolBarsGeneration += 1;
  symbolBarsCache.clear();
  symbolBarsInflight.clear();
}

/**
 * Per-symbol OHLCV, fetched on demand and kept for the session. The cap
 * keeps a long hover session from retaining every constituent in the table.
 */
export function getSymbolBars(symbol: string): Promise<SymbolBarsResponse> {
  const key = symbol.trim().toUpperCase();
  const cached = symbolBarsCache.get(key);
  if (cached) {
    // refresh LRU position
    symbolBarsCache.delete(key);
    symbolBarsCache.set(key, cached);
    return Promise.resolve(cached);
  }
  const pending = symbolBarsInflight.get(key);
  if (pending) return pending;

  const generation = symbolBarsGeneration;
  const request = enqueueSymbolFetch(() => json<SymbolBarsResponse>(
    `/symbol/${encodeURIComponent(key)}`,
  ))
    .then((payload) => {
      // Ignore a response that was already in flight when the market data
      // refresh invalidated the cache.
      if (generation === symbolBarsGeneration) {
        symbolBarsCache.set(key, payload);
        while (symbolBarsCache.size > SYMBOL_CACHE_MAX) {
          const oldest = symbolBarsCache.keys().next().value;
          if (oldest === undefined) break;
          symbolBarsCache.delete(oldest);
        }
      }
      return payload;
    })
    .finally(() => {
      if (symbolBarsInflight.get(key) === request) {
        symbolBarsInflight.delete(key);
      }
    });
  symbolBarsInflight.set(key, request);
  return request;
}
