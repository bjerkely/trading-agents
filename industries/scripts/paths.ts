import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveMarketSource } from './market-source.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const MARKET_SOURCE = resolveMarketSource(
  process.env.MARKET_DATA_CONFIG || path.resolve(ROOT, '..', 'data', 'market-data.json'),
  process.env.MARKET_DATA_SOURCE,
);

/**
 * Raw market data cache, shared by every branch/worktree and every viewer
 * account through the server process. Keep it outside the repository.
 */
export const CACHE_DIR = path.resolve(
  process.env.INDUSTRIES_CACHE_DIR ||
    path.join(os.homedir(), '.cache', 'industries-dashboard'),
);
export const PROVIDER_DIR = path.join(CACHE_DIR, 'providers', MARKET_SOURCE);
export const BARS_DIR = MARKET_SOURCE === 'stockanalysis'
  ? path.join(CACHE_DIR, 'bars') : path.join(PROVIDER_DIR, 'bars');
export const SNAPSHOT_DIR = MARKET_SOURCE === 'stockanalysis'
  ? DATA_DIR : path.join(PROVIDER_DIR, 'snapshots');
export const FUNDAMENTALS_PATH = path.join(CACHE_DIR, 'fundamentals.json');

export const CONFIG_DIR = path.join(ROOT, 'config');
export const CONFIG_PATH = path.join(CONFIG_DIR, 'indexes.json');
export const WATCHLIST_PATH = path.join(DATA_DIR, 'watchlist.json');
export const INDEXES_PATH = path.join(SNAPSHOT_DIR, 'index.json');
export const META_PATH = path.join(SNAPSHOT_DIR, 'meta.json');
export const FETCH_REPORT_PATH = path.join(SNAPSHOT_DIR, 'fetch-report.json');
export const SIGNALS_PATH = path.join(SNAPSHOT_DIR, 'constituent-signals.json');
export const DIST_DIR = path.join(ROOT, 'dist');

/** Market benchmark for 1-year beta (not an index constituent). */
export const BENCHMARK = 'SPY';

/** Index display base: the first trading day on/after this date, rebased to 1000.00. */
export const BASE_DATE = '2025-10-30';

/** Index inception: one year of extra history so 55/60-period averages are warm. */
export const INCEPTION_DATE = '2024-11-01';

/**
 * Provider history window. Only `1Y` and `5Y` are honoured by the upstream
 * endpoint (2Y/3Y/MAX silently fall back to 1Y), so we ask for 5Y and trim to
 * INCEPTION_DATE before caching.
 */
export const RANGE = '5Y';

/** Finviz watchlists that feed the synthetic indexes. */
export interface SectorSource {
  name: string;
  source: string;
  /** Synthetic ticker prefix, e.g. T-COMM, H-BIOT. */
  prefix: string;
  aggregateTicker: string;
  aggregateName: string;
}

export const SECTORS: SectorSource[] = [
  {
    name: 'Technology',
    source: 'finviz_Technology.txt',
    prefix: 'T',
    aggregateTicker: 'T-ALL',
    aggregateName: 'All Technology',
  },
  {
    name: 'Healthcare',
    source: 'finviz_Healthcare.txt',
    prefix: 'H',
    aggregateTicker: 'H-ALL',
    aggregateName: 'All Healthcare',
  },
  {
    name: 'Financials',
    source: 'finviz_Financials.txt',
    prefix: 'F',
    aggregateTicker: 'F-ALL',
    aggregateName: 'All Financials',
  },
  {
    name: 'Consumer Cyclical',
    source: 'finviz_Consumer_Cyclical.txt',
    prefix: 'C',
    aggregateTicker: 'C-ALL',
    aggregateName: 'All Consumer Cyclical',
  },
  {
    name: 'Communication Services',
    source: 'finviz_Communication_Services.txt',
    prefix: 'CS',
    aggregateTicker: 'CS-ALL',
    aggregateName: 'All Communication Services',
  },
  {
    name: 'Industrials',
    source: 'finviz_Industrials.txt',
    prefix: 'I',
    aggregateTicker: 'I-ALL',
    aggregateName: 'All Industrials',
  },
  {
    name: 'Basic Materials',
    source: 'finviz_Basic_Materials.txt',
    prefix: 'B',
    aggregateTicker: 'B-ALL',
    aggregateName: 'All Basic Materials',
  },
  {
    name: 'Energy',
    source: 'finviz_Energy.txt',
    prefix: 'E',
    aggregateTicker: 'E-ALL',
    aggregateName: 'All Energy',
  },
];

/** Preferred ticker per watchlist section. */
export const TICKER_FOR_SECTION: Record<string, string> = {
  // Technology
  'Communication Equipment': 'COMM',
  'Computer Hardware': 'HARD',
  'Consumer Electronics': 'CELE',
  'Electronic Components': 'COMP',
  'Electronics & Computer Distribution': 'DIST',
  'Information Technology Services': 'ITSV',
  'Scientific & Technical Instruments': 'INST',
  'Semiconductor Equipment & Materials': 'SEMQ',
  Semiconductors: 'SEMI',
  'Software - Application': 'SWAP',
  'Software - Infrastructure': 'SWIN',
  Solar: 'SOLR',
  // Healthcare
  Biotechnology: 'BIOT',
  'Diagnostics & Research': 'DIAG',
  'Drug Manufacturers - General': 'PHRM',
  'Drug Manufacturers - Specialty & Generic': 'DRGX',
  'Health Information Services': 'HCIT',
  'Healthcare Plans': 'HPLN',
  'Medical Care Facilities': 'HCFA',
  'Medical Devices': 'MDEV',
  'Medical Distribution': 'MDIS',
  'Medical Instruments & Supplies': 'MINS',
};

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
