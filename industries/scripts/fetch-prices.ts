/**
 * Daily bar fetcher with an on-disk cache.
 *
 * Provider selected in Admin/System: Massive (default), StockAnalysis with
 * Nasdaq fallback, Nasdaq, or Yahoo. Only StockAnalysis uses quote repairs.
 *
 * Provider-isolated cache (see paths.ts). A symbol is skipped when its payload
 * was fetched on the current UTC calendar day, so `npm run refresh` is cheap.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BARS_DIR,
  BENCHMARK,
  DATA_DIR,
  SNAPSHOT_DIR,
  MARKET_SOURCE,
  FETCH_REPORT_PATH,
  INCEPTION_DATE,
  PROVIDER_DIR,
  RANGE,
  USER_AGENT,
  WATCHLIST_PATH,
} from './paths.ts';
import type { Bar, CompactBar, FetchReport, Watchlist } from '../src/shared/types.ts';
import { fetchMassiveBars, fetchYahooBars, MassiveAccessError } from './market-providers.ts';

interface CacheFile {
  symbol: string;
  provider: string;
  fetchedAt: string;
  /** Invalidates caches written for a different range/inception. */
  version: string;
  bars: CompactBar[];
  /** Weekly bars aggregated from the full provider payload. */
  weekly?: CompactBar[];
}

const CACHE_VERSION = `${RANGE}:${INCEPTION_DATE}:weekly`;

/** Confirmed-dead symbols are not re-tested for this many days. */
const INACTIVE_COOLDOWN_DAYS = 7;
const INACTIVE_PATH = path.join(PROVIDER_DIR, 'inactive.json');

export interface InactiveEntry {
  /** When the symbol failed permanently. */
  at: string;
  reason: string;
}

export type InactiveMap = Record<string, InactiveEntry>;

/** A provider error that retrying cannot fix (delisted/empty/4xx). */
export class PermanentFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentFetchError';
  }
}

const PERMANENT_PATTERNS = [
  /insufficient (bars|history)/i,
  /empty payload/i,
  /not found/i,
  /invalid (ticker|symbol)/i,
  /HTTP 4(?!01|03|29)\d\d/,
];

export function isPermanentError(err: unknown): boolean {
  if (err instanceof PermanentFetchError) return true;
  if (err instanceof MassiveAccessError) return false;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return PERMANENT_PATTERNS.some((pattern) => pattern.test(message));
}

/** Whether an inactive entry is still inside its re-test cooldown. */
export function inactiveStillCooling(
  entry: InactiveEntry | undefined,
  now: Date,
  days = INACTIVE_COOLDOWN_DAYS,
): boolean {
  if (!entry?.at) return false;
  const at = Date.parse(entry.at);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at < days * 86_400_000;
}

async function readInactive(): Promise<InactiveMap> {
  if (!existsSync(INACTIVE_PATH)) return {};
  try {
    return JSON.parse(await readFile(INACTIVE_PATH, 'utf8')) as InactiveMap;
  } catch {
    return {};
  }
}

async function writeInactive(registry: InactiveMap): Promise<void> {
  try {
    await mkdir(path.dirname(INACTIVE_PATH), { recursive: true });
    await writeFile(INACTIVE_PATH, `${JSON.stringify(registry, null, 2)}\n`);
  } catch {
    /* the registry is advisory; never fail a refresh over it */
  }
}

interface Provider {
  name: string;
  fetch(symbol: string): Promise<Bar[]>;
}

