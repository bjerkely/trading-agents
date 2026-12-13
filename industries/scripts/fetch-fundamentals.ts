/**
 * Market-cap snapshot from Nasdaq's public screener API.
 *
 * One request covers every US-listed stock (~7k rows), so this is much cheaper
 * than scraping a quote page per symbol. The cache is refreshed once per UTC
 * day unless `--force` is passed.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  DATA_DIR,
  FUNDAMENTALS_PATH,
  USER_AGENT,
  WATCHLIST_PATH,
} from './paths.ts';
import type { Watchlist } from '../src/shared/types.ts';

const SCREENER_URL =
  'https://api.nasdaq.com/api/screener/stocks' +
  '?tableonly=true&limit=10000&offset=0&download=true';

export interface FundamentalsFile {
  fetchedAt: string;
  source: string;
  marketCaps: Record<string, number>;
}

export interface FetchFundamentalsOptions {
  force?: boolean;
  quiet?: boolean;
}

const run = promisify(execFile);

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Node's fetch can time out against Nasdaq's Akamai edge on some networks
 * (curl succeeds); use curl as a fallible second path.
 */
async function downloadScreener(): Promise<string> {
  try {
    const res = await fetch(SCREENER_URL, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return await res.text();
  } catch (err) {
    try {
      const { stdout } = await run(
        'curl',
        [
          '-sS',
          '--max-time',
          '60',
          '-A',
          USER_AGENT,
          '-H',
          'Accept: application/json, text/plain, */*',
          SCREENER_URL,
        ],
        { maxBuffer: 20 * 1024 * 1024 },
      );
      return stdout;
    } catch (curlErr) {
      throw new Error(
        `Nasdaq screener failed: ${(err as Error).message}; ` +
          `curl fallback: ${(curlErr as Error).message}`,
      );
    }
  }
}

export async function fetchFundamentals(
  options: FetchFundamentalsOptions = {},
): Promise<FundamentalsFile> {
  const { force = false, quiet = false } = options;
  const log = quiet ? () => {} : console.log.bind(console);

  if (!existsSync(WATCHLIST_PATH)) {
    throw new Error(`Missing ${WATCHLIST_PATH}. Run: npm run build:watchlist`);
  }
  const watchlist = JSON.parse(await readFile(WATCHLIST_PATH, 'utf8')) as Watchlist;
  const symbols = new Set(
    watchlist.sections.flatMap((section) => section.tickers),
  );

  if (!force && existsSync(FUNDAMENTALS_PATH)) {
    try {
      const cached = JSON.parse(
        await readFile(FUNDAMENTALS_PATH, 'utf8'),
      ) as FundamentalsFile;
      if (cached.fetchedAt?.slice(0, 10) === today()) {
        log(`[fundamentals] cached ${Object.keys(cached.marketCaps).length} caps`);
        return cached;
      }
    } catch {
      // fall through and refetch
    }
  }

  const body = await downloadScreener();
  let payload: {
    data?: { rows?: Array<{ symbol?: string; marketCap?: string }> };
  };
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error('Nasdaq screener returned non-JSON');
  }
  const rows = payload.data?.rows ?? [];
  const marketCaps: Record<string, number> = {};

  for (const row of rows) {
    const symbol = String(row.symbol ?? '').toUpperCase();
    if (!symbols.has(symbol)) continue;
    const raw = String(row.marketCap ?? '').replace(/,/g, '').trim();
    if (!raw || raw === 'N/A') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) marketCaps[symbol] = value;
  }

  const file: FundamentalsFile = {
    fetchedAt: new Date().toISOString(),
    source: 'nasdaq-screener',
    marketCaps,
  };
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(FUNDAMENTALS_PATH, `${JSON.stringify(file, null, 2)}\n`);
  log(`[fundamentals] ${Object.keys(marketCaps).length}/${symbols.size} market caps`);
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fetchFundamentals({ force: process.argv.includes('--force') }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
