import { useEffect, useMemo, useRef, useState } from 'react';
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
import type { SeriesPoint } from '../../shared/index-engine.ts';
import { smaNullable } from '../../shared/indicators.ts';
import type { ScreenWatchAdd } from '../../shared/screen-watchlist.ts';
import { markerSession } from '../../shared/marker.ts';
import type { Constituent, IndexDetail, MaMode, Timeframe } from '../../shared/types.ts';
import { AVWAP_ANCHORS, type AvwapAnchor } from '../../shared/avwap.ts';
import { getIndex } from '../api.ts';
import { SugarDot } from '../watchlists.tsx';
import {
  buildChart,
  buildAtrPullback,
  buildAvwap,
  buildKst,
  buildDss,
  buildEfvr,
  buildMacd,
  buildRavi,
  buildRs,
  buildRtCore,
  buildTtm,
  buildZvr,
  detailAsOf,
  sliceRecord,
  type AtrPullbackData,
  type AvwapData,
  type KstData,
  type DssData,
  type EfvrData,
  type MacdData,
  type Overlay,
  type RaviData,
  type RsPoint,
  type RsiRocData,
  type RtCoreData,
  type TtmData,
  type ZvrData,
} from '../chart.ts';
import { bps, marketCap, num, pct, shortDate, signClass } from '../format.ts';
import { tradingViewUrl } from '../links.ts';
import { chartColors, overlayColor, useTheme, withAlpha, zvrColor } from '../theme.tsx';
import SymbolCard from './SymbolCard.tsx';
import { addTtmPane } from '../ttm.ts';
import { createRaviSeries } from '../ravi.ts';
import { chartLayout } from '../chart-layout.ts';

export interface ChartMarker {
  note: string;
  at: string;
  kind?: string;
}

const EMPTY_MARKERS: ChartMarker[] = [];
const EMPTY_WATCHLIST_ADDS: ScreenWatchAdd[] = [];

