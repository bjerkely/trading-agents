/**
 * Pane geometry shared by the watchlist/stock detail chart.
 *
 * Price is pane 0, an optional volume pane sits at 1, and indicator panes
 * follow. The viewer's Stocks chart uses the same 92 px per pane so both
 * surfaces line up.
 */
export const PANE_HEIGHT = 92;

export interface ChartLayout {
  /** Index of the first indicator pane. */
  paneBase: number;
  /** Number of panes below price (volume included). */
  paneCount: number;
  height: number;
}

export function chartLayout(options: {
  priceHeight: number;
  volume: boolean;
  indicatorCount: number;
}): ChartLayout {
  const volume = Boolean(options.volume) ? 1 : 0;
  const indicatorCount = Math.max(0, options.indicatorCount);
  const paneCount = indicatorCount + volume;
  return {
    paneBase: 1 + volume,
    paneCount,
    height: options.priceHeight + paneCount * PANE_HEIGHT,
  };
}
