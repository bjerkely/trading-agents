/**
 * External chart links.
 *
 * Bare symbols are used deliberately: TradingView resolves them server-side
 * (`/symbols/AAPL/` 301s to `NASDAQ-AAPL`). A handful of ADRs can resolve to a
 * foreign listing (e.g. SAP -> XETR), which is acceptable here; adding an
 * exchange argument later is a one-line change.
 */
export function tradingViewUrl(symbol: string): string {
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(symbol)}`;
}