export function DetailChart({
  points,
  overlays,
  mode,
  macdData,
  dssData,
  rtData,
  ttmData,
  raviData,
  rsData,
  rsiRocData,
  zvrData,
  efvrData,
  avwapData,
  atrPullbackData,
  kstData,
  kstExtras = true,
  priceHeight = 380,
  volume = true,
  volumeData = null,
  marker = null,
  markers = EMPTY_MARKERS,
  watchlistAdds = EMPTY_WATCHLIST_ADDS,
}: {
  points: SeriesPoint[];
  overlays: Overlay[];
  mode: MaMode;
  macdData: MacdData | null;
  dssData: DssData | null;
  rtData: RtCoreData | null;
  ttmData?: TtmData | null;
  raviData?: RaviData | null;
  rsData: RsPoint[] | null;
  rsiRocData?: RsiRocData | null;
  zvrData?: ZvrData | null;
  efvrData?: EfvrData | null;
  avwapData?: AvwapData | null;
  atrPullbackData?: AtrPullbackData | null;
  kstData?: KstData | null;
  kstExtras?: boolean;
  priceHeight?: number;
  /** Draw a volume histogram pane under price, TradingView-style. */
  volume?: boolean;
  volumeData?: Array<{ d: string; v: number }> | null;
  marker?: { note: string; at: string } | null;
  markers?: ChartMarker[];
  watchlistAdds?: ScreenWatchAdd[];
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
    const showVolume = volume !== false && Boolean(volumeData && volumeData.length)
      && points.length > 0;
    const indicatorCount =
      (macdData ? 1 : 0)
      + (dssData ? 1 : 0)
      + (rtData ? 1 : 0)
      + (rsiRocData ? 1 : 0)
      + (rsData ? 1 : 0)
      + (zvrData ? 1 : 0)
      + (efvrData ? 1 : 0)
      + (atrPullbackData ? 1 : 0)
      + (kstData ? 1 : 0) + (ttmData ? 1 : 0) + (raviData ? 1 : 0);
    // Price is pane 0, volume (when shown) pane 1, indicators after that.
    const layout = chartLayout({
      priceHeight,
      volume: showVolume,
      indicatorCount,
    });
    const paneBase = layout.paneBase;
    const chart = createChart(host, {
      width: host.clientWidth || 480,
      height: layout.height,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      rightPriceScale: { borderColor: colors.border },
      timeScale: { borderColor: colors.border, timeVisible: false, rightOffset: 2 },
      crosshair: { mode: CrosshairMode.Normal },
    });

    if (watchlistAdds.length && points.length) {
      const firstVisible = points[0].d;
      const shadeByDate = new Map<string, string>();
      for (const add of watchlistAdds) {
        if (!add || add.date < firstVisible) continue;
        const point = points.find((item) => item.d >= add.date);
        if (!point || shadeByDate.has(point.d)) continue;
        shadeByDate.set(point.d, add.color || '#f59e0b');
      }
      const lows = points.map((point) => point.l).filter(Number.isFinite);
      const highs = points.map((point) => point.h).filter(Number.isFinite);
      if (shadeByDate.size && lows.length && highs.length) {
        const minLow = Math.min(...lows);
        const maxHigh = Math.max(...highs);
        const range = Math.max(maxHigh - minLow, 1e-6);
        const base = minLow - range * 0.25;
        const top = maxHigh + range * 0.25;
        const shade = chart.addSeries(HistogramSeries, {
          base,
          priceLineVisible: false,
          lastValueVisible: false,
          autoscaleInfoProvider: () => null,
        });
        shade.setData([...shadeByDate].map(([date, color]) => ({
          time: date as Time,
          value: top,
          color: withAlpha(color, 0.10),
        })));
      }
    }

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceLineVisible: false,
      lastValueVisible: false,
      // Guppy replaces price: hide the candles, keep only the 12 EMAs.
      visible: mode !== 'guppy',
    });

    candles.setData(
      points.map((p) => ({
        time: p.d,
        open: p.o,
        high: p.h,
        low: p.l,
        close: p.v,
      })),
    );

    if (showVolume && volumeData) {
      const openByDate = new Map(points.map((p) => [p.d, p.o]));
      const closeByDate = new Map(points.map((p) => [p.d, p.v]));
      const volumeSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceLineVisible: false,
        lastValueVisible: false,
      }, 1);
      volumeSeries.setData(volumeData.map((point) => ({
        time: point.d as Time,
        value: point.v,
        color: (closeByDate.get(point.d) ?? 0) >= (openByDate.get(point.d) ?? 0)
          ? withAlpha(colors.up, 0.55)
          : withAlpha(colors.down, 0.55),
      })));
      const average = smaNullable(volumeData.map((point) => point.v), 30);
      const averagePoints = volumeData
        .map((point, index) => ({ time: point.d as Time, value: average[index] }))
        .filter((point) => point.value !== null && point.value !== undefined)
        .map((point) => ({ time: point.time, value: point.value as number }));
      if (averagePoints.length) {
        chart.addSeries(LineSeries, {
          color: theme === 'dark' ? '#f0c36b' : '#b45309',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'volume' },
        }, 1).setData(averagePoints);
      }
    }

    if (avwapData) {
      const center = chart.addSeries(LineSeries, {
        color: '#f59e0b', lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
      });
      center.setData(avwapData.center.map((point) => ({ time: point.d, value: point.v })));
      for (const [key, alpha] of [['upper', .55], ['lower', .55]] as const) {
        const band = chart.addSeries(LineSeries, {
          color: withAlpha('#f59e0b', alpha), lineWidth: 1,
          priceLineVisible: false, lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        band.setData(avwapData[key].map((point) => ({ time: point.d, value: point.v })));
      }
    }

    const noteMarkers: ChartMarker[] = [...markers];
    if (marker?.note) {
      noteMarkers.push({ note: marker.note, at: marker.at, kind: 'analysis' });
    }
    const groupedMarkers = new Map<string, { notes: string[]; catalyst: boolean }>();
    for (const item of noteMarkers) {
      if (!item?.note) continue;
      if (item.kind === 'catalyst' && !item.at) continue;
      const markerTime = markerSession(points, item.at);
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
          text: group.notes.join(' · ').slice(0, 64),
          size: 1,
        });
      }
      createSeriesMarkers(candles, markersToDraw);
    }

    for (const overlay of overlays) {
      const line = chart.addSeries(LineSeries, {
        color: overlayColor(overlay.key, overlay.color, theme),
        lineWidth: mode === 'guppy' ? 1 : overlay.key === 'ma10' ? 1 : 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      line.setData(overlay.points.map((p) => ({ time: p.d, value: p.v })));
    }

    if (efvrData) {
      const paneIndex = paneBase + (zvrData ? 1 : 0);
      const values = [...efvrData.score, ...efvrData.upper, ...efvrData.lower]
        .map((point) => point.v);
      const low = Math.min(...values);
      const high = Math.max(...values);
      const padding = Math.max(0.1, (high - low) * 0.1);
      const floor = low - padding;
      const ceiling = high + padding;
      const pocket = new Map(
        efvrData.pocketPivot.map((point) => [point.d, point.value > 0]));
      const shade = chart.addSeries(
        HistogramSeries,
        {
          base: floor,
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        },
        paneIndex,
      );
      shade.setData(efvrData.accumulation
        .filter((point) => point.value > 0 || pocket.get(point.d))
        .map((point) => ({
          time: point.d,
          value: ceiling,
          color: pocket.get(point.d)
            ? 'rgba(7,141,252,0.25)' : 'rgba(234,179,8,0.16)',
        })));
      const score = chart.addSeries(
        LineSeries,
        { color: colors.macdLine, lineWidth: 2, priceLineVisible: false,
          lastValueVisible: false, crosshairMarkerVisible: false },
        paneIndex,
      );
      score.setData(efvrData.score.map((point) => ({ time: point.d, value: point.v })));
      const mid = chart.addSeries(
        LineSeries,
        { color: '#0de76f', lineWidth: 1, priceLineVisible: false,
          lastValueVisible: false, crosshairMarkerVisible: false },
        paneIndex,
      );
      mid.setData(efvrData.mid.map((point) => ({ time: point.d, value: point.v })));
      for (const [key, color] of [['upper', colors.border], ['lower', colors.border]] as const) {
        const line = chart.addSeries(
          LineSeries,
          { color, lineWidth: 1, priceLineVisible: false,
            lastValueVisible: false, crosshairMarkerVisible: false },
          paneIndex,
        );
        line.setData(efvrData[key].map((point) => ({ time: point.d, value: point.v })));
      }
    }

    if (macdData) {
      const histogram = chart.addSeries(
        HistogramSeries,
        {
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        },
        paneBase + (zvrData ? 1 : 0)
          + (efvrData ? 1 : 0),
      );
      histogram.setData(
        macdData.hist.map((p) => {
          const rgb = p.v >= 0 ? colors.macdHistUp : colors.macdHistDown;
          const alpha = p.accel === 'accelerating'
            ? 0.95
            : p.accel === 'decelerating' ? 0.3 : 0.65;
          return { time: p.d, value: p.v, color: `rgba(${rgb},${alpha})` };
        }),
      );

      const macdLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        paneBase + (zvrData ? 1 : 0)
          + (efvrData ? 1 : 0),
      );
      macdLine.setData(macdData.macd.map((p) => ({ time: p.d, value: p.v })));

      const signalLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdSignal,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        paneBase + (zvrData ? 1 : 0)
          + (efvrData ? 1 : 0),
      );
      signalLine.setData(macdData.signal.map((p) => ({ time: p.d, value: p.v })));
    }

    if (dssData) {
      const paneIndex = paneBase + (zvrData ? 1 : 0)
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0);
      const dssLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 0, minMove: 1 },
        },
        paneIndex,
      );
      dssLine.setData(dssData.dss.map((p) => ({ time: p.d, value: p.v })));
      dssLine.createPriceLine({
        price: 80,
        color: colors.up,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      });
      dssLine.createPriceLine({
        price: 20,
        color: colors.down,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      });

      const triggerLine = chart.addSeries(
        LineSeries,
        {
          color: colors.down,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 0, minMove: 1 },
        },
        paneIndex,
      );
      triggerLine.setData(dssData.trigger.map((p) => ({ time: p.d, value: p.v })));
    }

    if (rtData) {
      const paneIndex = paneBase + (zvrData ? 1 : 0)
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0) + (dssData ? 1 : 0);
      const momentum = [...rtData.short, ...rtData.long].map((p) => p.v);
      let min = Math.min(...momentum);
      let max = Math.max(...momentum);
      const padding = Math.max(1, (max - min) * 0.1);
      let floor = min - padding;
      let ceil = max + padding;
      if (floor === ceil) {
        floor -= 1;
        ceil += 1;
      }
      floor = Math.min(floor, -padding);
      ceil = Math.max(ceil, padding);

      const shade = chart.addSeries(
        HistogramSeries,
        {
          base: floor,
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: { type: 'price', precision: 0, minMove: 1 },
        },
        paneIndex,
      );
      shade.setData(
        rtData.rt.map((p) => ({
          time: p.d,
          value: ceil,
          color: p.v >= 1 ? colors.rtFillUp : colors.rtFillDown,
        })),
      );

      const rangeProvider = () => ({
        priceRange: { minValue: floor, maxValue: ceil },
      });
      const shortLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
          autoscaleInfoProvider: rangeProvider,
        },
        paneIndex,
      );
      shortLine.setData(
        rtData.short.map((p) => ({ time: p.d, value: p.v })),
      );

      const longLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdSignal,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
          autoscaleInfoProvider: rangeProvider,
        },
        paneIndex,
      );
      longLine.setData(rtData.long.map((p) => ({ time: p.d, value: p.v })));

      const squeezeDots = rtData.squeeze.filter((p) => p.state > 0);
      if (squeezeDots.length) {
        const dots = chart.addSeries(
          LineSeries,
          {
            lineVisible: false,
            pointMarkersVisible: true,
            pointMarkersRadius: 2.5,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: rangeProvider,
          },
          paneIndex,
        );
        dots.setData(squeezeDots.map((p) => ({
          time: p.d,
          value: 0,
          color: withAlpha(
            p.state >= 3
              ? colors.macdSignal
              : p.state === 2
                ? colors.down
                : colors.flat,
            0.65,
          ),
        })));
      }

      if (floor < 0 && ceil > 0) {
        shortLine.createPriceLine({
          price: 0,
          color: colors.zeroLine,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
        });
      }
    }

    if (rsiRocData) {
      const paneIndex = paneBase
        + (zvrData ? 1 : 0)
            + (efvrData ? 1 : 0)
        + (macdData ? 1 : 0)
        + (dssData ? 1 : 0)
        + (rtData ? 1 : 0);
      const rsiRocLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
        },
        paneIndex,
      );
      rsiRocLine.setData(
        rsiRocData.points.map((p) => ({ time: p.d, value: p.v })),
      );
      rsiRocLine.createPriceLine({
        price: 70,
        color: colors.up,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
      rsiRocLine.createPriceLine({
        price: 30,
        color: colors.down,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
    }

    if (rsData) {
      const paneIndex = paneBase
        + (zvrData ? 1 : 0)
            + (efvrData ? 1 : 0)
        + (macdData ? 1 : 0)
        + (dssData ? 1 : 0)
        + (rtData ? 1 : 0)
        + (rsiRocData ? 1 : 0);
      const rsLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
        },
        paneIndex,
      );
      rsLine.setData(rsData.map((p) => ({ time: p.d, value: p.v })));
      rsLine.createPriceLine({
        price: 100,
        color: colors.zeroLine,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      });
    }

    if (zvrData) {
      const paneIndex = paneBase;
      const zvrSeries = chart.addSeries(
        HistogramSeries,
        {
          base: 0,
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: { type: 'price', precision: 0, minMove: 1 },
        },
        paneIndex,
      );
      zvrSeries.setData(
        zvrData.points.map((p) => ({
          time: p.d,
          value: p.v,
          color: zvrColor(p.category, colors),
        })),
      );
    }

    if (atrPullbackData) {
      const paneIndex = paneBase
        + (zvrData ? 1 : 0)
            + (efvrData ? 1 : 0)
        + (macdData ? 1 : 0)
        + (dssData ? 1 : 0)
        + (rtData ? 1 : 0)
        + (rsiRocData ? 1 : 0)
        + (rsData ? 1 : 0);
      const atrLine = chart.addSeries(
        LineSeries,
        {
          color: colors.macdLine,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        },
        paneIndex,
      );
      atrLine.setData(
        atrPullbackData.atr.map((point) => ({ time: point.d, value: point.v })),
      );
      const averageLine = chart.addSeries(
        LineSeries,
        {
          color: withAlpha(colors.text, 0.5),
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        paneIndex,
      );
      averageLine.setData(
        atrPullbackData.average.map((point) => ({ time: point.d, value: point.v })),
      );
      for (const points of [atrPullbackData.upper, atrPullbackData.lower]) {
        const band = chart.addSeries(
          LineSeries,
          {
            color: withAlpha('#5b8cff', 0.55),
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        band.setData(points.map((point) => ({ time: point.d, value: point.v })));
      }
      for (const [points, color] of [
        [atrPullbackData.crawlThreshold, '#f59e0b'],
        [atrPullbackData.almostCrawlThreshold, '#22d3ee'],
      ] as const) {
        const threshold = chart.addSeries(
          LineSeries,
          {
            color: withAlpha(color, 0.75),
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        threshold.setData(points.map((point) => ({ time: point.d, value: point.v })));
      }
      if (atrPullbackData.events.length) {
        const eventGroups = new Map<string, Set<string>>();
        for (const event of atrPullbackData.events) {
          const kinds = eventGroups.get(event.d) || new Set<string>();
          kinds.add(event.kind);
          eventGroups.set(event.d, kinds);
        }
        const eventMarkers: SeriesMarker<Time>[] = [];
        for (const [date, kinds] of eventGroups) {
          const catalyst = kinds.has('pullback');
          eventMarkers.push({
            time: date as Time,
            position: 'aboveBar',
            shape: catalyst ? 'square' : 'circle',
            color: catalyst ? '#34d399' : kinds.has('crawl') ? '#f59e0b' : '#22d3ee',
            text: [...kinds].map((kind) => kind === 'crawl' ? 'C'
              : kind === 'pullback' ? 'P' : 'A').join(''),
            size: 1,
          });
        }
        createSeriesMarkers(atrLine, eventMarkers);
      }
    }

    if (kstData) {
      const paneIndex = paneBase
        + (zvrData ? 1 : 0)
            + (efvrData ? 1 : 0)
        + (macdData ? 1 : 0)
        + (dssData ? 1 : 0)
        + (rtData ? 1 : 0)
        + (rsiRocData ? 1 : 0)
        + (rsData ? 1 : 0)
        + (atrPullbackData ? 1 : 0);
      let histSeries: ReturnType<typeof chart.addSeries> | null = null;
      if (kstExtras) {
        histSeries = chart.addSeries(
          HistogramSeries,
          {
            base: 0,
            priceLineVisible: false,
            lastValueVisible: false,
            priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
          },
          paneIndex,
        );
        histSeries.setData(kstData.hist.map((point) => {
          const alpha = point.accel === 'accelerating'
            ? 0.95
            : point.accel === 'decelerating' ? 0.30 : 0.65;
          const rgb = point.v >= 0 ? colors.kstHistUp : colors.kstHistDown;
          return {
            time: point.d,
            value: point.v,
            color: `rgba(${rgb},${alpha})`,
          };
        }));
      }
      const kstLine = chart.addSeries(
        LineSeries,
        {
          color: '#009688',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        },
        paneIndex,
      );
      kstLine.setData(kstData.kst.map((point) => ({ time: point.d, value: point.v })));
      (histSeries || kstLine).createPriceLine({
        price: 0,
        color: colors.zeroLine,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
      const signalLine = chart.addSeries(
        LineSeries,
        {
          color: '#F44336',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        },
        paneIndex,
      );
      signalLine.setData(
        kstData.signal.map((point) => ({ time: point.d, value: point.v })),
      );
      if (kstExtras) {
        const pivots: SeriesMarker<Time>[] = [
          ...kstData.pivotHigh.map((point) => ({
            time: point.d as Time,
            position: 'aboveBar' as const,
            shape: 'arrowDown' as const,
            color: colors.down,
            text: '',
            size: 1,
          })),
          ...kstData.pivotLow.map((point) => ({
            time: point.d as Time,
            position: 'belowBar' as const,
            shape: 'arrowUp' as const,
            color: colors.up,
            text: '',
            size: 1,
          })),
        ];
        if (pivots.length) createSeriesMarkers(histSeries || kstLine, pivots);
      }
    }

    const ttmPane = chart.panes().length;
    if (ttmData) addTtmPane(chart, ttmData, ttmPane, false, theme);
    const raviPane = chart.panes().length;
    if (raviData) {
      const raviSeries = chart.addCustomSeries(createRaviSeries(), {
        color: colors.macdLine,
        backgroundUp: withAlpha(colors.up, 0.05),
        backgroundDown: withAlpha(colors.down, 0.05),
        alertBackground: theme === 'dark'
          ? 'rgba(245,158,11,0.10)' : 'rgba(217,119,6,0.08)',
        lineWidth: 3,
        priceLineVisible: false,
        lastValueVisible: false,
      }, raviPane);
      raviSeries.setData(raviData.points.map((point) => ({
        time: point.d as Time,
        value: point.v ?? undefined,
        color: point.color,
        posState: point.posState,
        alert: point.alert,
      })));
      raviSeries.createPriceLine({
        price: 0,
        color: colors.zeroLine,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: false,
      });
      const addRaviLine = (
        points: Array<{ d: string; v: number }>, color: string,
      ) => {
        const line = chart.addSeries(LineSeries, {
          color, lineWidth: 2, priceLineVisible: false,
          lastValueVisible: false, crosshairMarkerVisible: false,
        }, raviPane);
        line.setData(points.map((point) => ({
          time: point.d as Time, value: point.v,
        })));
      };
      addRaviLine(raviData.basis, colors.macdLine);
      addRaviLine(raviData.upper, colors.down);
      addRaviLine(raviData.lower, colors.up);

      const hmaColor = theme === 'dark'
        ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.55)';
      const hmaLine = chart.addSeries(LineSeries, {
        color: hmaColor, lineWidth: 2, priceLineVisible: false,
        lastValueVisible: false, crosshairMarkerVisible: false,
      }, raviPane);
      hmaLine.setData(raviData.hma.map((point) => ({
        time: point.d as Time, value: point.v,
      })));
      const pivotMarkers: SeriesMarker<Time>[] = [
        ...raviData.pivotHigh.map((point) => ({
          time: point.d as Time,
          position: 'atPriceMiddle' as const,
          shape: 'arrowDown' as const,
          color: colors.down,
          size: 0.5,
          price: point.v,
        })),
        ...raviData.pivotLow.map((point) => ({
          time: point.d as Time,
          position: 'atPriceMiddle' as const,
          shape: 'arrowUp' as const,
          color: colors.up,
          size: 0.5,
          price: point.v,
        })),
      ].sort((a, b) => String(a.time).localeCompare(String(b.time)));
      if (pivotMarkers.length) createSeriesMarkers(hmaLine, pivotMarkers);
    }
    const panes = chart.panes();
    if (ttmData) panes[ttmPane]?.setStretchFactor(0.2);
    if (raviData) panes[raviPane]?.setStretchFactor(0.3);
    const indicators = indicatorCount + (showVolume ? 1 : 0);
    const priceFactor = indicators ? Math.max(0.4, 1 - indicators * 0.2) : 1;
    if (panes[0]) panes[0].setStretchFactor(priceFactor);
    if (showVolume) panes[1]?.setStretchFactor(0.2);
    const zvrOffset = zvrData ? 1 : 0;
    if (zvrData && panes[paneBase]) panes[paneBase].setStretchFactor(0.2);
    if (efvrData) {
      const efvrPane = paneBase + zvrOffset;
      if (panes[efvrPane]) panes[efvrPane].setStretchFactor(0.2);
    }
    if (macdData) {
      const macdPane = paneBase + zvrOffset + (efvrData ? 1 : 0);
      if (panes[macdPane]) panes[macdPane].setStretchFactor(0.2);
    }
    if (dssData) {
      const dssPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0);
      if (panes[dssPane]) panes[dssPane].setStretchFactor(0.2);
    }
    if (rtData) {
      const rtPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0) + (dssData ? 1 : 0);
      if (panes[rtPane]) panes[rtPane].setStretchFactor(0.2);
    }
    if (rsiRocData) {
      const rsiPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0)
        + (dssData ? 1 : 0) + (rtData ? 1 : 0);
      if (panes[rsiPane]) panes[rsiPane].setStretchFactor(0.2);
    }
    if (rsData) {
      const rsPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0)
        + (dssData ? 1 : 0) + (rtData ? 1 : 0) + (rsiRocData ? 1 : 0);
      if (panes[rsPane]) panes[rsPane].setStretchFactor(0.2);
    }
    if (atrPullbackData) {
      const atrPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0)
        + (dssData ? 1 : 0) + (rtData ? 1 : 0)
        + (rsiRocData ? 1 : 0) + (rsData ? 1 : 0);
      if (panes[atrPane]) panes[atrPane].setStretchFactor(0.2);
    }
    if (kstData) {
      const kstPane = paneBase + zvrOffset
        + (efvrData ? 1 : 0) + (macdData ? 1 : 0)
        + (dssData ? 1 : 0) + (rtData ? 1 : 0)
        + (rsiRocData ? 1 : 0) + (rsData ? 1 : 0)
        + (atrPullbackData ? 1 : 0);
      if (panes[kstPane]) panes[kstPane].setStretchFactor(0.2);
    }

    chart.timeScale().fitContent();

    const observer = new ResizeObserver(() => {
      const el = hostRef.current;
      if (!el) return;
      chart.applyOptions({ width: el.clientWidth || 480 });
      chart.timeScale().fitContent();
    });
    observer.observe(host);

    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [points, overlays, mode, macdData, dssData, rtData, ttmData, raviData, rsData, rsiRocData, zvrData, efvrData, avwapData, atrPullbackData, kstData, kstExtras, priceHeight, volume, volumeData, marker?.note, marker?.at, markersKey, watchlistAdds, colors, theme]);

  return (
    <div
      className="detail-chart"
      ref={hostRef}
      data-dss={dssData ? 1 : 0}
      data-rt={rtData ? 1 : 0}
      data-ttm={ttmData ? 1 : 0}
      data-zvr={zvrData ? 1 : 0}
      data-efvr={efvrData ? 1 : 0}
      data-atr={atrPullbackData ? 1 : 0}
      data-kst={kstData ? 1 : 0}
    />
  );
}

