import type { Bar } from '../src/shared/types.ts';

export class MassiveAccessError extends Error {}

function validBars(rows: Bar[]): Bar[] {
  const byDate = new Map(rows.filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(bar.d)
    && [bar.o, bar.h, bar.l, bar.c, bar.a].every((n) => Number.isFinite(n) && n > 0)
    && Number.isFinite(bar.v) && bar.v >= 0).map((bar) => [bar.d, bar]));
  const bars = [...byDate.values()].sort((a, b) => a.d.localeCompare(b.d));
  if (bars.length < 2) throw new Error('insufficient bars');
  return bars;
}

export async function fetchMassiveBars(
  symbol: string,
  request: typeof fetch = fetch,
  key = process.env.MASSIVE_API_KEY?.trim(),
): Promise<Bar[]> {
  if (!key) throw new Error('Massive requires the MASSIVE_API_KEY environment variable.');
  const end = new Date();
  const start = new Date(end.getTime() - 1830 * 86_400_000);
  let url: string | undefined = `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(symbol)}`
    + `/range/1/day/${start.toISOString().slice(0, 10)}/${end.toISOString().slice(0, 10)}`
    + '?adjusted=true&sort=asc&limit=50000';
  const rows: Bar[] = [];
  const seen = new Set<string>();
  while (url) {
    const parsed = new URL(url);
    if (parsed.origin !== 'https://api.massive.com' || parsed.username || parsed.password) {
      throw new Error('Invalid Massive pagination URL');
    }
    if (seen.has(url) || seen.size >= 100) throw new Error('Incomplete Massive pagination');
    seen.add(url);
    const res = await request(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if ([401, 403, 429].includes(res.status)) {
      throw new MassiveAccessError(`Massive HTTP ${res.status}; check API key, plan access or rate limit`);
    }
    if (!res.ok) throw new Error(`Massive HTTP ${res.status}`);
    const payload = await res.json() as {
      status?: string;
      next_url?: string;
      results?: Array<{ t: number; o: number; h: number; l: number; c: number; v?: number }>;
    };
    if (payload.status === 'ERROR' || payload.status === 'NOT_AUTHORIZED') {
      throw new MassiveAccessError('Massive request rejected; check API key and plan access');
    }
    for (const row of payload.results ?? []) {
      if (!Number.isFinite(row.t)) continue;
      const date = new Date(row.t);
      if (!Number.isFinite(date.getTime())) continue;
      rows.push({ d: date.toISOString().slice(0, 10), o: row.o, h: row.h,
        l: row.l, c: row.c, a: row.c, v: row.v ?? 0 });
    }
    url = payload.next_url;
  }
  return validBars(rows);
}

export async function fetchYahooBars(symbol: string, request: typeof fetch = fetch): Promise<Bar[]> {
  const res = await request(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5y&interval=1d`, {
    headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const payload = await res.json() as { chart?: { result?: Array<{
    timestamp?: number[];
    indicators?: { quote?: Array<Record<string, Array<number | null>>>;
      adjclose?: Array<{ adjclose: Array<number | null> }> };
  }> } };
  const result = payload.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  if (!quote) throw new Error('empty payload');
  return validBars((result?.timestamp ?? []).map((t, i) => ({
    d: new Date(t * 1000).toISOString().slice(0, 10),
    o: Number(quote.open?.[i]), h: Number(quote.high?.[i]),
    l: Number(quote.low?.[i]), c: Number(quote.close?.[i]),
    a: Number(result?.indicators?.adjclose?.[0]?.adjclose[i] ?? quote.close?.[i]),
    v: Number(quote.volume?.[i] ?? 0),
  })));
}