/** Latest-session OHLCV from the quote endpoint. */
export interface PriceQuote {
  d: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

const TIMEOUT_MS = 20_000;

function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json,text/plain,*/*',
      Referer: 'https://stockanalysis.com/',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

const stockanalysis: Provider = {
  name: 'stockanalysis',
  async fetch(symbol) {
    const url = `https://stockanalysis.com/api/symbol/s/${encodeURIComponent(symbol)}/history?range=${RANGE}&period=Daily`;
    const payload = (await getJson(url)) as {
      status?: number;
      data?: Array<{ t: string; o: number; h: number; l: number; c: number; a?: number; v?: number }>;
    };
    const rows = payload.data ?? [];
    if (!rows.length) throw new Error('empty payload');
    const bars: Bar[] = rows
      .map((r) => ({
        d: r.t,
        o: Number(r.o),
        h: Number(r.h),
        l: Number(r.l),
        c: Number(r.c),
        a: Number(r.a ?? r.c),
        v: Number(r.v ?? 0),
      }))
      .filter((b) => b.d && [b.o, b.h, b.l, b.c, b.a].every((n) => Number.isFinite(n) && n > 0))
      .sort((x, y) => (x.d < y.d ? -1 : 1));
    if (bars.length < 2) throw new Error('insufficient bars');
    return bars;
  },
};

export function parseStockanalysisQuote(payload: unknown): PriceQuote | null {
  const quote = (payload as {
    data?: {
      td?: string;
      o?: number | string;
      h?: number | string;
      l?: number | string;
      p?: number | string;
      cl?: number | string;
      v?: number | string;
    };
  })?.data;
  if (!quote || typeof quote.td !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(quote.td)) return null;
  const o = Number(quote.o);
  const h = Number(quote.h);
  const l = Number(quote.l);
  const c = Number(quote.p ?? quote.cl);
  const v = Number(quote.v ?? 0);
  if (![o, h, l, c].every((value) => Number.isFinite(value) && value > 0)) {
    return null;
  }
  if (!Number.isFinite(v) || v < 0 || h < l) return null;
  if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) return null;
  return { d: quote.td, o, h, l, c, v };
}

async function fetchStockanalysisQuote(symbol: string): Promise<PriceQuote | null> {
  const url = `https://stockanalysis.com/api/quotes/s/${encodeURIComponent(symbol)}`;
  return parseStockanalysisQuote(await getJson(url));
}

/**
 * Fold a latest-session quote into the cached daily bars. A newer quote is
 * appended; a same-session quote refreshes the last bar in place.
 */
export function mergeQuoteBar(bars: Bar[], quote: PriceQuote): Bar[] {
  if (!bars.length) return bars;
  const last = bars[bars.length - 1];
  if (quote.d < last.d) return bars;
  const factor = last.c > 0 ? last.a / last.c : 1;
  const next: Bar = {
    d: quote.d,
    o: quote.o,
    h: quote.h,
    l: quote.l,
    c: quote.c,
    a: quote.c * factor,
    v: quote.v,
  };
  if (quote.d === last.d) {
    return [...bars.slice(0, -1), next];
  }
  return [...bars, next];
}

function compactToBar([d, o, h, l, c, a, v]: CompactBar): Bar {
  return { d, o, h, l, c, a, v };
}

/** Cached symbols whose last bar is older than the expected session. */
export function symbolsBehind(
  lastBySymbol: ReadonlyMap<string, string>,
  expectedDate: string | null,
  failed: ReadonlySet<string> = new Set(),
): string[] {
  if (!expectedDate) return [];
  return [...lastBySymbol.entries()]
    .filter(([symbol, date]) => date < expectedDate && !failed.has(symbol))
    .map(([symbol]) => symbol)
    .sort();
}

async function repairSymbolQuote(
  symbol: string,
  cache: CacheFile | null,
  quote: PriceQuote,
): Promise<string | null> {
  if (!cache || cache.bars.length < 2) return null;
  const bars = cache.bars.map(compactToBar);
  const last = bars[bars.length - 1];
  const gapDays = (Date.parse(`${quote.d}T00:00:00Z`)
    - Date.parse(`${last.d}T00:00:00Z`)) / 86_400_000;
  // Do not paper over a long history gap with one quote bar.
  if (!Number.isFinite(gapDays) || gapDays < 0 || gapDays > 10) return null;
  const merged = mergeQuoteBar(bars, quote);
  if (merged === bars) return null;
  const weekly = resampleWeekly(merged);
  const payload: CacheFile = {
    ...cache,
    symbol,
    fetchedAt: new Date().toISOString(),
    version: CACHE_VERSION,
    bars: toCompact(merged),
    weekly: toCompact(weekly),
  };
  await writeFile(barPath(symbol), JSON.stringify(payload));
  return merged[merged.length - 1].d;
}

function parseMoney(raw: string | number): number {
  if (typeof raw === 'number') return raw;
  return Number(raw.replace(/[$,]/g, ''));
}

const nasdaq: Provider = {
  name: 'nasdaq',
  async fetch(symbol) {
    const from = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
    const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical?assetclass=stocks&fromdate=${from}&limit=9999`;
    const payload = (await getJson(url)) as {
      data?: { tradesTable?: { rows?: Array<Record<string, string>> } };
    };
    const rows = payload.data?.tradesTable?.rows ?? [];
    if (!rows.length) throw new Error('empty payload');
    const bars: Bar[] = rows
      .map((r) => {
        const [mm, dd, yyyy] = (r.date ?? '').split('/');
        const close = parseMoney(r.close ?? '');
        return {
          d: `${yyyy}-${mm}-${dd}`,
          o: parseMoney(r.open ?? close),
          h: parseMoney(r.high ?? close),
          l: parseMoney(r.low ?? close),
          c: close,
          a: close,
          v: parseMoney(r.volume ?? 0),
        };
      })
      .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.d) && Number.isFinite(b.c) && b.c > 0)
      .sort((x, y) => (x.d < y.d ? -1 : 1));
    if (bars.length < 2) throw new Error('insufficient bars');
    return bars;
  },
};

const PROVIDERS: Provider[] = MARKET_SOURCE === 'stockanalysis' ? [stockanalysis, nasdaq]
  : MARKET_SOURCE === 'nasdaq' ? [nasdaq]
  : MARKET_SOURCE === 'yahoo' ? [{ name: 'yahoo', fetch: fetchYahooBars }]
  : [{ name: 'massive', fetch: fetchMassiveBars }];

async function fetchWithFallback(symbol: string): Promise<{ bars: Bar[]; provider: string }> {
  const errors: string[] = [];
  let sawTransient = false;
  for (const provider of PROVIDERS) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const bars = await provider.fetch(symbol);
        return { bars, provider: provider.name };
      } catch (err) {
        if (err instanceof MassiveAccessError) throw err;
        errors.push(`${provider.name}#${attempt}: ${(err as Error).message}`);
        // Delisted/empty/4xx symbols never recover: try the next provider and
        // move on instead of burning the retry budget.
        if (isPermanentError(err)) break;
        sawTransient = true;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt + Math.random() * 250));
      }
    }
  }
  const message = errors.join(' | ');
  throw sawTransient ? new Error(message) : new PermanentFetchError(message);
}

