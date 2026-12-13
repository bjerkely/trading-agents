/**
 * Computes per-symbol indicator alert states from the cached daily bars and
 * writes data/constituent-signals.json. The screener merges these states into
 * its universe so saved screens can filter on the supported alerts.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BARS_DIR, SIGNALS_PATH, WATCHLIST_PATH } from './paths.ts';
import type { Bar, CompactBar, Watchlist } from '../src/shared/types.ts';
import { expandBar } from '../src/shared/index-engine.ts';
import {
  constituentSignalState,
  SIGNAL_STATE_VERSION,
  type ConstituentSignalState,
} from '../src/shared/signal-breadth.ts';

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

export async function buildSignals(): Promise<{ count: number; asOf: string | null }> {
  const watchlist = await readJson<Watchlist>(WATCHLIST_PATH);
  const symbols = [...new Set(watchlist.sections.flatMap((section) => section.tickers))].sort();
  const signals: Record<string, ConstituentSignalState> = {};
  let asOf: string | null = null;
  const concurrency = 8;

  for (let index = 0; index < symbols.length; index += concurrency) {
    const batch = symbols.slice(index, index + concurrency);
    const states = await Promise.all(batch.map(async (symbol) => {
      const file = path.join(BARS_DIR, `${symbol}.json`);
      if (!existsSync(file)) return null;
      const cached = await readJson<{ bars: CompactBar[]; weekly?: CompactBar[] }>(file);
      const bars: Bar[] = cached.bars.map(expandBar);
      const weeklyBars: Bar[] = (cached.weekly ?? []).map(expandBar);
      const state = constituentSignalState(bars, 10, weeklyBars);
      if (!state) return null;
      return [symbol, state, bars[bars.length - 1]?.d ?? null] as const;
    }));
    for (const entry of states) {
      if (!entry) continue;
      signals[entry[0]] = entry[1];
      if (entry[2] && (!asOf || entry[2] > asOf)) asOf = entry[2];
    }
    if (index % 400 === 0) {
      process.stdout.write(`\r  signals ${Math.min(index + concurrency, symbols.length)}/${symbols.length}`);
    }
  }
  process.stdout.write('\r');
  await mkdir(path.dirname(SIGNALS_PATH), { recursive: true });
  await writeFile(
    SIGNALS_PATH,
    JSON.stringify({
      version: SIGNAL_STATE_VERSION,
      generatedAt: new Date().toISOString(),
      asOf,
      signals,
    }),
    'utf8',
  );
  return { count: Object.keys(signals).length, asOf };
}

async function main(): Promise<void> {
  const result = await buildSignals();
  console.log(`Signals complete — ${result.count} symbols, last bar ${result.asOf ?? 'unknown'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
