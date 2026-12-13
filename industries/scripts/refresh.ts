/**
 * One-shot pipeline: parse watchlist -> fetch missing bars -> build indexes.
 * Used by `npm run refresh` and by POST /api/refresh.
 */
import { fetchPrices, type FetchOptions } from './fetch-prices.ts';
import { fetchFundamentals } from './fetch-fundamentals.ts';
import { buildIndexes } from './build-indexes.ts';
import { buildSignals } from './build-signals.ts';
import { parseWatchlist } from './parse-watchlist.ts';
import { pathToFileURL } from 'node:url';
import type { RefreshResult } from '../src/shared/types.ts';

export interface RefreshOptions extends FetchOptions {
  skipParse?: boolean;
}

export async function runRefresh(options: RefreshOptions = {}): Promise<RefreshResult> {
  const started = Date.now();
  try {
    if (!options.skipParse) await parseWatchlist({ quiet: true });
    const fetch = await fetchPrices(options);
    try {
      await fetchFundamentals({ force: options.force, quiet: true });
    } catch (err) {
      // Market caps are optional; keep the previous cache and continue.
      console.warn(`[fundamentals] ${(err as Error).message}`);
    }
    const { meta } = await buildIndexes();
    await buildSignals();
    return {
      ok: fetch.failed.length === 0 && fetch.stale.length === 0,
      fetch,
      lastDate: meta.lastDate,
      indexes: meta.indexes.length,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      fetch: null,
      lastDate: null,
      indexes: 0,
      durationMs: Date.now() - started,
      error: (err as Error).message,
    };
  }
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const res = await runRefresh({
    force,
    recheckInactive: process.argv.includes('--recheck-inactive'),
    onProgress: (done, total) => {
      if (done % 25 === 0 || done === total) process.stdout.write(`\r  fetching ${done}/${total}`);
    },
  });
  process.stdout.write('\r');
  if (res.error) {
    console.error(`Refresh failed: ${res.error}`);
    process.exit(1);
  }
  console.log(
    `Refresh complete in ${(res.durationMs / 1000).toFixed(1)}s — ${res.indexes} indexes, last bar ${res.lastDate}`,
  );
  if (res.fetch?.failed.length) {
    console.warn(`  ${res.fetch.failed.length} symbol(s) failed: ${res.fetch.failed.join(', ')}`);
    // A few delisted/changed tickers should not turn a completed refresh into
    // a failed run. Use --strict when a caller wants a non-zero exit code.
    if (process.argv.includes('--strict')) process.exitCode = 1;
  }
  if (res.fetch?.stale.length) {
    console.warn(`  ${res.fetch.stale.length} symbol(s) still stale`
      + ` (expected ${res.fetch.expectedDate ?? 'unknown'}): `
      + res.fetch.stale.join(', '));
    if (process.argv.includes('--strict')) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
