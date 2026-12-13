import { useEffect, useMemo, useRef } from 'react';
import {
  ColorType,
  HistogramSeries,
  LineSeries,
  createChart,
} from 'lightweight-charts';
import type { RtPoint, SqueezePoint } from '../chart.ts';
import { chartColors, useTheme, withAlpha } from '../theme.tsx';

interface Props {
  rt: RtPoint[];
  short: RtPoint[];
  long: RtPoint[];
  squeeze?: SqueezePoint[];
  height?: number;
}

function squeezeColor(state: number, colors: ReturnType<typeof chartColors>): string {
  if (state >= 3) return withAlpha(colors.macdSignal, 0.65);
  if (state === 2) return withAlpha(colors.down, 0.65);
  if (state === 1) return withAlpha(colors.flat, 0.65);
  return withAlpha(colors.up, 0.65);
}

/** Compact RT pane: momentum lines over the green/red RT regime tint. */
export default function MiniRtChart({ rt, short, long, squeeze = [], height = 54 }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const dataKey = useMemo(
    () =>
      `${rt.length}:${short.length}:${long.length}:${squeeze.length}:` +
      `${rt[0]?.d ?? ''}:${rt.at(-1)?.d ?? ''}:${short.at(-1)?.v ?? ''}:` +
      `${long.at(-1)?.v ?? ''}:${squeeze.at(-1)?.d ?? ''}`,
    [rt, short, long, squeeze],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const momentum = [...short, ...long].map((p) => p.v);
    let min = momentum.length ? Math.min(...momentum) : -1;
    let max = momentum.length ? Math.max(...momentum) : 1;
    const padding = Math.max(0.5, (max - min) * 0.1);
    let floor = min - padding;
    let ceil = max + padding;
    if (floor === ceil) {
      floor -= 1;
      ceil += 1;
    }
    floor = Math.min(floor, -padding);
    ceil = Math.max(ceil, padding);

    const chart = createChart(host, {
      width: host.clientWidth || 220,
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

    const shade = chart.addSeries(HistogramSeries, {
      base: floor,
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: { type: 'price', precision: 0, minMove: 1 },
    });
    shade.setData(
      rt.map((p) => ({
        time: p.d,
        value: ceil,
        color: p.v >= 1 ? colors.rtFillUp : colors.rtFillDown,
      })),
    );

    const rangeProvider = () => ({
      priceRange: { minValue: floor, maxValue: ceil },
    });
    const shortLine = chart.addSeries(LineSeries, {
      color: colors.macdLine,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: rangeProvider,
    });
    shortLine.setData(short.map((p) => ({ time: p.d, value: p.v })));

    const longLine = chart.addSeries(LineSeries, {
      color: colors.macdSignal,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: rangeProvider,
    });
    longLine.setData(long.map((p) => ({ time: p.d, value: p.v })));

    const squeezeDots = squeeze.filter((p) => p.state > 0);
    if (squeezeDots.length) {
      const dots = chart.addSeries(LineSeries, {
        lineVisible: false,
        pointMarkersVisible: true,
        pointMarkersRadius: 2.2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: rangeProvider,
      });
      dots.setData(squeezeDots.map((p) => ({
        time: p.d,
        value: 0,
        color: squeezeColor(p.state, colors),
      })));
    }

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
  }, [height, dataKey, rt, short, long, squeeze, colors]);

  return <div className="minirtchart" ref={hostRef} style={{ height }} />;
}
