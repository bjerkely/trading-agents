import { useEffect, useMemo, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { SeriesPoint } from '../../shared/index-engine.ts';
import type { MaMode } from '../../shared/types.ts';
import type { Overlay } from '../chart.ts';
import { markerSession } from '../../shared/marker.ts';
import { chartColors, overlayColor, useTheme } from '../theme.tsx';

/** Compact candlestick chart with optional MA overlays for signal tiles. */
const EMPTY_MARKERS: Array<{ note: string; at: string; kind?: string }> = [];

export default function MiniCandleChart({
  points,
  overlays,
  mode,
  height = 96,
  markers = EMPTY_MARKERS,
}: {
  points: SeriesPoint[];
  overlays: Overlay[];
  mode: MaMode;
  height?: number;
  markers?: Array<{ note: string; at: string; kind?: string }>;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const dataKey = useMemo(
    () => overlays
      .map((o) => `${o.key}:${o.points.length}:${o.points.at(-1)?.d ?? ''}`)
      .join('|'),
    [overlays],
  );
  const markersKey = markers.map(
    (item) => `${item.kind || ''}:${item.at}:${item.note}`,
  ).join('\u0001');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = createChart(host, {
      width: host.clientWidth || 240,
      height,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: 'transparent',
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      leftPriceScale: { visible: false },
      rightPriceScale: { visible: false },
      timeScale: { visible: false, borderVisible: false },
      crosshair: {
        vertLine: { visible: false },
        horzLine: { visible: false },
      },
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

    const groupedMarkers = new Map<string, { notes: string[]; catalyst: boolean }>();
    for (const item of markers) {
      if (!item.note) continue;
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
          text: group.notes.join(' · ').slice(0, 40),
          size: 1,
        });
      }
      createSeriesMarkers(candles, markersToDraw);
    }

    for (const overlay of overlays) {
      const line = chart.addSeries(LineSeries, {
        color: overlayColor(overlay.key, overlay.color, theme),
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      line.setData(
        overlay.points.map((p) => ({ time: p.d, value: p.v })),
      );
    }

    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() => {
      const el = hostRef.current;
      if (!el) return;
      chart.applyOptions({ width: el.clientWidth || 240 });
      chart.timeScale().fitContent();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [points, overlays, mode, height, dataKey, markersKey, theme, colors]);

  return <div className="minicandle" ref={hostRef} style={{ height }} />;
}