function toCompact(bars: Bar[]): CompactBar[] {
  return bars.map((b) => [b.d, b.o, b.h, b.l, b.c, b.a, b.v] as CompactBar);
}

function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  const mondayOffset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - mondayOffset);
  return d.toISOString().slice(0, 10);
}

/** Aggregate ascending daily bars into Monday-based weekly bars. */
export function resampleWeekly(bars: Bar[]): Bar[] {
  const groups = new Map<string, Bar>();
  for (const bar of bars) {
    const key = weekStart(bar.d);
    const current = groups.get(key);
    if (!current) {
      groups.set(key, { ...bar });
      continue;
    }
    current.d = bar.d;
    current.h = Math.max(current.h, bar.h);
    current.l = Math.min(current.l, bar.l);
    current.c = bar.c;
    current.a = bar.a;
    current.v += bar.v;
  }
  return [...groups.values()];
}

/** Keep only the history the index builder needs (5Y payload -> 2Y cache). */
function trimToInception(bars: Bar[]): Bar[] {
  return bars.filter((b) => b.d >= INCEPTION_DATE);
}

function barPath(symbol: string): string {
  return path.join(BARS_DIR, `${symbol}.json`);
}

async function readCache(symbol: string): Promise<CacheFile | null> {
  const file = barPath(symbol);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, 'utf8')) as CacheFile;
  } catch {
    return null;
  }
}

