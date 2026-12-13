/** Shared shapes used by the data pipeline, the API and the UI. */

export type IsoDate = string; // YYYY-MM-DD

/** A normalised daily bar. `a` is the adjusted close (split/dividend aware). */
export interface Bar {
  d: IsoDate;
  o: number;
  h: number;
  l: number;
  c: number;
  a: number;
  v: number;
}

/** Compact serialised bar: [date, open, high, low, close, adjClose, volume]. */
export type CompactBar = [IsoDate, number, number, number, number, number, number];

export interface Section {
  name: string;
  tickers: string[];
  sector: string;
  dataset?: 'industries' | 'themes';
}

export interface Watchlist {
  generatedAt: string;
  source: string;
  sectors: string[];
  sections: Section[];
  totalTickers: number;
  uniqueTickers: number;
  warnings: string[];
}

export interface IndexConfig {
  id: string;
  ticker: string;
  name: string;
  section: string;
  sector: string;
  aggregate?: boolean;
  dataset?: 'industries' | 'themes';
}

export interface IndexConfigFile {
  generatedAt: string;
  baseDate: IsoDate;
  indexes: IndexConfig[];
}

/** [date, level, open, high, low] */
export type CompactPoint = [IsoDate, number, number, number, number];

export interface IndexStats {
  chg1d: number | null;
  chg1w: number | null;
  chg1m: number | null;
  chg3m: number | null;
  chg6m: number | null;
  ytd: number | null;
  chg1y: number | null;
  chgSinceBase: number | null;
  vol1y: number | null;
  maxDrawdown: number | null;
  breadth: number | null;
  /** Mean constituent 1Y beta, ignoring missing values. */
  avgBeta: number | null;
}

export interface Constituent {
  symbol: string;
  weight: number;
  last: number;
  marketCap: number | null;
  beta1y: number | null;
  /** Latest RSI(3) of ROC(1) for this symbol (absent in older snapshots). */
  rsiRoc?: number | null;
  /** Latest OBV-spike RSI (absent in older snapshots). */
  obvSpikeRsi?: number | null;
  /** Weighted relative performance vs SPY (100 = same as SPY). */
  rsScore?: number | null;
  /** Cross-sectional RS rating, 1–99 (absent in older snapshots). */
  rsRating?: number | null;
  chg1d: number | null;
  chg1m: number | null;
  chg1w?: number | null;
  chg3m?: number | null;
  chg6m?: number | null;
  chg1y?: number | null;
  contribution: number;
}

/** How many constituents satisfy a signal condition, out of the index members. */
export interface BreadthCount {
  n: number;
  total: number;
}

/** The highest/lowest-RSI_ROC constituent behind an index's ROC breadth. */
export interface RocLeader {
  symbol: string;
  rsiRoc: number;
}

/** The highest/lowest-RS-rating constituent behind an index. */
export interface RsLeader {
  symbol: string;
  rating: number;
}

/** Constituent participation behind each Signals dashboard section. */
export interface SignalBreadth {
  rt: {
    buy: BreadthCount;
    sell: BreadthCount;
    pullback: BreadthCount;
    extreme: BreadthCount;
  };
  macd: {
    bull: BreadthCount;
    bear: BreadthCount;
    accelerating: BreadthCount;
    decelerating: BreadthCount;
  };
  dss: {
    bull: BreadthCount;
    bear: BreadthCount;
    overbought: BreadthCount;
    oversold: BreadthCount;
  };
  /** RSI(3) of ROC(1) buckets (optional for older snapshots). */
  roc?: {
    strong: BreadthCount;
    neutral: BreadthCount;
    weak: BreadthCount;
    strongest?: RocLeader | null;
    weakest?: RocLeader | null;
  };
  /** Relative-strength rating buckets (optional for older snapshots). */
  rs?: {
    strong: BreadthCount;
    mid: BreadthCount;
    weak: BreadthCount;
    avg: number | null;
    strongest?: RsLeader | null;
    weakest?: RsLeader | null;
  };
  squeeze: {
    low: BreadthCount;
    mid: BreadthCount;
    high: BreadthCount;
  };
}