function SortHeader({
  label,
  active,
  desc,
  onClick,
  align = 'right',
  title,
}: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
  align?: 'left' | 'right';
  title?: string;
}) {
  return (
    <th className={align === 'right' ? 'num' : ''}>
      <button
        type="button"
        className={active ? 'sort-active' : ''}
        onClick={onClick}
        title={title}
      >
        {label}
        {active && <span className="sort-arrow">{desc ? '↓' : '↑'}</span>}
      </button>
    </th>
  );
}

type SortKey =
  | 'weight'
  | 'chg1d'
  | 'chg1m'
  | 'contribution'
  | 'marketCap'
  | 'beta1y'
  | 'rsRating'
  | 'rsiRoc'
  | 'obvSpikeRsi'
  | 'symbol';

export default function DetailDrawer({
  id,
  initialTtm = false,
  asOf = null,
  tf,
  ma,
  macd,
  onMacd,
  dss,
  onDss,
  efvr,
  onEfvr,
  rt,
  onRt,
  rs,
  onRs,
  zvr,
  onZvr,
  onPrev,
  onNext,
  position,
  total,
  onClose,
}: {
  id: string;
  initialTtm?: boolean;
  asOf?: string | null;
  tf: Timeframe;
  ma: MaMode;
  macd: boolean;
  onMacd: (on: boolean) => void;
  dss: boolean;
  onDss: (on: boolean) => void;
  efvr: boolean;
  onEfvr: (on: boolean) => void;
  rt: boolean;
  onRt: (on: boolean) => void;
  rs: boolean;
  onRs: (on: boolean) => void;
  zvr: boolean;
  onZvr: (on: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  position: number;
  total: number;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<IndexDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [sortKey, setSortKey] = useState<SortKey>('beta1y');
  const [desc, setDesc] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [avwap, setAvwap] = useState(false);
  const [atrPullback, setAtrPullback] = useState(false);
  const [kst, setKst] = useState(false);
  const [kstExtras, setKstExtras] = useState(true);
  const [ttm, setTtm] = useState(initialTtm);
  useEffect(() => { setTtm(initialTtm); }, [initialTtm]);
  const [ravi, setRavi] = useState(false);
  const [avwapAnchor, setAvwapAnchor] = useState<AvwapAnchor>('1y-high');
  const [hovered, setHovered] = useState<{
    constituent: Constituent;
    anchor: DOMRect;
  } | null>(null);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);

  const cancelHide = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };

  const scheduleShow = (
    constituent: Constituent,
    el: HTMLElement,
    delay = 140,
  ) => {
    cancelHide();
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    showTimer.current = window.setTimeout(() => {
      showTimer.current = null;
      setHovered({ constituent, anchor: el.getBoundingClientRect() });
    }, delay);
  };

  const scheduleHide = () => {
    if (showTimer.current !== null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setHovered(null);
    }, 120);
  };

  useEffect(() => () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
  }, []);

  useEffect(() => {
    if (!hovered) return;
    const close = () => setHovered(null);
    // Arrow-key navigation focuses the next ticker, which scrolls it into
    // view. Keep the card pinned to the focused row while it is on screen;
    // a real scroll (wheel, scrollbar) still dismisses the card once the row
    // leaves the viewport.
    const onScroll = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.classList.contains('sym-link')) {
        const rect = active.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < window.innerHeight) {
          setHovered((prev) => (prev ? { ...prev, anchor: rect } : prev));
          return;
        }
      }
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [hovered === null]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    setHovered(null);
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setError(null);
    getIndex(id)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const viewDetail = useMemo(
    () => (detail && asOf ? detailAsOf(detail, asOf) ?? detail : detail),
    [detail, asOf],
  );

  const constituents = useMemo<Constituent[]>(() => {
    if (!detail) return [];
    const list = [...detail.constituents];
    const dir = desc ? -1 : 1;
    const tieBreak = (a: Constituent, b: Constituent) => {
      const byWeight = b.weight - a.weight;
      return byWeight !== 0 ? byWeight : a.symbol.localeCompare(b.symbol);
    };
    list.sort((a, b) => {
      if (sortKey === 'symbol') return a.symbol.localeCompare(b.symbol) * -dir;
      const av = a[sortKey] ?? null;
      const bv = b[sortKey] ?? null;
      if (av === null && bv === null) return tieBreak(a, b);
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av === bv) return tieBreak(a, b);
      return (av - bv) * dir;
    });
    return list;
  }, [detail, sortKey, desc]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setDesc((d) => !d);
    else {
      setSortKey(key);
      setDesc(true);
    }
  };

  // Arrow keys walk the constituent list even when the card was opened by
  // hovering (hovering never focuses the link). Focus is moved to the target
  // so the browser scrolls the row into view; the card is then set
  // synchronously to avoid racing the blur/hide timers.
  useEffect(() => {
    if (!detail) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const target = event.target;
      if (target instanceof HTMLElement
        && target.closest('input, select, textarea, [contenteditable="true"]')) return;

      const links = document.querySelectorAll<HTMLAnchorElement>('.sym-link');
      const focused = document.activeElement;
      let index = -1;
      if (focused instanceof HTMLAnchorElement && focused.classList.contains('sym-link')) {
        index = Array.from(links).indexOf(focused);
      } else if (hovered) {
        index = constituents.findIndex((c) => c.symbol === hovered.constituent.symbol);
      }
      if (index < 0) return;

      const next = index + (event.key === 'ArrowDown' ? 1 : -1);
      event.preventDefault();
      if (next < 0 || next >= constituents.length) return;
      const link = links[next];
      if (!link) return;

      cancelHide();
      if (showTimer.current !== null) {
        window.clearTimeout(showTimer.current);
        showTimer.current = null;
      }
      link.focus();
      setHovered({ constituent: constituents[next], anchor: link.getBoundingClientRect() });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail, constituents, hovered]);

  const windowed = useMemo(
    () => (viewDetail ? sliceRecord(viewDetail, tf) : { points: [], change: null }),
    [viewDetail, tf],
  );
  const chart = useMemo(
    () => (viewDetail ? buildChart(viewDetail, tf, ma) : { price: [], overlays: [] }),
    [viewDetail, tf, ma],
  );
  const macdData = useMemo(
    () => (viewDetail && macd ? buildMacd(viewDetail, tf) : null),
    [viewDetail, tf, macd],
  );
  const dssData = useMemo(
    () => (viewDetail && dss ? buildDss(viewDetail, tf) : null),
    [viewDetail, tf, dss],
  );
  const efvrData = useMemo(
    () => (viewDetail && efvr ? buildEfvr(viewDetail, tf) : null),
    [viewDetail, tf, efvr],
  );
  const avwapData = useMemo(
    () => (viewDetail && avwap ? buildAvwap(viewDetail, tf, avwapAnchor) : null),
    [viewDetail, tf, avwap, avwapAnchor],
  );
  const atrPullbackData = useMemo(
    () => (viewDetail && atrPullback ? buildAtrPullback(viewDetail, tf) : null),
    [viewDetail, tf, atrPullback],
  );
  const kstData = useMemo(
    () => (viewDetail && kst ? buildKst(viewDetail, tf) : null),
    [viewDetail, tf, kst],
  );
  const rtData = useMemo(
    () => (viewDetail && rt ? buildRtCore(viewDetail, tf) : null),
    [viewDetail, tf, rt],
  );
  const rsData = useMemo(
    () => (viewDetail && rs ? buildRs(viewDetail, tf) : null),
    [viewDetail, tf, rs],
  );
  const ttmData = useMemo(
    () => (viewDetail && ttm ? buildTtm(viewDetail, tf) : null),
    [viewDetail, tf, ttm],
  );
  const raviData = useMemo(
    () => (viewDetail && ravi ? buildRavi(viewDetail, tf) : null),
    [viewDetail, tf, ravi],
  );
  const zvrData = useMemo(
    () => (viewDetail && zvr ? buildZvr(viewDetail, tf) : null),
    [viewDetail, tf, zvr],
  );
  const upCount = viewDetail ? Math.round((viewDetail.stats.breadth ?? 0) * viewDetail.count) : 0;

  return (
    <div className="drawer-root">
      <div className="drawer-scrim" onClick={onClose} />
      <aside
        className={`drawer${expanded ? ' expanded' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={detail?.name ?? 'Index detail'}
      >
        <header className="drawer-head">
          <div className="drawer-head-main">
            <div>
              <div className="drawer-title">
                <span className="tile-ticker">{detail?.ticker ?? '…'}</span>
                <span className="drawer-name">{detail?.name ?? ''}</span>
                {detail?.sector && <span className="sector-tag">{detail.sector}</span>}
              </div>
              <div className="drawer-sub">
                {detail
                  ? `${detail.count} members · base 1000 on ${shortDate(detail.baseDate)}${
                    asOf && viewDetail ? ` · as of ${shortDate(viewDetail.lastDate)}` : ''
                  }`
                  : 'Loading…'}
              </div>
            </div>
            <div className="drawer-indicators">
              <button type="button" className={`drawer-macd${ttm ? ' active' : ''}`}
                onClick={() => setTtm(!ttm)} aria-pressed={ttm}
                title="TTM Squeeze · ATR-normalized momentum and compression">
                TTM Squeeze
              </button>
              <button
                type="button"
                className={`drawer-macd${macd ? ' active' : ''}`}
                onClick={() => onMacd(!macd)}
                aria-pressed={macd}
                title="MACD (12, 26, 9)"
              >
                MACD
              </button>
              <button
                type="button"
                className={`drawer-macd${dss ? ' active' : ''}`}
                onClick={() => onDss(!dss)}
                aria-pressed={dss}
                title="DSS Bressert (10, 9, 5)"
              >
                DSS
              </button>
              <button
                type="button"
                className={`drawer-macd${rs ? ' active' : ''}`}
                onClick={() => onRs(!rs)}
                aria-pressed={rs}
                title="Relative strength vs SPY"
              >
                RS
              </button>
            </div>
          </div>
          <div className="drawer-actions">
            <div className="drawer-nav" role="group" aria-label="Chart navigation">
              <button
                type="button"
                className="icon-btn drawer-nav-btn"
                onClick={onPrev}
                disabled={total < 2}
                aria-label="Previous chart"
                title="Previous chart (←)"
              >
                ‹
              </button>
              <span className="drawer-pos" aria-live="polite">
                {position > 0 ? `${position} / ${total}` : '—'}
              </span>
              <button
                type="button"
                className="icon-btn drawer-nav-btn"
                onClick={onNext}
                disabled={total < 2}
                aria-label="Next chart"
                title="Next chart (→)"
              >
                ›
              </button>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setExpanded((v) => !v)}
              aria-pressed={expanded}
              aria-label={expanded ? 'Collapse drawer' : 'Expand drawer'}
              title={expanded ? 'Collapse drawer' : 'Expand drawer'}
            >
              {expanded ? '⤡' : '⤢'}
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>

        {error && <div className="drawer-error">{error}</div>}

        {viewDetail && (
          <div className="drawer-body" ref={bodyRef}>
            <div className="drawer-pane drawer-overview">
            <div className="drawer-price">
              <span className="drawer-level mono">{viewDetail.series[viewDetail.series.length - 1][1].toFixed(2)}</span>
              <span className={`pill lg ${signClass(windowed.change)}`}>
                {pct(windowed.change)} <span className="pill-window">{tf}</span>
              </span>
            </div>

            <DetailChart
              key={expanded ? 'expanded' : 'normal'}
              points={chart.price}
              overlays={chart.overlays}
              mode={ma}
              macdData={macdData}
              dssData={dssData}
              efvrData={efvrData}
              avwapData={avwapData}
              rtData={rtData}
              ttmData={ttmData}
              raviData={raviData}
              rsData={rsData}
              zvrData={zvrData}
              atrPullbackData={atrPullbackData}
              kstData={kstData}
              kstExtras={kstExtras}
            />

            <div className="stat-grid">
              {[
                ['1D', viewDetail.stats.chg1d],
                ['1W', viewDetail.stats.chg1w],
                ['1M', viewDetail.stats.chg1m],
                ['3M', viewDetail.stats.chg3m],
                ['YTD', viewDetail.stats.ytd],
                ['1Y', viewDetail.stats.chg1y],
              ].map(([label, value]) => (
                <div className="stat-cell" key={label as string}>
                  <span className="stat-label">{label as string}</span>
                  <span className={`stat-value ${signClass(value as number)}`}>{pct(value as number)}</span>
                </div>
              ))}
              <div className="stat-cell">
                <span className="stat-label">Vol 1Y</span>
                <span className="stat-value">{viewDetail.stats.vol1y === null ? '—' : `${(viewDetail.stats.vol1y * 100).toFixed(0)}%`}</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">Max DD</span>
                <span className="stat-value down">{pct(viewDetail.stats.maxDrawdown)}</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">Breadth</span>
                <span className="stat-value">
                  {viewDetail.stats.breadth === null ? '—' : `${Math.round(viewDetail.stats.breadth * 100)}%`}
                </span>
              </div>
            </div>

            {viewDetail.stats.breadth !== null && (
              <div className="breadth">
                <div className="breadth-bar">
                  <div className="breadth-up" style={{ width: `${viewDetail.stats.breadth * 100}%` }} />
                </div>
                <div className="breadth-legend">
                  <span className="up">{upCount} up</span>
                  <span className="down">{viewDetail.count - upCount} down</span>
                </div>
              </div>
            )}

            </div>

            <div className="drawer-pane drawer-constituents">
              <div className="constituents-head">
                <span>Constituents</span>
                <span
                  className="constituents-count"
                  title={asOf
                    ? 'Constituent weights and indicator values are the current snapshot'
                    : undefined}
                >
                  {viewDetail.count} names{asOf ? ' · current' : ''}
                </span>
              </div>
              <div className="table-wrap">
              <table className="constituents">
                <thead>
                  <tr>
                    <SortHeader label="Symbol" active={sortKey === 'symbol'} desc={desc} onClick={() => toggleSort('symbol')} align="left" />
                    <SortHeader label="Wt" active={sortKey === 'weight'} desc={desc} onClick={() => toggleSort('weight')} />
                    <SortHeader label="Mkt Cap" active={sortKey === 'marketCap'} desc={desc} onClick={() => toggleSort('marketCap')} />
                    <SortHeader label="Beta 1Y" active={sortKey === 'beta1y'} desc={desc} onClick={() => toggleSort('beta1y')} />
                    <SortHeader
                      label="RS"
                      active={sortKey === 'rsRating'}
                      desc={desc}
                      onClick={() => toggleSort('rsRating')}
                      title="Relative-strength rating (1–99, percentile vs SPY). Hover a value for the raw score."
                    />
                    <SortHeader
                      label="RSI_ROC"
                      active={sortKey === 'rsiRoc'}
                      desc={desc}
                      onClick={() => toggleSort('rsiRoc')}
                      title="RSI(3) of ROC(1)"
                    />
                    <SortHeader
                      label="OBV RSI"
                      active={sortKey === 'obvSpikeRsi'}
                      desc={desc}
                      onClick={() => toggleSort('obvSpikeRsi')}
                      title="OBV spike RSI: RSI(2) of ROC(1) of RSI(3) of OBV. Yellow above 90."
                    />
                    <th className="num">Last</th>
                    <SortHeader label="1D" active={sortKey === 'chg1d'} desc={desc} onClick={() => toggleSort('chg1d')} />
                    <SortHeader label="1M" active={sortKey === 'chg1m'} desc={desc} onClick={() => toggleSort('chg1m')} />
                    <SortHeader label="1D contrib" active={sortKey === 'contribution'} desc={desc} onClick={() => toggleSort('contribution')} />
                  </tr>
                </thead>
                <tbody>
                  {constituents.map((c) => (
                    <tr key={c.symbol}>
                      <td className="sym">
                        <a
                          className="sym-link"
                          href={tradingViewUrl(c.symbol)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Open ${c.symbol} on TradingView`}
                          aria-label={`Open ${c.symbol} on TradingView`}
                          onPointerEnter={(e) => scheduleShow(c, e.currentTarget)}
                          onPointerLeave={scheduleHide}
                          onFocus={(e) => scheduleShow(c, e.currentTarget, 0)}
                          onBlur={scheduleHide}
                        >
                          {c.symbol}
                          <SugarDot symbol={c.symbol} />
                          <span className="ext" aria-hidden="true">
                            ↗
                          </span>
                        </a>
                      </td>
                      <td className="num dim">{(c.weight * 100).toFixed(2)}%</td>
                      <td className="num dim">{marketCap(c.marketCap)}</td>
                      <td className="num">{c.beta1y === null ? '—' : c.beta1y.toFixed(2)}</td>
                      <td
                        className={`num ${c.rsRating != null && c.rsRating >= 80 ? 'up' : c.rsRating != null && c.rsRating <= 20 ? 'down' : ''}`}
                        title={c.rsRating == null
                          ? 'No RS rating'
                          : `RS rating ${c.rsRating} · score ${c.rsScore == null ? '—' : c.rsScore.toFixed(1)}`}
                      >
                        {c.rsRating == null ? '—' : c.rsRating}
                      </td>
                      <td
                        className={`num ${c.rsiRoc != null && c.rsiRoc > 70 ? 'up' : c.rsiRoc != null && c.rsiRoc < 30 ? 'down' : ''}`}
                      >
                        {c.rsiRoc == null ? '—' : c.rsiRoc.toFixed(1)}
                      </td>
                      <td
                        className={`num ${c.obvSpikeRsi != null && c.obvSpikeRsi > 90 ? 'obv-spike' : ''}`}
                        title={c.obvSpikeRsi == null ? 'No OBV spike RSI' : `OBV spike RSI ${c.obvSpikeRsi.toFixed(1)}`}
                      >
                        {c.obvSpikeRsi == null ? '—' : c.obvSpikeRsi.toFixed(1)}
                      </td>
                      <td className="num">{num(c.last)}</td>
                      <td className={`num ${signClass(c.chg1d)}`}>{pct(c.chg1d)}</td>
                      <td className={`num ${signClass(c.chg1m)}`}>{pct(c.chg1m)}</td>
                      <td className={`num ${signClass(c.contribution)}`}>{bps(c.contribution)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {!detail && !error && <div className="drawer-skeleton" />}
      </aside>

      {hovered && (
        <SymbolCard
          key={hovered.constituent.symbol}
          constituent={hovered.constituent}
          anchor={hovered.anchor}
          timeframe={tf}
          onKeepOpen={cancelHide}
          onRequestClose={scheduleHide}
        />
      )}
    </div>
  );
}
