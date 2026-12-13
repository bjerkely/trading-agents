import { useEffect, useMemo, useRef } from 'react';
import {
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
} from 'lightweight-charts';
import type { RsiRocData } from '../chart.ts';
import { chartColors, useTheme } from '../theme.tsx';

/** Mini RSI(3)-of-ROC(1) oscillator with 70/30 guides. */
export default function MiniRocChart({
  data,
  height = 54,
}: {
  data: RsiRocData;
  height?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const key = useMemo(
    () => `${data.points.length}:${data.points.at(-1)?.d ?? ''}:`,
    [data],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = createChart(host, {
      width: host.clientWidth || 220,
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

    const rangeProvider = () => ({
      priceRange: { minValue: 0, maxValue: 100 },
    });
    const line = chart.addSeries(LineSeries, {
      color: colors.macdLine,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: rangeProvider,
    });
    line.setData(data.points.map((p) => ({ time: p.d, value: p.v })));
    line.createPriceLine({
      price: 70,
      color: colors.up,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
    });
    line.createPriceLine({
      price: 30,
      color: colors.down,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
    });

    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() => {
      const el = hostRef.current;
      if (!el) return;
      chart.applyOptions({ width: el.clientWidth || 220 });
      chart.timeScale().fitContent();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [height, key, data, theme, colors]);

  return <div className="minirtchart" ref={hostRef} style={{ height }} />;
}