export interface IndexRecord {
  id: string;
  ticker: string;
  name: string;
  section: string;
  sector: string;
  dataset?: 'industries' | 'themes';
  count: number;
  series: CompactPoint[];
  /**
   * Aggregate constituent volume per session, aligned 1:1 with `series`.
   * Absent in snapshots built before ZVR support.
   */
  volumeSeries?: Array<[IsoDate, number]>;
  /** Index/SPY ratio rebased to 100 at displayFrom (published window only). */
  rsSeries?: Array<[IsoDate, number]>;
  /** Latest Relative Timing Core value (0–2); > 1 is the buy regime. */
  rt?: number | null;
  stats: IndexStats;
  /** Constituent participation per signal family (absent in older snapshots). */
  signalBreadth?: SignalBreadth;
  /** First date in `series` (2Y warm-up history). */
  inceptionDate: IsoDate;
  /** First date of the published 1Y window (level = 1000.00). */
  displayFrom: IsoDate;
}

export interface IndexDetail extends IndexRecord {
  baseDate: IsoDate;
  lastDate: IsoDate;
  constituents: Constituent[];
}

export interface Meta {
  generatedAt: string;
  /** Display base date: the series is rebased to 1000.00 here. */
  baseDate: IsoDate;
  /** First date with index data (2Y warm-up). */
  inceptionDate: IsoDate;
  lastDate: IsoDate;
  tradingDays: number;
  sectors: string[];
  symbolsRequested: number;
  symbolsWithData: number;
  missingSymbols: string[];
  fetchFailures: string[];
  /** Session the quote endpoint reported during the last fetch. */
  expectedDate: IsoDate | null;
  /** Symbols whose cached bars were still older than expectedDate. */
  fetchStale: string[];
  lastFetchAt: string | null;
  indexes: Array<{
    id: string;
    ticker: string;
    name: string;
    sector: string;
    dataset?: 'industries' | 'themes';
    count: number;
  }>;
}

export interface IndexesResponse {
  meta: Meta;
  indexes: IndexRecord[];
}

/** Per-symbol OHLCV payload for the constituent hover card. */
export interface SymbolBarsResponse {
  symbol: string;
  lastDate: IsoDate | null;
  bars: CompactBar[];
  weekly?: CompactBar[];
}

export interface FetchReport {
  fetchedAt: string;
  requested: number;
  succeeded: number;
  skipped: number;
  failed: string[];
  /** Latest session reported by the market quote endpoint. */
  expectedDate: IsoDate | null;
  /** Symbols whose cached bars still end before expectedDate. */
  stale: string[];
  /** Symbols skipped because they failed permanently inside the cooldown. */
  inactive?: string[];
  lastDate: IsoDate | null;
  durationMs: number;
}

export interface RefreshResult {
  ok: boolean;
  fetch: FetchReport | null;
  lastDate: IsoDate | null;
  indexes: number;
  durationMs: number;
  error?: string;
}

export type Timeframe = '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y';

/** Chart overlay mode: the 10/21/55 SMA trio, the Guppy GMMA set, or no averages. */
export type MaMode = 'trio' | 'guppy' | 'off';

export type TimeframeWindow = number | 'ytd' | 'all';

export const TIMEFRAMES: Array<{ id: Timeframe; label: string; bars: TimeframeWindow }> = [
  { id: '1W', label: '1W', bars: 5 },
  { id: '1M', label: '1M', bars: 21 },
  { id: '3M', label: '3M', bars: 63 },
  { id: '6M', label: '6M', bars: 126 },
  { id: 'YTD', label: 'YTD', bars: 'ytd' },
  { id: '1Y', label: '1Y', bars: 'all' },
];
