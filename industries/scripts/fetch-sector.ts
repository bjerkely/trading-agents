/**
 * Fetch one sector's bars (+ SPY benchmark + fundamentals) and rebuild the
 * snapshot. Usage:
 *
 *   npm run fetch:sector -- Healthcare
 *   npm run fetch:sector -- Financials --force
 *
 * Raw bars/fundamentals live in the shared cache (INDUSTRIES_CACHE_DIR or
 * ~/.cache/industries-dashboard), not in the repository.
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { BENCHMARK, WATCHLIST_PATH } from './paths.ts';
import { fetchPrices } from './fetch-prices.ts';
import { fetchFundamentals } from './fetch-fundamentals.ts';
import { buildIndexes } from './build-indexes.ts';
import type { Watchlist } from '../src/shared/types.ts';

export interface FetchSectorOptions {
  force?: boolean;
}

export async function fetchSector(
  name: string,
  options: FetchSectorOptions = {},
): Promise<{ sector: string; symbols: number; indexes: number; failed: string[] }> {
  const watchlist = JSON.parse(await readFile(WATCHLIST_PATH, 'utf8')) as Watchlist;
  const sector = watchlist.sectors.find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  if (!sector) {
    throw new Error(
      `Unknown sector "${name}". Available: ${watchlist.sectors.join(', ')}`,
    );
  }

  const symbols = [
    ...new Set(
      watchlist.sections
        .filter((section) => section.sector === sector)
        .flatMap((section) => section.tickers),
    ),
  ];
  if (!symbols.length) throw new Error(`Sector "${sector}" has no symbols`);

  console.log(`[sector] ${sector}: ${symbols.length} symbols + ${BENCHMARK}`);
  const fetch = await fetchPrices({
    force: options.force,
    symbols: [...symbols, BENCHMARK],
  });
  if (fetch.failed.length) {
    console.warn(`[sector] ${fetch.failed.length} failed: ${fetch.failed.join(', ')}`);
  }

  try {
    await fetchFundamentals({ force: options.force, quiet: true });
  } catch (err) {
    console.warn(`[fundamentals] ${(err as Error).message}`);
  }

  const { details } = await buildIndexes();
  const indexes = details.filter((detail) => detail.sector === sector).length;
  console.log(
    `[sector] ${sector}: ${indexes} indexes built, ` +
      `${fetch.succeeded} fetched, ${fetch.skipped} cached, ${fetch.failed.length} failed`,
  );
  return { sector, symbols: symbols.length, indexes, failed: fetch.failed };
}

async function main(): Promise<void> {
  const name = process.argv.slice(2).find((arg) => !arg.startsWith('-'));
  if (!name) {
    console.error(
      'usage: npm run fetch:sector -- <Sector> [--force]\n' +
        '       sectors: see data/watchlist.json',
    );
    process.exit(1);
  }
  await fetchSector(name, { force: process.argv.includes('--force') });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
