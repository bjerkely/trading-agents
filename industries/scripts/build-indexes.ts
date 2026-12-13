/**
 * Computes every synthetic index from cached bars and writes:
 *   data/index.json  — levels, OHLC, stats and constituents per index
 *   data/meta.json   — coverage, staleness, index inventory
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BARS_DIR,
  BASE_DATE,
  BENCHMARK,
  CONFIG_PATH,
  FETCH_REPORT_PATH,
  FUNDAMENTALS_PATH,
  INDEXES_PATH,
  INCEPTION_DATE,
  META_PATH,
  SECTORS,
  WATCHLIST_PATH,
} from './paths.ts';
import type {
  Bar,
  CompactBar,
  CompactPoint,
  Constituent,
  FetchReport,
  IndexConfig,
  IndexConfigFile,
  IndexDetail,
  IndexStats,
  IsoDate,
  Meta,
  Watchlist,
} from '../src/shared/types.ts';
import { buildIndex, expandBar, BASE_LEVEL, type SeriesPoint } from '../src/shared/index-engine.ts';
import {
  aggregateSignalBreadth,
  constituentSignalState,
  type ConstituentSignalState,
} from '../src/shared/signal-breadth.ts';
import {
  rankRelativeStrength,
  relativeStrengthLine,
  relativeStrengthScore,
} from '../src/shared/relative-strength.ts';
import { MIN_INDEX_CONSTITUENTS } from '../src/shared/index-filter.ts';
import { relativeTimingCore } from '../src/shared/indicators.ts';
import {
  annualizedVol,
  averageBeta,
  changeOver,
  maxDrawdown,
  round,
  ytdChange,
} from '../src/shared/analytics.ts';

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

async function loadBars(symbols: string[]): Promise<Map<string, Bar[]>> {
  const out = new Map<string, Bar[]>();
  await Promise.all(
    symbols.map(async (symbol) => {
      const file = path.join(BARS_DIR, `${symbol}.json`);
      if (!existsSync(file)) return;
      const cached = await readJson<{ bars: CompactBar[] }>(file);
      out.set(symbol, cached.bars.map(expandBar));
    }),
  );
  return out;
}

function buildCalendar(bars: Map<string, Bar[]>): IsoDate[] {
  const set = new Set<IsoDate>();
  for (const arr of bars.values()) for (const b of arr) set.add(b.d);
  return [...set].sort();
}

/** 1-year daily beta vs the benchmark, using up to 252 common returns. */
export function computeBeta1y(
  stock: Bar[] | undefined,
  benchmark: Bar[] | undefined,
): number | null {
  if (!stock || stock.length < 2 || !benchmark || benchmark.length < 2) return null;
  const benchClose = new Map(benchmark.map((b) => [b.d, b.a]));
  const pairs: Array<[number, number]> = [];
  for (const bar of stock) {
    const bench = benchClose.get(bar.d);
    if (bench !== undefined) pairs.push([bar.a, bench]);
  }
  const window = pairs.slice(-253);
  if (window.length < 61) return null;

  const stockReturns: number[] = [];
  const benchReturns: number[] = [];
  for (let i = 1; i < window.length; i += 1) {
    const [s0, b0] = window[i - 1];
    const [s1, b1] = window[i];
    if (s0 <= 0 || b0 <= 0) continue;
    stockReturns.push(s1 / s0 - 1);
    benchReturns.push(b1 / b0 - 1);
  }
  if (stockReturns.length < 60) return null;

  const mean = (xs: number[]) => xs.reduce((n, x) => n + x, 0) / xs.length;
  const meanStock = mean(stockReturns);
  const meanBench = mean(benchReturns);
  let covariance = 0;
  let benchVariance = 0;
  for (let i = 0; i < stockReturns.length; i += 1) {
    const s = stockReturns[i] - meanStock;
    const b = benchReturns[i] - meanBench;
    covariance += s * b;
    benchVariance += b * b;
  }
  if (benchVariance <= 0) return null;
  return round(covariance / benchVariance, 3);
}

