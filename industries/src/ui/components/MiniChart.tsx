import { useEffect, useMemo, useRef } from 'react';
import {
  AreaSeries,
  ColorType,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
} from 'lightweight-charts';
import type { SeriesPoint } from '../../shared/index-engine.ts';
import type { MaMode } from '../../shared/types.ts';
import type { Overlay } from '../chart.ts';
import { overlayColor, useTheme } from '../theme.tsx';

interface Props {
  price: SeriesPoint[];
  overlays: Overlay[];
  mode: MaMode;
  color: string;
  height?: number;
}

/**
 * Sparkline on lightweight-charts. The price area is hidden in Guppy mode,
 * leaving only the 12 EMA lines, as requested.
 */
export default function MiniChart({ price, overlays, mode, color, height = 92 }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const chartRef = useRef<IChartApi | null>(null);
  const areaRef = useRef<ISeriesApi<'Area'> | null>(null);
  const linesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());

  const structureKey = useMemo(() => overlays.map((o) => o.key).join(','), [overlays]);
  const dataKey = useMemo(
    () =>
      `${price.length}:${price[0]?.d ?? ''}:${price.at(-1)?.d ?? ''}:${price.at(-1)?.v ?? ''}:` +
      overlays.map((o) => `${o.key}:${o.points.length}:${o.points.at(-1)?.d ?? ''}`).join('|'),
    [price, overlays],
  );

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
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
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

    const area = chart.addSeries(AreaSeries, {
      lineColor: color,
      topColor: `${color}44`,
      bottomColor: `${color}00`,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const lines = new Map<string, ISeriesApi<'Line'>>();
    for (const overlay of overlays) {
      const line = chart.addSeries(LineSeries, {
        color: overlayColor(overlay.key, overlay.color, theme),
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      lines.set(overlay.key, line);
    }

    chartRef.current = chart;
    areaRef.current = area;
    linesRef.current = lines;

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
      chartRef.current = null;
      areaRef.current = null;
      linesRef.current = new Map();
    };
  }, [height, structureKey, theme]);

  useEffect(() => {
    const area = areaRef.current;
    const chart = chartRef.current;
    if (!area || !chart) return;

    area.applyOptions({
      visible: mode !== 'guppy',
      lineColor: color,
      topColor: `${color}44`,
      bottomColor: `${color}00`,
    });
    area.setData(price.map((p) => ({ time: p.d, value: p.v })));

    for (const [key, line] of linesRef.current) {
      const overlay = overlays.find((o) => o.key === key);
      if (!overlay) continue;
      line.applyOptions({ color: overlayColor(overlay.key, overlay.color, theme) });
      line.setData(overlay.points.map((p) => ({ time: p.d, value: p.v })));
    }

    chart.timeScale().fitContent();
  }, [dataKey, mode, color, price, overlays, theme]);

  return <div className="minichart" ref={hostRef} style={{ height }} />;
}
