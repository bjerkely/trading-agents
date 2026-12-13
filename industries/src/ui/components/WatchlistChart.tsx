import { useEffect, useMemo, useState } from 'react';
import { expandBar, type SeriesPoint } from '../../shared/index-engine.ts';
import { relativeStrengthLine } from '../../shared/relative-strength.ts';
import { screenWatchAdds } from '../../shared/screen-watchlist.ts';
import type {
  Bar,
  IndexRecord,
  IndexStats,
  MaMode,
  SymbolBarsResponse,
  Timeframe,
} from '../../shared/types.ts';
import { getSymbolBars, type LeaderSource } from '../api.ts';
import { latestNewsNote, SugarDot, useWatchlists, type TickerNewsNote } from '../watchlists.tsx';
import {
  buildChart,
  buildAvwap,
  buildDss,
  buildEfvr,
  buildMacd,
  buildRaviBars,
  buildRsiRoc,
  buildAtrPullback,
  buildKst,
  buildRs,
  buildRtCore,
  buildTtmBars,
  buildZvr,
} from '../chart.ts';
import { tradingViewUrl } from '../links.ts';
import { DetailChart, type ChartMarker } from './DetailDrawer.tsx';
import WatchlistLabels from './WatchlistLabels.tsx';

const EMPTY_STATS: IndexStats = {
  chg1d: null,
  chg1w: null,
  chg1m: null,
  chg3m: null,
  chg6m: null,
  ytd: null,
  chg1y: null,
  chgSinceBase: null,
  vol1y: null,
  maxDrawdown: null,
  breadth: null,
  avgBeta: null,
};

function compactSeries(bars: Bar[]): Array<[string, number, number, number, number]> {
  return bars.map((bar) => [bar.d, bar.a, bar.o, bar.h, bar.l]);
}

/** Price candles, TTM and RAVI must share the raw close basis. */
function rawSeries(bars: Bar[]): Array<[string, number, number, number, number]> {
  return bars.map((bar) => [bar.d, bar.c, bar.o, bar.h, bar.l]);
}

export interface WatchlistIndicators {
  ma: MaMode;
  macd: boolean;
  dss: boolean;
  efvr: boolean;
  rt: boolean;
  ttm?: boolean;
  ravi?: boolean;
  rsiRoc: boolean;
  rs: boolean;
  zvr: boolean;
  avwap: boolean;
  atrPullback: boolean;
  kst: boolean;
  kstExtras: boolean;
}

export type WatchlistDisplay = 'charts' | 'detail';

