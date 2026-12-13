import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { expandBar } from '../../shared/index-engine.ts';
import { sma } from '../../shared/indicators.ts';
import type {
  Bar,
  Constituent,
  SymbolBarsResponse,
  Timeframe,
} from '../../shared/types.ts';
import { getSymbolBars } from '../api.ts';
import { markerSession } from '../../shared/marker.ts';
import { chartColors, useTheme } from '../theme.tsx';
import { SugarDot, useWatchlists } from '../watchlists.tsx';
import WatchlistLabels from './WatchlistLabels.tsx';
import { windowFor } from '../chart.ts';
import { bps, marketCap, num, pct, shortDate, signClass } from '../format.ts';

const CARD_WIDTH = 390;
const CHART_HEIGHT = 340;
const CARD_GAP = 10;
const VIEWPORT_MARGIN = 8;
const VOLUME_AVERAGE_PERIOD = 30;

type VolumeAveragePoint = { d: string; v: number };

/**
 * The raw cache has a handful of single-day OHLC glitches (e.g. high < low).
 * Clamp them to a valid candle instead of letting lightweight-charts draw it.
 */
function sanitizeBar(bar: Bar): Bar | null {
  const { o, h, l, c, a, v } = bar;
  if (![o, h, l, c].every(Number.isFinite)) return null;
  return {
    d: bar.d,
    o,
    h: Math.max(o, h, l, c),
    l: Math.min(o, h, l, c),
    c,
    a: Number.isFinite(a) ? a : c,
    v: Number.isFinite(v) ? Math.max(0, v) : 0,
  };
}

function windowForInterval(timeframe: Timeframe, interval: 'daily' | 'weekly'): number | 'all' | 'ytd' {
  const window = windowFor(timeframe);
  if (interval !== 'weekly' || window === 'all' || window === 'ytd') return window;
  return Math.max(2, Math.round(window / 5));
}

/** Same lookback rules as `sliceWindow`, but keeps volume on the bars. */
function sliceBars(bars: Bar[], timeframe: Timeframe,
                   interval: 'daily' | 'weekly' = 'daily'): Bar[] {
  const window = windowForInterval(timeframe, interval);
  if (window === 'all') return bars;
  if (window === 'ytd') {
    if (!bars.length) return bars;
    const year = bars[bars.length - 1].d.slice(0, 4);
    let start = bars.findIndex((bar) => bar.d >= `${year}-01-01`);
    if (start < 0) return bars;
    start = Math.max(0, start - 1);
    return bars.slice(start);
  }
  return bars.slice(Math.max(0, bars.length - 1 - window));
}

function cardPosition(anchor: DOMRect, width: number, height: number) {
  let left = anchor.right + CARD_GAP;
  if (left + width > window.innerWidth - VIEWPORT_MARGIN) {
    left = anchor.left - CARD_GAP - width;
  }
  left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(left, window.innerWidth - width - VIEWPORT_MARGIN),
  );
  let top = anchor.top - 10;
  if (top + height > window.innerHeight - VIEWPORT_MARGIN) {
    top = window.innerHeight - height - VIEWPORT_MARGIN;
  }
  top = Math.max(VIEWPORT_MARGIN, top);
  return { left, top };
}

