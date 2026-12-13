/**
 * Computes per-symbol indicator alert states from the viewer's cached intraday
 * bars. The screener merges these states so alert filters work on every
 * intraday timeframe the same way they do on daily and weekly screens.
 *
 * The bars live in `<repo>/viewer/cache/ohlcv/<source>/<SYM>-<interval>.json`
 * (written by the viewer's warm job). The state file is written to
 * `<repo>/viewer/cache/intraday-signals/<interval>.json`.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.ts';
import type { Bar } from '../src/shared/types.ts';
import {
  constituentSignalState,
  SIGNAL_STATE_VERSION,
  type ConstituentSignalState,
} from '../src/shared/signal-breadth.ts';

const INTERVALS = new Set(['5m', '15m', '30m', '1h', '2h', '195m']);
const CROSS_WINDOW = 10;
// Must match viewer/market.py `_INTRADAY_CACHE_VERSION`. Session-aligned 1h
// bars live in a versioned file so the old clock-hour cache is never reused.
const CACHE_VERSION: Record<string, string> = { '1h': 'session1' };

/** Cached bars filename suffix for an intraday interval. */
export function intradayCacheSuffix(interval: string): string {
  const version = CACHE_VERSION[interval];
  return `-${interval}${version ? `-${version}` : ''}.json`;
}

interface CachedCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/** Map the viewer's cached candles onto the engine's Bar shape. */
export function mapIntradayBars(candles: CachedCandle[]): Bar[] {
  return candles
    .filter((candle) => candle && typeof candle.time === 'string')
    .map((candle) => ({
      d: candle.time,
      o: candle.open,
      h: candle.high,
      l: candle.low,
      c: candle.close,
      a: candle.close,
      v: candle.volume ?? 0,
    }));
}

export async function buildIntradaySignals(
  interval: string,
  symbols?: string[],
): Promise<{ count: number; asOf: string | null; interval: string }> {
  if (!INTERVALS.has(interval)) {
    throw new Error(`unknown intraday interval: ${interval}`);
  }
  const barsDir = path.resolve(ROOT, '..', 'viewer', 'cache', 'ohlcv', 'massive');
  const outDir = path.resolve(ROOT, '..', 'viewer', 'cache', 'intraday-signals');
  const suffix = intradayCacheSuffix(interval);
  const names = symbols && symbols.length
    ? symbols
    : (await readdir(barsDir).catch(() => [] as string[]))
      .filter((name) => name.endsWith(suffix))
      .map((name) => name.slice(0, -suffix.length));
  const signals: Record<string, ConstituentSignalState> = {};
  let asOf: string | null = null;
  const concurrency = 8;

  for (let index = 0; index < names.length; index += concurrency) {
    const batch = names.slice(index, index + concurrency);
    const states = await Promise.all(batch.map(async (symbol) => {
      const file = path.join(barsDir, `${symbol}${suffix}`);
      if (!existsSync(file)) return null;
      try {
        const cached = JSON.parse(await readFile(file, 'utf8')) as {
          candles?: CachedCandle[];
        };
        const bars = mapIntradayBars(cached.candles ?? []);
        const state = constituentSignalState(
          bars, CROSS_WINDOW, null, false);
        if (!state) return null;
        return [symbol, state, bars[bars.length - 1]?.d ?? null] as const;
      } catch {
        return null;
      }
    }));
    for (const entry of states) {
      if (!entry) continue;
      signals[entry[0]] = entry[1];
      if (entry[2] && (!asOf || entry[2] > asOf)) asOf = entry[2];
    }
    if (index % 400 === 0) {
      process.stdout.write(
        `\r  ${interval} alerts ${Math.min(index + concurrency, names.length)}/${names.length}`,
      );
    }
  }
  process.stdout.write('\r');
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `${interval}.json`);
  // Merge with the previous snapshot so a filtered warm does not drop states
  // for symbols that were warmed earlier at the same interval.
  let previous: Record<string, ConstituentSignalState> = {};
  let previousAsOf: string | null = null;
  let previousSkipped: string[] = [];
  try {
    const raw = JSON.parse(await readFile(outFile, 'utf8')) as {
      signals?: Record<string, ConstituentSignalState>;
      asOf?: string | null;
      skipped?: string[];
    };
    previous = raw.signals ?? {};
    previousAsOf = raw.asOf ?? null;
    previousSkipped = raw.skipped ?? [];
  } catch { /* first snapshot */ }
  const merged = { ...previous, ...signals };
  // Symbols with too little data have no state; record them so a repeat warm
  // can reuse this snapshot instead of rebuilding every time.
  const skipped = [...new Set([
    ...previousSkipped,
    ...names.filter((name) => !(name in signals)),
  ])].filter((name) => !(name in merged)).sort();
  if (!asOf || (previousAsOf && previousAsOf > asOf)) asOf = previousAsOf;
  await writeFile(
    outFile,
    JSON.stringify({
      version: SIGNAL_STATE_VERSION,
      generatedAt: new Date().toISOString(),
      interval,
      asOf,
      signals: merged,
      skipped,
    }),
    'utf8',
  );
  return { count: Object.keys(merged).length, asOf, interval };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const value = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const interval = String(value('--interval') || '').trim();
  if (!INTERVALS.has(interval)) {
    console.error('usage: build-intraday-signals --interval 5m|15m|30m|1h|2h|195m [--symbols-file path]');
    process.exit(2);
  }
  let symbols: string[] | undefined;
  const symbolsFile = value('--symbols-file');
  if (symbolsFile) {
    symbols = JSON.parse(await readFile(symbolsFile, 'utf8')) as string[];
  }
  const result = await buildIntradaySignals(interval, symbols);
  console.log(
    `Intraday alerts complete — ${result.count} symbols for ${interval}, last bar ${result.asOf ?? 'unknown'}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
