/** Shared with viewer/market_data.py: persist only the provider, never keys. */
import { readFileSync } from 'node:fs';

export const MARKET_SOURCES = ['massive', 'stockanalysis', 'nasdaq', 'yahoo'] as const;
export type MarketSource = typeof MARKET_SOURCES[number];

export function resolveMarketSource(configPath: string, override?: string): MarketSource {
  let source = override;
  if (!source) {
    try {
      source = JSON.parse(readFileSync(configPath, 'utf8')).source;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      source = 'stockanalysis';
    }
  }
  if (!MARKET_SOURCES.includes(source as MarketSource)) throw new Error('Unknown market data source');
  return source as MarketSource;
}