function SymbolChart({
  bars,
  volumeAverage,
  timeframe,
  markers,
}: {
  bars: Bar[];
  volumeAverage: VolumeAveragePoint[];
  timeframe: Timeframe;
  markers: Array<{ note: string; at: string; kind?: string }>;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const markersKey = markers.map(
    (item) => `${item.kind || ''}:${item.at}:${item.note}`,
  ).join('\u0001');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = createChart(host, {
      width: host.clientWidth || CARD_WIDTH - 24,
      height: CHART_HEIGHT,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        attributionLogo: false,
        fontSize: 10,
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      rightPriceScale: {
        borderColor: colors.border,
        scaleMargins: { top: 0.06, bottom: 0.22 },
      },
      timeScale: {
        borderColor: colors.border,
        timeVisible: false,
        secondsVisible: false,
      },
      crosshair: { mode: CrosshairMode.Normal },
      handleScroll: false,
      handleScale: false,
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    candles.setData(
      bars.map((b) => ({
        time: b.d,
        open: b.o,
        high: b.h,
        low: b.l,
        close: b.c,
      })),
    );

    const groupedMarkers = new Map<string, { notes: string[]; catalyst: boolean }>();
    for (const item of markers) {
      if (!item.note) continue;
      if (item.kind === 'catalyst' && !item.at) continue;
      const markerTime = markerSession(bars, item.at);
      if (!markerTime) continue;
      const group = groupedMarkers.get(markerTime) || {
        notes: [], catalyst: false,
      };
      group.notes.push(item.note);
      if (item.kind === 'catalyst') group.catalyst = true;
      groupedMarkers.set(markerTime, group);
    }
    if (groupedMarkers.size) {
      const markersToDraw: SeriesMarker<Time>[] = [];
      for (const [time, group] of groupedMarkers) {
        markersToDraw.push({
          time: time as Time,
          position: 'aboveBar',
          shape: group.catalyst ? 'square' : 'circle',
          color: group.catalyst ? '#f59e0b' : colors.up,
          text: group.notes.join(' · ').slice(0, 48),
          size: 1,
        });
      }
      createSeriesMarkers(candles, markersToDraw);
    }

    /*
     * Volume rides on a hidden overlay scale in the price pane. Putting it in
     * its own pane and hiding that pane's price scale trips a lightweight-charts
     * layout bug: the first draw throws and nothing paints until a hover
     * triggers a repaint.
     */
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volume.setData(
      bars.map((b) => ({
        time: b.d,
        value: b.v,
        color: b.c >= b.o ? colors.volumeUp : colors.volumeDown,
      })),
    );
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    // 30-session average of volume, sharing the same hidden scale as the bars.
    const volumeAverageLine = chart.addSeries(LineSeries, {
      color: colors.volumeAverage,
      lineWidth: 1,
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    volumeAverageLine.setData(
      volumeAverage.map((p) => ({ time: p.d, value: p.v })),
    );


    chart.timeScale().fitContent();

    const observer = new ResizeObserver(() => {
      chart.applyOptions({ width: host.clientWidth || CARD_WIDTH - 24 });
      chart.timeScale().fitContent();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [bars, volumeAverage, markersKey, theme, colors]);

  return (
    <div
      className="symbol-card-chart"
      ref={hostRef}
      style={{ height: CHART_HEIGHT }}
      data-timeframe={timeframe}
      aria-label="Price, volume, 30-bar volume average and volume average"
    />
  );
}

export default function SymbolCard({
  constituent,
  anchor,
  timeframe,
  onKeepOpen,
  onRequestClose,
}: {
  constituent: Constituent;
  anchor: DOMRect;
  timeframe: Timeframe;
  onKeepOpen: () => void;
  onRequestClose: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const { lists, annotationsFor } = useWatchlists();
  const [data, setData] = useState<SymbolBarsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interval, setInterval] = useState<'daily' | 'weekly'>('daily');
  const [pos, setPos] = useState(() => cardPosition(anchor, CARD_WIDTH, 460));

  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    getSymbolBars(constituent.symbol)
      .then((payload) => {
        if (active) setData(payload);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [constituent.symbol]);

  const fullBars = useMemo(() => {
    if (!data) return [];
    const source = interval === 'weekly' ? (data.weekly ?? []) : data.bars;
    return source
      .map(expandBar)
      .map(sanitizeBar)
      .filter((bar): bar is Bar => bar !== null);
  }, [data, interval]);

  const bars = useMemo(
    () => sliceBars(fullBars, timeframe, interval),
    [fullBars, timeframe, interval],
  );
  const annotations = annotationsFor(constituent.symbol);
  const markers = useMemo(
    () => annotations.map((item) => ({
      note: item.text, at: item.date, kind: item.kind,
    })),
    [annotations],
  );

  const volumeAverage = useMemo<VolumeAveragePoint[]>(() => {
    const average = sma(
      fullBars.map((bar) => bar.v),
      VOLUME_AVERAGE_PERIOD,
    );
    const visible = new Set(bars.map((bar) => bar.d));
    const points: VolumeAveragePoint[] = [];
    fullBars.forEach((bar, index) => {
      const value = average[index];
      if (value !== null && value !== undefined && visible.has(bar.d)) {
        points.push({ d: bar.d, v: value });
      }
    });
    return points;
  }, [fullBars, bars]);

  const loading = !data && !error;

  return createPortal(
    <div
      ref={cardRef}
      className="symbol-card"
      style={{ left: pos.left, top: pos.top, width: CARD_WIDTH }}
      role="tooltip"
      onPointerEnter={onKeepOpen}
      onPointerLeave={onRequestClose}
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
          symbol: constituent.symbol,
          interval,
          tf: timeframe,
          symbols: [],
          indicators: {},
        }, window.location.origin);
      }}
    >
      <div className="symbol-card-head">
        <div className="symbol-card-id">
          <span className="symbol-card-sym">{constituent.symbol}</span>
          <SugarDot symbol={constituent.symbol} />
          <span className="symbol-card-tf">{timeframe}</span>
          <div className="symbol-card-interval" role="group" aria-label="Chart interval">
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
          <WatchlistLabels
            symbol={constituent.symbol}
            compact
            defaultsOnly
            className="symbol-card-watchlists"
          />
        </div>
        <span className="symbol-card-last mono">{num(constituent.last)}</span>
      </div>

      <div className="symbol-card-stats">
        <span>Wt <b>{(constituent.weight * 100).toFixed(2)}%</b></span>
        <span>Cap <b>{marketCap(constituent.marketCap)}</b></span>
        <span>Beta <b>{constituent.beta1y === null ? '—' : constituent.beta1y.toFixed(2)}</b></span>
        <span>1D contrib <b>{bps(constituent.contribution)}</b></span>
        <span>1D <b className={signClass(constituent.chg1d)}>{pct(constituent.chg1d)}</b></span>
        <span>1M <b className={signClass(constituent.chg1m)}>{pct(constituent.chg1m)}</b></span>
      </div>

      {loading && <div className="symbol-card-skel" aria-label="Loading chart" />}
      {error && <div className="symbol-card-empty">{error}</div>}
      {data && bars.length === 0 && (
        <div className="symbol-card-empty">No cached bars for {constituent.symbol}.</div>
      )}
      {data && bars.length > 0 && (
        <SymbolChart
          bars={bars}
          volumeAverage={volumeAverage}
          timeframe={timeframe}
          markers={markers}
        />
      )}

      <div className="symbol-card-foot">
        {data?.lastDate
          ? `${interval === 'weekly' ? 'Weekly' : 'Daily'} OHLCV · ${shortDate(data.lastDate)}`
          : `${interval === 'weekly' ? 'Weekly' : 'Daily'} OHLCV`}
        <span>Click the symbol for TradingView ↗</span>
      </div>
    </div>,
    document.body,
  );
}