export interface FetchOptions {
  force?: boolean;
  concurrency?: number;
  /** Re-test symbols inside the inactive cooldown (force does not). */
  recheckInactive?: boolean;
  /** Optional subset (used for one-off benchmark fetches). */
  symbols?: string[];
  onProgress?: (done: number, total: number) => void;
}

export async function fetchPrices(options: FetchOptions = {}): Promise<FetchReport> {
  const { force = false, concurrency = 6, recheckInactive = false,
    onProgress } = options;
  const started = Date.now();
  if (MARKET_SOURCE === 'massive' && !process.env.MASSIVE_API_KEY?.trim()) {
    throw new Error('Massive requires the MASSIVE_API_KEY environment variable.');
  }

  if (!existsSync(WATCHLIST_PATH)) {
    throw new Error(`Missing ${WATCHLIST_PATH}. Run: npm run build:watchlist`);
  }
  const watchlist = JSON.parse(await readFile(WATCHLIST_PATH, 'utf8')) as Watchlist;
  const requested = options.symbols?.length
    ? options.symbols
    : [...watchlist.sections.flatMap((s) => s.tickers), BENCHMARK];
  const symbols = [...new Set(requested)].sort();

  await mkdir(BARS_DIR, { recursive: true });
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(SNAPSHOT_DIR, { recursive: true });

  const today = isoToday();
  let succeeded = 0;
  let skipped = 0;
  let lastDate: string | null = null;
  const failed: string[] = [];
  const lastBySymbol = new Map<string, string>();
  let done = 0;

  const inactive = await readInactive();
  const inactiveNow = new Date();
  const coolingInactive = new Set<string>();
  const inactiveSkipped: string[] = [];
  let inactiveDirty = false;
  for (const symbol of symbols) {
    if (!recheckInactive && inactiveStillCooling(inactive[symbol], inactiveNow)) {
      coolingInactive.add(symbol);
    }
  }

  const queue = [...symbols];

  async function worker(): Promise<void> {
    for (;;) {
      const symbol = queue.shift();
      if (!symbol) return;
      if (coolingInactive.has(symbol)) {
        inactiveSkipped.push(symbol);
        done += 1;
        onProgress?.(done, symbols.length);
        continue;
      }
      const cached = await readCache(symbol);
      const cachedLast = cached?.bars?.at(-1)?.[0];
      if (cachedLast) lastBySymbol.set(symbol, cachedLast);
      if (
        !force &&
        cached &&
        cached.version === CACHE_VERSION &&
        cached.fetchedAt.slice(0, 10) === today &&
        cached.bars.length > 1
      ) {
        skipped += 1;
        if (cachedLast && (!lastDate || cachedLast > lastDate)) lastDate = cachedLast;
      } else {
        try {
          const { bars, provider } = await fetchWithFallback(symbol);
          const weekly = resampleWeekly(bars);
          const trimmed = trimToInception(bars);
          if (trimmed.length < 2) throw new Error(`only ${trimmed.length} bars since ${INCEPTION_DATE}`);
          const payload: CacheFile = {
            symbol,
            provider,
            fetchedAt: new Date().toISOString(),
            version: CACHE_VERSION,
            bars: toCompact(trimmed),
            weekly: toCompact(weekly),
          };
          await writeFile(barPath(symbol), JSON.stringify(payload));
          succeeded += 1;
          const last = trimmed[trimmed.length - 1].d;
          lastBySymbol.set(symbol, last);
          if (!lastDate || last > lastDate) lastDate = last;
          if (inactive[symbol]) {
            delete inactive[symbol];
            inactiveDirty = true;
          }
        } catch (err) {
          if (err instanceof MassiveAccessError) throw err;
          failed.push(symbol);
          if (isPermanentError(err)) {
            // Delisted or permanently empty symbols: stop paying for them on
            // every refresh until the cooldown or a manual recheck.
            inactive[symbol] = {
              at: new Date().toISOString(),
              reason: (err as Error).message.slice(0, 200),
            };
            inactiveDirty = true;
          }
          if (failed.length <= 5) console.warn(`  ! ${symbol}: ${(err as Error).message}`);
        }
      }
      done += 1;
      onProgress?.(done, symbols.length);
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
  if (inactiveDirty) await writeInactive(inactive);

  // The history endpoint can lag the current market session for individual
  // symbols. Use the quote endpoint to establish the expected session and
  // repair every cached series that stopped on an earlier date.
  let expectedDate: string | null = null;
  let repaired = 0;
  let benchmarkQuote: PriceQuote | null = null;
  try {
    if (MARKET_SOURCE === 'stockanalysis') benchmarkQuote = await fetchStockanalysisQuote(BENCHMARK);
    expectedDate = benchmarkQuote?.d ?? null;
  } catch (err) {
    console.warn(`  ! ${BENCHMARK} quote: ${(err as Error).message}`);
  }
  if (benchmarkQuote && symbols.includes(BENCHMARK)) {
    const repairedDate = await repairSymbolQuote(
      BENCHMARK, await readCache(BENCHMARK), benchmarkQuote);
    if (repairedDate) {
      repaired += 1;
      lastBySymbol.set(BENCHMARK, repairedDate);
      console.log(`  benchmark quote ${BENCHMARK} -> ${repairedDate}`);
    }
  }
  if (!expectedDate) {
    expectedDate = [...lastBySymbol.values()].reduce<string | null>(
      (acc, date) => (!acc || date > acc ? date : acc), null);
  }

  const failedSet = new Set(failed);
  let stale: string[] = [];
  if (expectedDate) {
    const expected = expectedDate;
    const staleQueue = symbolsBehind(
      lastBySymbol, expected,
      new Set([...failedSet, ...coolingInactive]));
    async function repairWorker(): Promise<void> {
      for (;;) {
        const symbol = staleQueue.shift();
        if (!symbol) return;
        try {
          if (MARKET_SOURCE !== 'stockanalysis') continue;
          const quote = await fetchStockanalysisQuote(symbol);
          if (!quote) continue;
          const repairedDate = await repairSymbolQuote(
            symbol, await readCache(symbol), quote);
          if (!repairedDate) continue;
          repaired += 1;
          lastBySymbol.set(symbol, repairedDate);
        } catch {
          /* keep the symbol in the stale report */
        }
      }
    }
    await Promise.all(Array.from(
      { length: Math.max(1, Math.min(concurrency, 6)) },
      () => repairWorker(),
    ));
    stale = symbolsBehind(
      lastBySymbol, expected,
      new Set([...failedSet, ...coolingInactive]));
    lastDate = [...lastBySymbol.values()].reduce<string | null>(
      (acc, date) => (!acc || date > acc ? date : acc), null);
    if (repaired) {
      console.log(`  repaired ${repaired} quote bar${repaired === 1 ? "" : "s"}`);
    }
    if (stale.length) {
      console.warn(`  still stale on ${expected}: ${stale.slice(0, 12).join(", ")}${stale.length > 12 ? "…" : ""}`);
    }
  }

  const report: FetchReport = {
    fetchedAt: new Date().toISOString(),
    requested: symbols.length,
    succeeded,
    skipped,
    failed,
    expectedDate,
    stale,
    lastDate,
    durationMs: Date.now() - started,
    inactive: inactiveSkipped,
  };
  await writeFile(FETCH_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const recheckInactive = process.argv.includes('--recheck-inactive');
  const report = await fetchPrices({
    force,
    recheckInactive,
    onProgress: (done, total) => {
      if (done % 50 === 0 || done === total) process.stdout.write(`\r  fetching ${done}/${total}`);
    },
  });
  process.stdout.write('\r');
  console.log(
    `Fetch complete in ${(report.durationMs / 1000).toFixed(1)}s — ` +
      `${report.succeeded} fetched, ${report.skipped} cached, ${report.failed.length} failed, ` +
      `${report.stale.length} stale, last bar ${report.lastDate}` +
      (report.expectedDate ? ` (expected ${report.expectedDate})` : "") +
      (report.inactive?.length
        ? `, ${report.inactive.length} inactive skipped` : ""),
  );
  if (report.failed.length) {
    console.log(`  failed: ${report.failed.join(', ')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
