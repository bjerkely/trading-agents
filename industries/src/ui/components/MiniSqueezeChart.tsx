import { useEffect, useMemo, useRef } from 'react';
import {
  ColorType,
  createChart,
} from 'lightweight-charts';
import type { TtmData } from '../chart.ts';
import { addTtmPane } from '../ttm.ts';
import { useTheme } from '../theme.tsx';

export default function MiniSqueezeChart({
  data,
  height = 64,
}: {
  data: TtmData;
  height?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const key = useMemo(
    () => `${data.points.length}:${data.points.at(-1)?.d ?? ''}`,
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

    addTtmPane(chart, data, 0, true, theme);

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
  }, [height, key, data, theme]);

  return <div className="minirtchart" ref={hostRef} style={{ height }} />;
}
