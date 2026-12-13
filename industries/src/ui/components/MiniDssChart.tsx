import { useEffect, useMemo, useRef } from 'react';
import {
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
} from 'lightweight-charts';
import type { DssData } from '../chart.ts';
import { chartColors, useTheme } from '../theme.tsx';

export default function MiniDssChart({
  data,
  height = 54,
}: {
  data: DssData;
  height?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const key = useMemo(
    () => `${data.dss.length}:${data.dss.at(-1)?.d ?? ''}:`,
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
    const dssLine = chart.addSeries(LineSeries, {
      color: colors.macdLine,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: rangeProvider,
    });
    dssLine.setData(data.dss.map((p) => ({ time: p.d, value: p.v })));
    dssLine.createPriceLine({
      price: 80,
      color: colors.up,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
    });
    dssLine.createPriceLine({
      price: 20,
      color: colors.down,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
    });

    const triggerLine = chart.addSeries(LineSeries, {
      color: colors.down,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: rangeProvider,
    });
    triggerLine.setData(data.trigger.map((p) => ({ time: p.d, value: p.v })));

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
