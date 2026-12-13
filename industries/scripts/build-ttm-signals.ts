/**
 * Computes only the latest TTM squeeze state per symbol from the viewer's
 * cached intraday bars. The Stocks ROC "recently strong" table uses this small
 * artifact for its optional SQZ-active filter.
 *
 * The bars live in `<repo>/viewer/cache/ohlcv/massive/<SYM>-<interval>.json`
 * and the state file is written to
 * `<repo>/viewer/cache/intraday-ttm/<interval>.json`.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.ts';
import { ttmSqueeze } from '../src/shared/ttm-squeeze.ts';
import { intradayCacheSuffix, mapIntradayBars } from './build-intraday-signals.ts';

const INTERVALS = new Set(['5m', '15m', '30m', '1h', '2h', '195m']);
/** Bumped when the artifact shape changes so the viewer rebuilds it. */
export const TTM_STATE_VERSION = 3;

interface CachedCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface TtmSignal {
  active: boolean;
  squeeze: number | null;
  lastBar: string | null;
  lastSession: string | null;
}

export async function buildTtmSignals(interval: string): Promise<{
  count: number;
  asOf: string | null;
  interval: string;
}> {
  if (!INTERVALS.has(interval)) {
    throw new Error(`unknown intraday interval: ${interval}`);
  }
  const barsDir = path.resolve(ROOT, '..', 'viewer', 'cache', 'ohlcv', 'massive');
  const outDir = path.resolve(ROOT, '..', 'viewer', 'cache', 'intraday-ttm');
  const suffix = intradayCacheSuffix(interval);
  const names = (await readdir(barsDir).catch(() => [] as string[]))
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length));
  const signals: Record<string, TtmSignal> = {};
  let asOf: string | null = null;
  const concurrency = 16;

  for (let index = 0; index < names.length; index += concurrency) {
    const batch = names.slice(index, index + concurrency);
    const results = await Promise.all(batch.map(async (symbol) => {
      const file = path.join(barsDir, `${symbol}${suffix}`);
      if (!existsSync(file)) return null;
      try {
        const cached = JSON.parse(
          await readFile(file, 'utf8'),
        ) as { candles?: CachedCandle[] };
        const bars = mapIntradayBars(cached.candles ?? []);
        if (bars.length < 2) return null;
        const closes = bars.map((bar) => bar.c);
        const highs = bars.map((bar) => bar.h);
        const lows = bars.map((bar) => bar.l);
        const last = ttmSqueeze(closes, highs, lows).at(-1);
        if (!last) return null;
        const lastBar = bars[bars.length - 1]?.d ?? null;
        return [symbol, {
          active: last.active === true,
          squeeze: typeof last.squeeze === 'number' ? last.squeeze : null,
          lastBar,
          lastSession: lastBar ? String(lastBar).slice(0, 10) : null,
        }, lastBar] as const;
      } catch {
        return null;
      }
    }));
    for (const entry of results) {
      if (!entry) continue;
      signals[entry[0]] = entry[1];
      if (entry[2] && (!asOf || entry[2] > asOf)) asOf = entry[2];
    }
    if (index % 400 === 0) {
      process.stdout.write(
        `\r  ${interval} ttm ${Math.min(index + concurrency, names.length)}/${names.length}`);
    }
  }
  process.stdout.write('\r');
  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, `${interval}.json`),
    JSON.stringify({
      version: TTM_STATE_VERSION,
      generatedAt: new Date().toISOString(),
      interval,
      asOf,
      signals,
    }),
    'utf8',
  );
  return { count: Object.keys(signals).length, asOf, interval };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const index = args.indexOf('--interval');
  const interval = String(index >= 0 ? args[index + 1] : '').trim();
  if (!INTERVALS.has(interval)) {
    console.error('usage: build-ttm-signals --interval 5m|15m|30m|1h|2h|195m');
    process.exit(2);
  }
  const result = await buildTtmSignals(interval);
  console.log(
    `TTM states complete — ${result.count} symbols for ${result.interval}, `
    + `last bar ${result.asOf ?? 'unknown'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