export default function WatchlistChart({
  symbol,
  name,
  source = null,
  rsBadge = null,
  indexName = null,
  tf,
  indicators,
  display,
  spyBars,
  marker = null,
  rank,
  onRemove,
  removeLabel,
  showScreenWatchMarkers = false,
  navigationSymbols,
}: {
  symbol: string;
  name?: string;
  source?: LeaderSource | null;
  rsBadge?: { rank: number; value: number } | null;
  indexName?: { name: string; ticker: string; rt: number | null; dataset: string } | null;
  tf: Timeframe;
  indicators: WatchlistIndicators;
  display: WatchlistDisplay;
  spyBars: SymbolBarsResponse | null;
  marker?: TickerNewsNote | null;
  rank?: number | null;
  onRemove?: () => void;
  removeLabel?: string;
  showScreenWatchMarkers?: boolean;
  navigationSymbols?: string[];
}) {
  const { lists, annotationsFor } = useWatchlists();
  const annotations = annotationsFor(symbol);
  const fallbackNote = latestNewsNote(lists, symbol);
  const watchlistAdds = useMemo(
    () => (showScreenWatchMarkers ? screenWatchAdds(symbol, lists) : []),
    [showScreenWatchMarkers, symbol, lists],
  );
  const markers = useMemo(() => {
    const out: ChartMarker[] = annotations.map((item) => ({
      note: item.text,
      at: item.date,
      kind: item.kind,
    }));
    if (fallbackNote && !out.some(
      (item) => item.note === fallbackNote.note
        && item.at === fallbackNote.at,
    )) {
      out.push({
        note: fallbackNote.note,
        at: fallbackNote.at,
        kind: fallbackNote.kind || 'note',
      });
    }
    if (marker?.note) {
      out.push({ note: marker.note, at: marker.at, kind: marker.kind });
    }
    return out;
  }, [annotations, fallbackNote?.note, fallbackNote?.at, fallbackNote?.kind,
      marker?.note, marker?.at, marker?.kind]);
  const latestNote = useMemo(
    () => [...markers]
      .filter((item) => item.note && item.kind !== 'analysis')
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null,
    [markers],
  );
  const [bars, setBars] = useState<SymbolBarsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interval, setInterval] = useState<'daily' | 'weekly'>('daily');

  useEffect(() => {
    let active = true;
    setBars(null);
    setError(null);
    getSymbolBars(symbol)
      .then((payload) => active && setBars(payload))
      .catch((err: Error) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [symbol]);

  const fullBars = useMemo(() => {
    if (!bars) return [];
    const source = interval === 'weekly' ? (bars.weekly ?? []) : bars.bars;
    return source.map(expandBar);
  }, [bars, interval]);
  const points = useMemo<SeriesPoint[]>(
    () => fullBars.map((bar) => ({
      d: bar.d,
      v: bar.a,
      o: bar.o,
      h: bar.h,
      l: bar.l,
    })),
    [fullBars],
  );
  const record = useMemo<IndexRecord | null>(() => {
    if (!fullBars.length) return null;
    const spySource = interval === 'weekly' ? (spyBars?.weekly ?? []) : (spyBars?.bars ?? []);
    const spy = spySource.map(expandBar);
    return {
      id: symbol,
      ticker: symbol,
      name: name || symbol,
      section: '',
      sector: '',
      count: 1,
      series: compactSeries(fullBars),
      volumeSeries: fullBars.map((bar) => [bar.d, bar.v] as [string, number]),
      rsSeries: spy.length
        ? relativeStrengthLine(points, spy, fullBars[0].d)
        : undefined,
      stats: EMPTY_STATS,
      inceptionDate: fullBars[0].d,
      displayFrom: fullBars[0].d,
    };
  }, [fullBars, points, spyBars, symbol, name, interval]);

  const priceRecord = useMemo<IndexRecord | null>(
    () => (record ? { ...record, series: rawSeries(fullBars) } : null),
    [record, fullBars],
  );
  const chart = useMemo(
    () => (priceRecord ? buildChart(priceRecord, tf, indicators.ma) : { price: [], overlays: [] }),
    [priceRecord, tf, indicators.ma],
  );
  const macdData = useMemo(
    () => (record && indicators.macd ? buildMacd(record, tf) : null),
    [record, tf, indicators.macd],
  );
  const dssData = useMemo(
    () => (record && indicators.dss ? buildDss(record, tf) : null),
    [record, tf, indicators.dss],
  );
  const efvrData = useMemo(
    () => (record && indicators.efvr ? buildEfvr(record, tf) : null),
    [record, tf, indicators.efvr],
  );
  const avwapData = useMemo(
    () => (record && indicators.avwap ? buildAvwap(record, tf) : null),
    [record, tf, indicators.avwap],
  );
  const rtData = useMemo(
    () => (record && indicators.rt ? buildRtCore(record, tf) : null),
    [record, tf, indicators.rt],
  );
  const rsiRocData = useMemo(
    () => (record && indicators.rsiRoc ? buildRsiRoc(record, tf) : null),
    [record, tf, indicators.rsiRoc],
  );
  const ttmData = useMemo(
    () => (indicators.ttm ? buildTtmBars(fullBars, tf) : null),
    [fullBars, tf, indicators.ttm],
  );
  const raviData = useMemo(
    () => (indicators.ravi ? buildRaviBars(fullBars, tf) : null),
    [fullBars, tf, indicators.ravi],
  );
  const rsData = useMemo(
    () => (record && indicators.rs ? buildRs(record, tf) : null),
    [record, tf, indicators.rs],
  );
  const zvrData = useMemo(
    () => (record && indicators.zvr ? buildZvr(record, tf) : null),
    [record, tf, indicators.zvr],
  );
  const atrPullbackData = useMemo(
    () => (record && indicators.atrPullback ? buildAtrPullback(record, tf) : null),
    [record, tf, indicators.atrPullback],
  );
  const kstData = useMemo(
    () => (record && indicators.kst ? buildKst(record, tf) : null),
    [record, tf, indicators.kst],
  );
  const priceHeight = display === 'detail' ? 500 : 380;
  const volumePoints = useMemo(
    () => fullBars.map((bar) => ({ d: bar.d, v: bar.v })),
    [fullBars],
  );

  return (
    <article
      className={`watchlist-chart-card ${display}`}
      onDoubleClick={(event) => {
        if (window.parent === window) return;
        const target = event.target as HTMLElement | null;
        if (target && typeof target.closest === 'function'
          && target.closest('button, a, input, select, textarea, [role="button"]')) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        window.parent.postMessage({
          type: 'open-advanced-chart',
          symbol,
          interval,
          tf,
          symbols: navigationSymbols,
          indicators: {
            guppy: indicators.ma === 'guppy',
            macd: indicators.macd,
            dss: indicators.dss,
            efvr: indicators.efvr,
            rt: indicators.rt,
            ttm: Boolean(indicators.ttm),
            ravi: Boolean(indicators.ravi),
            rsiRoc: indicators.rsiRoc,
            rs: indicators.rs,
            zvr: indicators.zvr,
            avwap: indicators.avwap,
            atrPullback: indicators.atrPullback,
            kst: indicators.kst,
            kstExtras: indicators.kstExtras,
          },
        }, window.location.origin);
      }}
    >
      <header className="watchlist-chart-head">
        <div className="watchlist-chart-title">
          <span className="watchlist-chart-symbol">{symbol}</span>
          <SugarDot symbol={symbol} />
          {rank !== undefined && (
            <span className={`watchlist-chart-rank${rank == null ? ' na' : ''}`}>
              {rank == null ? 'NA' : `#${rank}`}
            </span>
          )}
          {name && name !== symbol && (
            <span className="watchlist-chart-name">{name}</span>
          )}
          {source && (
            <span
              className={`watchlist-chart-source${source.rt > 1 ? ' up' : ' down'}`}
              title={`${source.name} · ${source.dataset === 'themes' ? 'theme' : 'industry'} index · rank ${source.rank}`}
            >
              {source.index} · RT {source.rt.toFixed(2)}
            </span>
          )}
          {rsBadge && (
            <span
              className="watchlist-chart-rs"
              title={`Relative Strength rating ${rsBadge.value} · rank #${rsBadge.rank}`}
            >
              RS {rsBadge.value} · #{rsBadge.rank}
            </span>
          )}
          {indexName && (
            <span
              className="watchlist-chart-indexname"
              title={`${indexName.ticker} · ${indexName.dataset} index${
                indexName.rt == null ? '' : ` · RT ${indexName.rt.toFixed(2)}`}`}
            >
              {indexName.name}
            </span>
          )}
          <WatchlistLabels
            symbol={symbol}
            compact
            memberships
            className="stocks-chart-labels"
          />
          {marker?.kind === 'analysis' && marker.at && (
            <span className="watchlist-chart-analysis" title={`Analysis run ${marker.at}`}>
              analysis {marker.at}
            </span>
          )}
          {latestNote && (
            <span className="watchlist-chart-note" title={latestNote.note}>
              {latestNote.note}
            </span>
          )}
          {marker?.note && marker.kind === 'analysis' && (
            <span className="watchlist-chart-note" title={marker.note}>
              {marker.note}
            </span>
          )}
        </div>
        <div className="watchlist-chart-actions">
          {onRemove && (
            <button
              type="button"
              className="watchlist-remove"
              onClick={onRemove}
              title={`Remove ${symbol} from ${removeLabel || 'this watchlist'}`}
              aria-label={`Remove ${symbol} from ${removeLabel || 'watchlist'}`}
            >×</button>
          )}
          <div className="watchlist-interval" role="group" aria-label="Chart interval">
            <button
              type="button"
              className={`interval-btn${interval === 'daily' ? ' active' : ''}`}
              onClick={() => setInterval('daily')}
              aria-pressed={interval === 'daily'}
              title="Daily bars"
            >
              D
            </button>
            <button
              type="button"
              className={`interval-btn${interval === 'weekly' ? ' active' : ''}`}
              onClick={() => setInterval('weekly')}
              aria-pressed={interval === 'weekly'}
              title="Weekly bars"
            >
              W
            </button>
          </div>
          <button
            type="button"
            className="watchlist-analyze"
            onClick={() => {
              if (window.parent !== window) {
                window.parent.postMessage(
                  { type: 'analyze-symbol', symbol },
                  window.location.origin,
                );
              }
            }}
            title={`Prefill a new analysis for ${symbol}`}
          >
            Analyze
          </button>
          <a
            className="watchlist-tv"
            href={tradingViewUrl(symbol)}
            target="_blank"
            rel="noopener noreferrer"
            title={`Open ${symbol} on TradingView`}
          >
            TV ↗
          </a>
        </div>
      </header>

      {!bars && !error && (
        <div className="watchlist-chart-loading" style={{ minHeight: priceHeight }}>
          <span className="spinner" />
          Loading chart…
        </div>
      )}
      {error && <div className="watchlist-chart-error">{error}</div>}
      {bars && chart.price.length > 0 && (
        <div className="watchlist-chart-body">
          <div className="watchlist-chart-canvas">
            <span className="watchlist-chart-watermark" aria-hidden="true">
              {symbol}
            </span>
            <DetailChart
              points={chart.price}
              overlays={chart.overlays}
              mode={indicators.ma}
              macdData={macdData}
              dssData={dssData}
              efvrData={efvrData}
              avwapData={avwapData}
              rtData={rtData}
              ttmData={ttmData}
              raviData={raviData}
              rsiRocData={rsiRocData}
              rsData={rsData}
              zvrData={zvrData}
              atrPullbackData={atrPullbackData}
              kstData={kstData}
              kstExtras={indicators.kstExtras}
              priceHeight={priceHeight}
              volumeData={volumePoints}
              marker={marker}
              watchlistAdds={watchlistAdds}
            />
          </div>
        </div>
      )}
    </article>
  );
}
