import { useEffect, useMemo, useRef } from 'react';
import {
  ColorType,
  HistogramSeries,
  LineSeries,
  createChart,
} from 'lightweight-charts';
import type { MacdData } from '../chart.ts';
import { chartColors, useTheme } from '../theme.tsx';

export default function MiniMacdChart({
  data,
  height = 54,
}: {
  data: MacdData;
  height?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const key = useMemo(
    () => `${data.macd.length}:${data.macd.at(-1)?.d ?? ''}:`,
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

    const hist = chart.addSeries(HistogramSeries, {
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    hist.setData(
      data.hist.map((p) => ({
        time: p.d,
        value: p.v,
        color: `rgba(${p.v >= 0 ? colors.macdHistUp : colors.macdHistDown},${
          p.accel === 'accelerating' ? 0.95
            : p.accel === 'decelerating' ? 0.3 : 0.65
        })`,
      })),
    );

    const macdLine = chart.addSeries(LineSeries, {
      color: colors.macdLine,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    macdLine.setData(data.macd.map((p) => ({ time: p.d, value: p.v })));
    const signalLine = chart.addSeries(LineSeries, {
      color: colors.macdSignal,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    signalLine.setData(data.signal.map((p) => ({ time: p.d, value: p.v })));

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
