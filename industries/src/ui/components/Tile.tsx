import { useMemo } from 'react';
import type { IndexRecord, MaMode, Timeframe } from '../../shared/types.ts';
import { pct, signClass } from '../format.ts';
import { buildChart } from '../chart.ts';
import MiniChart from './MiniChart.tsx';
import { chartColors, useTheme } from '../theme.tsx';

interface Props {
  record: IndexRecord;
  tf: Timeframe;
  ma: MaMode;
  heat: boolean;
  onSelect: (id: string) => void;
  style?: React.CSSProperties;
}

export default function Tile({ record, tf, ma, heat, onSelect, style }: Props) {
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const { price, overlays } = useMemo(() => buildChart(record, tf, ma), [record, tf, ma]);
  const change = price.length > 1 ? price[price.length - 1].v / price[0].v - 1 : null;
  const cls = signClass(change);
  const color = cls === 'up' ? colors.up : cls === 'down' ? colors.down : colors.flat;
  const level = record.series[record.series.length - 1][1];

  const heatStyle = heat
    ? ({
        '--heat': color,
        '--heat-alpha': String(Math.min(0.22, 0.05 + Math.abs(change ?? 0) * 1.6)),
      } as React.CSSProperties)
    : undefined;

  return (
    <button
      type="button"
      className={`tile ${cls}${heat ? ' heat' : ''}${ma === 'guppy' ? ' guppy' : ''}`}
      style={{ ...heatStyle, ...style }}
      onClick={() => onSelect(record.id)}
      title={`${record.ticker} — ${record.name} (${record.count} members)`}
    >
      <div className="tile-top">
        <div className="tile-id">
          <span className="tile-ticker">{record.ticker}</span>
          <span className="tile-name">{record.name}</span>
          <span className="tile-sector">{record.sector}</span>
        </div>
        <span className={`pill ${cls}`}>{pct(change)}</span>
      </div>

      <div className="tile-level">
        <span className="mono">{level.toFixed(2)}</span>
        <span className="tile-members">{record.count} names</span>
      </div>

      <MiniChart price={price} overlays={overlays} mode={ma} color={color} height={150} />

      <div className="tile-stats">
        <div>
          <span className="stat-label">1D</span>
          <span className={`stat-value ${signClass(record.stats.chg1d)}`}>{pct(record.stats.chg1d)}</span>
        </div>
        <div>
          <span className="stat-label">1M</span>
          <span className={`stat-value ${signClass(record.stats.chg1m)}`}>{pct(record.stats.chg1m)}</span>
        </div>
        <div>
          <span className="stat-label">YTD</span>
          <span className={`stat-value ${signClass(record.stats.ytd)}`}>{pct(record.stats.ytd)}</span>
        </div>
        <div>
          <span className="stat-label">Breadth</span>
          <span className="stat-value">{record.stats.breadth === null ? '—' : `${Math.round(record.stats.breadth * 100)}%`}</span>
        </div>
      </div>
    </button>
  );
}
