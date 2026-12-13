import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
} from 'lightweight-charts';
import type { IndexRecord, Timeframe } from '../../shared/types.ts';
import { sliceRecord } from '../chart.ts';
import { pct, signClass } from '../format.ts';
import { chartColors, useTheme } from '../theme.tsx';

const PALETTE = [
  '#5b8cff',
  '#2fbf71',
  '#ef4d5a',
  '#f2b544',
  '#a855f7',
  '#22d3ee',
  '#f472b6',
  '#84cc16',
  '#fb923c',
  '#38bdf8',
  '#e879f9',
  '#14b8a6',
  '#94a3b8',
];

export default function ComparePanel({ indexes, tf }: { indexes: IndexRecord[]; tf: Timeframe }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const data = useMemo(
    () =>
      indexes.map((record, i) => {
        const { points, change } = sliceRecord(record, tf);
        const base = points[0]?.v ?? 1;
        return {
          record,
          change,
          color: PALETTE[i % PALETTE.length],
          points: points.map((p) => ({ time: p.d, value: (p.v / base) * 100 })),
        };
      }),
    [indexes, tf],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = createChart(host, {
      width: host.clientWidth || 900,
      height: 440,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        attributionLogo: false,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      rightPriceScale: { borderColor: colors.border, scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { borderColor: colors.border },
      crosshair: { mode: CrosshairMode.Normal },
    });

    const map = new Map<string, ISeriesApi<'Line'>>();
    for (const item of data) {
      const series = chart.addSeries(LineSeries, {
        color: item.color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerRadius: 3,
        crosshairMarkerBorderColor: item.color,
        crosshairMarkerBackgroundColor: theme === 'light' ? '#ffffff' : '#0b0e14',
      });
      series.setData(item.points);
      map.set(item.record.id, series);
    }
    chart.timeScale().fitContent();

    chartRef.current = chart;
    seriesRef.current = map;

    const observer = new ResizeObserver(() => {
      const el = hostRef.current;
      if (!el) return;
      chart.applyOptions({ width: el.clientWidth || 900 });
    });
    observer.observe(host);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = new Map();
    };
  }, [data, theme, colors]);

  useEffect(() => {
    for (const [id, series] of seriesRef.current) {
      series.applyOptions({ visible: !hidden.has(id) });
    }
  }, [hidden]);

  return (
    <section className="compare">
      <div className="compare-head">
        <div>
          <h2>Relative performance</h2>
          <p>Every synthetic index rebased to 100 at the start of the window.</p>
        </div>
        <button type="button" className="btn ghost" onClick={() => setHidden(new Set())}>
          Show all
        </button>
      </div>

      <div className="compare-chart" ref={hostRef} />

      <div className="legend">
        {data.map((item) => {
          const off = hidden.has(item.record.id);
          return (
            <button
              key={item.record.id}
              type="button"
              className={`legend-item${off ? ' off' : ''}`}
              onClick={() => {
                setHidden((prev) => {
                  const next = new Set(prev);
                  if (next.has(item.record.id)) next.delete(item.record.id);
                  else next.add(item.record.id);
                  return next;
                });
              }}
            >
              <span className="legend-dot" style={{ background: item.color }} />
              <span className="legend-ticker">{item.record.ticker}</span>
              <span className={`legend-change ${signClass(item.change)}`}>{pct(item.change)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