function changeFromBars(arr: Bar[] | undefined, n: number): number | null {
  if (!arr || arr.length < 2) return null;
  const end = arr.length - 1;
  const start = Math.max(0, end - n);
  const from = arr[start].a;
  const to = arr[end].a;
  if (!from || !to) return null;
  return to / from - 1;
}

function computeStats(
  series: SeriesPoint[],
  constituents: Array<Pick<Constituent, 'chg1d' | 'beta1y'>>,
): IndexStats {
  const up = constituents.filter((c) => (c.chg1d ?? 0) > 0).length;
  const breadth = constituents.length ? up / constituents.length : null;
  return {
    chg1d: changeOver(series, 1),
    chg1w: changeOver(series, 5),
    chg1m: changeOver(series, 21),
    chg3m: changeOver(series, 63),
    chg6m: changeOver(series, 126),
    ytd: ytdChange(series),
    chg1y: changeOver(series, 252),
    chgSinceBase: changeOver(series, series.length - 1),
    vol1y: annualizedVol(series),
    maxDrawdown: maxDrawdown(series),
    breadth,
    avgBeta: averageBeta(constituents.map((c) => c.beta1y)),
  };
}

export async function buildIndexes(): Promise<{
  meta: Meta;
  details: IndexDetail[];
}> {
  if (!existsSync(WATCHLIST_PATH)) throw new Error(`Missing ${WATCHLIST_PATH}. Run: npm run build:watchlist`);
  if (!existsSync(CONFIG_PATH)) throw new Error(`Missing ${CONFIG_PATH}. Run: npm run build:watchlist`);

  const watchlist = await readJson<Watchlist>(WATCHLIST_PATH);
  const config = await readJson<IndexConfigFile>(CONFIG_PATH);
  const allSymbols = [...new Set(watchlist.sections.flatMap((s) => s.tickers))].sort();
  const bars = await loadBars([...allSymbols, BENCHMARK]);
  const benchmarkBars = bars.get(BENCHMARK);
  const calendar = buildCalendar(bars);

  // Signal states are per symbol, so compute them once. Aggregate indexes
  // reuse the same members as their industry indexes.
  const signalStates = new Map<string, ConstituentSignalState>();
  for (const symbol of allSymbols) {
    const arr = bars.get(symbol);
    if (!arr) continue;
    const state = constituentSignalState(arr);
    if (state) signalStates.set(symbol, state);
  }

  // Relative strength vs SPY: score every symbol, then rank across the whole
  // universe so the 1–99 rating is cross-sectional.
  const rsScores = new Map<string, number>();
  for (const symbol of allSymbols) {
    const arr = bars.get(symbol);
    if (!arr) continue;
    const score = relativeStrengthScore(arr, benchmarkBars ?? []);
    if (score !== null) rsScores.set(symbol, score);
  }
  const rsRatings = rankRelativeStrength(rsScores);
  for (const [symbol, state] of signalStates) {
    state.rsRating = rsRatings.get(symbol) ?? null;
  }

  const inceptionDate = calendar.find((d) => d >= INCEPTION_DATE) ?? calendar[0];
  if (!inceptionDate) throw new Error('No bars available. Run: npm run fetch');

  const configuredBase = config.baseDate || BASE_DATE;
  const displayFrom = calendar.find((d) => d >= configuredBase) ?? inceptionDate;

  const missingSymbols = allSymbols.filter((s) => !bars.has(s));
  const sectionKey = (sector: string, section: string) => `${sector}\u0000${section}`;
  const sectionTickers = new Map(
    watchlist.sections.map((s) => [sectionKey(s.sector, s.name), s.tickers]),
  );
  const allSymbolsBySector = new Map<string, string[]>();
  for (const section of watchlist.sections) {
    const current = allSymbolsBySector.get(section.sector) ?? [];
    allSymbolsBySector.set(section.sector, [...current, ...section.tickers]);
  }
  for (const [sector, symbols] of allSymbolsBySector) {
    allSymbolsBySector.set(sector, [...new Set(symbols)].sort());
  }

  const fundamentals = existsSync(FUNDAMENTALS_PATH)
    ? await readJson<{ marketCaps?: Record<string, number> }>(FUNDAMENTALS_PATH)
    : null;
  const marketCaps = fundamentals?.marketCaps ?? {};

  const details: IndexDetail[] = [];

  for (const cfg of config.indexes) {
    const sector = cfg.sector ?? 'Technology';
    const members: string[] = cfg.aggregate
      ? allSymbolsBySector.get(sector) ?? []
      : sectionTickers.get(sectionKey(sector, cfg.section)) ?? [];
    if (!members.length) continue;

    // Build from inception (2Y) so 55/60-period averages are warm at the
    // display base, and force a rebalance exactly at the display base so the
    // published 1Y path starts at equal weights (and is comparable to a
    // freshly-incepted index).
    const result = buildIndex({
      symbols: members,
      bars,
      calendar,
      baseDate: inceptionDate,
      extraRebalances: [displayFrom],
    });
    if (result.series.length < 2) {
      console.warn(`  ! ${cfg.ticker}: not enough history, skipped`);
      continue;
    }

    // Rebase so the display base is exactly 1000.00. Returns are unaffected.
    const anchor = result.series.find((p) => p.d >= displayFrom) ?? result.series[0];
    const factor = BASE_LEVEL / anchor.v;
    const rebased: SeriesPoint[] = result.series.map((p) => ({
      d: p.d,
      v: p.v * factor,
      o: p.o * factor,
      h: p.h * factor,
      l: p.l * factor,
    }));

    // Aggregate constituent volume for the ZVR pane. It follows the same
    // sessions as `series`, so dates line up 1:1.
    const volumeSeries: Array<[IsoDate, number]> = result.series.map((p) => [
      p.d,
      p.vol ?? 0,
    ]);

    const level = result.level;
    const constituents: Constituent[] = [];
    for (const symbol of members) {
      const price = result.prices.get(symbol);
      const shares = result.shares.get(symbol);
      if (!price || !shares) continue; // not a member yet (late IPO)

      const arr = bars.get(symbol)!;
      const chg1d = changeFromBars(arr, 1);
      const chg1m = changeFromBars(arr, 21);
      const weight = (shares * price) / level;

      const prevPrice = result.prevPrices.get(symbol) ?? price;
      const prevShare = result.prevShares.get(symbol) ?? 0;
      const prevWeight = result.prevLevel > 0 ? (prevShare * prevPrice) / result.prevLevel : 0;
      const contribution = chg1d !== null ? prevWeight * chg1d : 0;

      constituents.push({
        symbol,
        weight: round(weight, 6),
        last: round(arr[arr.length - 1].c, 4),
        marketCap: marketCaps[symbol] ?? null,
        beta1y: computeBeta1y(arr, benchmarkBars),
        rsiRoc: signalStates.get(symbol)?.rsiRoc ?? null,
        obvSpikeRsi: signalStates.get(symbol)?.obvSpikeRsi ?? null,
        rsScore: rsScores.has(symbol) ? round(rsScores.get(symbol) as number, 2) : null,
        rsRating: rsRatings.get(symbol) ?? null,
        chg1d,
        chg1m,
        chg1w: changeFromBars(arr, 5),
        chg3m: changeFromBars(arr, 63),
        chg6m: changeFromBars(arr, 126),
        chg1y: changeFromBars(arr, 252),
        contribution: round(contribution * 10_000, 2), // basis points
      });
    }
    constituents.sort((a, b) => b.weight - a.weight);
    if (constituents.length < MIN_INDEX_CONSTITUENTS) {
      console.warn(
        `  ! ${cfg.ticker}: ${constituents.length} constituent(s), skipped`,
      );
      continue;
    }
    const signalBreadth = aggregateSignalBreadth(
      constituents.map((c) => c.symbol),
      signalStates,
    );

    const series: CompactPoint[] = rebased.map((p) => [
      p.d,
      round(p.v, 4),
      round(p.o, 4),
      round(p.h, 4),
      round(p.l, 4),
    ]);
    const rsSeries = relativeStrengthLine(
      rebased,
      benchmarkBars ?? [],
      displayFrom,
    );
    const rtSeries = relativeTimingCore(
      rebased.map((p) => p.v),
      rebased.map((p) => p.h),
      rebased.map((p) => p.l),
    ).rt;
    let rt: number | null = null;
    for (let index = rtSeries.length - 1; index >= 0; index -= 1) {
      const value = rtSeries[index];
      if (value !== null) {
        rt = round(value, 4);
        break;
      }
    }

    details.push({
      id: cfg.id,
      ticker: cfg.ticker,
      name: cfg.name,
      section: cfg.section,
      sector,
      dataset: cfg.dataset ?? 'industries',
      count: constituents.length,
      baseDate: displayFrom,
      inceptionDate,
      displayFrom,
      lastDate: rebased[rebased.length - 1].d,
      series,
      volumeSeries,
      rsSeries,
      rt,
      // Stats must use the published window, not the 2Y warm-up: otherwise the
      // 252-session lookback reaches one day before the display base.
      stats: computeStats(rebased.filter((p) => p.d >= displayFrom), constituents),
      signalBreadth,
      constituents,
    });
  }

  const lastDate = details.reduce<string>((acc, d) => (d.lastDate > acc ? d.lastDate : acc), displayFrom);
  const indexTickerBySection = new Map<string, string>();
  for (const cfg of config.indexes) {
    if (!cfg.aggregate) {
      indexTickerBySection.set(sectionKey(cfg.sector, cfg.section), cfg.ticker);
    }
  }
  const symbolMeta = new Map<string, {
    sector: string;
    section: string;
    indexTicker: string | null;
  }>();
  for (const section of watchlist.sections) {
    const indexTicker = indexTickerBySection.get(
      sectionKey(section.sector, section.name),
    ) ?? null;
    for (const symbol of section.tickers) {
      symbolMeta.set(symbol, {
        sector: section.sector,
        section: section.name,
        indexTicker,
      });
    }
  }

  const fetchReport = existsSync(FETCH_REPORT_PATH)
    ? await readJson<FetchReport>(FETCH_REPORT_PATH)
    : null;

  const meta: Meta = {
    generatedAt: new Date().toISOString(),
    baseDate: displayFrom,
    inceptionDate,
    lastDate,
    tradingDays: calendar.filter((d) => d >= displayFrom).length,
    sectors: watchlist.sectors,
    symbolsRequested: allSymbols.length,
    symbolsWithData: allSymbols.length - missingSymbols.length,
    missingSymbols,
    fetchFailures: fetchReport?.failed ?? [],
    expectedDate: fetchReport?.expectedDate ?? null,
    fetchStale: fetchReport?.stale ?? [],
    lastFetchAt: fetchReport?.fetchedAt ?? null,
    indexes: details.map((d) => ({
      id: d.id,
      ticker: d.ticker,
      name: d.name,
      sector: d.sector,
      dataset: d.dataset,
      count: d.count,
    })),
  };

  await mkdir(path.dirname(INDEXES_PATH), { recursive: true });
  await writeFile(INDEXES_PATH, `${JSON.stringify({ meta, details }, null, 0)}\n`);
  await writeFile(META_PATH, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(
    `Built ${details.length} indexes over ${meta.tradingDays} display sessions ` +
      `(${inceptionDate}..${displayFrom} warm-up, base ${displayFrom} = 1000.00, last ${lastDate})`,
  );
  for (const d of details) {
    console.log(`  ${d.ticker.padEnd(5)} ${d.name.padEnd(38)} ${String(d.count).padStart(3)} members  ${d.series[d.series.length - 1][1].toFixed(2)}`);
  }
  if (missingSymbols.length) console.warn(`  ! missing bars: ${missingSymbols.join(', ')}`);

  return { meta, details };
}

async function main(): Promise<void> {
  await buildIndexes();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
