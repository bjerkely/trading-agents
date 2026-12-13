import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { useWatchlists } from '../watchlists.tsx';
import { chartLabelLists } from '../../shared/watchlist-label-filter.ts';

export default function WatchlistLabels({
  symbol,
  compact = false,
  scroll = false,
  defaultsOnly = false,
  memberships = false,
  className = '',
}: {
  symbol: string;
  compact?: boolean;
  scroll?: boolean;
  defaultsOnly?: boolean;
  /** Offer defaults plus lists the symbol already belongs to (chart cards). */
  memberships?: boolean;
  className?: string;
}) {
  const { lists, toggle } = useWatchlists();
  if (!lists || !lists.length) return null;
  const visible = memberships
    ? chartLabelLists(lists, symbol)
    : lists.filter((list) => !list.system && (
      defaultsOnly ? !list.deletable : true
    ));
  if (!visible.length) return null;

  const classes = [
    'watchlist-labels',
    compact ? 'compact' : '',
    scroll ? 'scroll' : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <div className={classes} role="group" aria-label={`Watchlists for ${symbol}`}>
      {visible.map((list) => {
        const active = list.symbols.includes(symbol);
        const note = list.notes?.[symbol];
        const title = list.readOnly
          ? `Read-only · ${list.name}`
          : `${active ? 'Remove from' : 'Add to'} ${list.name}`
            + (note ? ` · ${note}` : '');
        const onClick = (event: MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          if (list.readOnly) return;
          void toggle(symbol, list.slot);
        };
        const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation();
          }
        };
        return (
          <button
            key={list.slot}
            type="button"
            className={compact
              ? `watchlist-dotmark${active ? ' active' : ''}`
              : `watchlist-chip${active ? ' active' : ''}`}
            style={{ '--chip': list.color } as CSSProperties}
            aria-pressed={active}
            aria-label={title}
            title={`${title} · ${list.name}`}
            disabled={Boolean(list.readOnly)}
            onClick={onClick}
            onKeyDown={onKeyDown}
          >
            {compact ? <span className="watchlist-dotmark-dot" /> : list.name}
          </button>
        );
      })}
    </div>
  );
}
