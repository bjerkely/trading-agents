/**
 * Tiny JSON + static server. No framework: one file.
 *
 *   GET  /api/meta               coverage + staleness
 *   GET  /api/indexes            all tiles (series + stats, no constituents)
 *   GET  /api/index/:id          one index with constituents
 *   GET  /api/symbol/:symbol     cached daily OHLCV for a hover card
 *   POST /api/refresh            run the pipeline in-process (single flight)
 *   GET  /api/refresh/status     progress for the running refresh
 */
import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { BARS_DIR, INDEXES_PATH, META_PATH, DIST_DIR } from '../../scripts/paths.ts';
import type {
  CompactBar,
  IndexesResponse,
  Meta,
  IndexDetail,
  SymbolBarsResponse,
} from '../shared/types.ts';
import { runRefresh } from '../../scripts/refresh.ts';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const SYMBOL_LIMIT = 260;
const SYMBOL_CACHE_MAX = 128;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

interface RefreshState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  done: number;
  total: number;
  result: unknown;
  error: string | null;
}

const refreshState: RefreshState = {
  running: false,
  startedAt: null,
  finishedAt: null,
  done: 0,
  total: 0,
  result: null,
  error: null,
};

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

const symbolCache = new Map<string, {
  mtimeMs: number;
  bars: CompactBar[];
  weekly: CompactBar[];
}>();

/** Daily OHLCV for one stock. `null` = unknown symbol, `'invalid'` = bad input. */
async function readSymbolBars(
  raw: string,
): Promise<SymbolBarsResponse | null | 'invalid'> {
  let symbol: string;
  try {
    symbol = decodeURIComponent(raw).trim().toUpperCase();
  } catch {
    return 'invalid';
  }
  if (!SYMBOL_RE.test(symbol)) return 'invalid';

  const file = path.join(BARS_DIR, `${symbol}.json`);
  if (!file.startsWith(BARS_DIR)) return 'invalid';

  let mtimeMs: number;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }

  let cached = symbolCache.get(symbol);
  if (!cached || cached.mtimeMs !== mtimeMs) {
    const rawFile = await readJson<{ bars?: CompactBar[]; weekly?: CompactBar[] }>(file);
    cached = {
      mtimeMs,
      bars: Array.isArray(rawFile.bars) ? rawFile.bars : [],
      weekly: Array.isArray(rawFile.weekly) ? rawFile.weekly : [],
    };
    symbolCache.set(symbol, cached);
    while (symbolCache.size > SYMBOL_CACHE_MAX) {
      const oldest = symbolCache.keys().next().value;
      if (oldest === undefined) break;
      symbolCache.delete(oldest);
    }
  }

  const trimmed = cached.bars.slice(-SYMBOL_LIMIT);
  return {
    symbol,
    lastDate: trimmed.length ? trimmed[trimmed.length - 1][0] : null,
    bars: trimmed,
    weekly: cached.weekly.slice(-SYMBOL_LIMIT),
  };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function startRefresh(force = true): Promise<RefreshState> {
  if (refreshState.running) return refreshState;
  refreshState.running = true;
  refreshState.startedAt = new Date().toISOString();
  refreshState.finishedAt = null;
  refreshState.done = 0;
  refreshState.total = 0;
  refreshState.error = null;
  refreshState.result = null;

  // Fire and forget: the UI polls /api/refresh/status.
  void (async () => {
    try {
      const result = await runRefresh({
        force,
        onProgress: (done, total) => {
          refreshState.done = done;
          refreshState.total = total;
        },
      });
      refreshState.result = result;
      if (result.error) refreshState.error = result.error;
    } catch (err) {
      refreshState.error = (err as Error).message;
    } finally {
      refreshState.running = false;
      refreshState.finishedAt = new Date().toISOString();
    }
  })();

  return refreshState;
}

async function serveStatic(res: http.ServerResponse, urlPath: string): Promise<boolean> {
  if (!existsSync(DIST_DIR)) return false;
  const safe = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(DIST_DIR, safe);
  if (!file.startsWith(DIST_DIR)) return false;
  try {
    const info = await stat(file);
    if (info.isDirectory()) file = path.join(file, 'index.html');
  } catch {
    file = path.join(DIST_DIR, 'index.html');
  }
  if (!existsSync(file)) return false;
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
  });
  createReadStream(file).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname === '/api/meta') {
      if (!existsSync(META_PATH)) return sendJson(res, 503, { error: 'No data yet. Run: npm run refresh' });
      return sendJson(res, 200, await readJson<Meta>(META_PATH));
    }

    if (pathname === '/api/indexes') {
      if (!existsSync(INDEXES_PATH)) return sendJson(res, 503, { error: 'No data yet. Run: npm run refresh' });
      const raw = await readJson<{
        meta: Meta;
        details: IndexDetail[];
      }>(INDEXES_PATH);
      const body: IndexesResponse = {
        meta: raw.meta,
        indexes: raw.details.map(({ constituents, ...rest }) => rest),
      };
      return sendJson(res, 200, body);
    }

    if (pathname.startsWith('/api/index/')) {
      const id = decodeURIComponent(pathname.slice('/api/index/'.length));
      if (!existsSync(INDEXES_PATH)) return sendJson(res, 503, { error: 'No data yet' });
      const raw = await readJson<{ details: IndexDetail[] }>(INDEXES_PATH);
      const found = raw.details.find((d) => d.id === id || d.ticker.toLowerCase() === id.toLowerCase());
      if (!found) return sendJson(res, 404, { error: `Unknown index: ${id}` });
      return sendJson(res, 200, found);
    }

    // The UI always calls /api/industries/*; keep the bare alias for the
    // original standalone API contract.
    for (const prefix of ['/api/industries/symbol/', '/api/symbol/']) {
      if (pathname.startsWith(prefix)) {
        const result = await readSymbolBars(pathname.slice(prefix.length));
        if (result === 'invalid') {
          return sendJson(res, 400, { error: 'invalid symbol' });
        }
        if (result === null) {
          return sendJson(res, 404, { error: 'no cached bars' });
        }
        return sendJson(res, 200, result);
      }
    }

    if (pathname === '/api/refresh' && req.method === 'POST') {
      const state = await startRefresh();
      return sendJson(res, state.running ? 202 : 409, state);
    }

    if (pathname === '/api/refresh/status') {
      return sendJson(res, 200, refreshState);
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, uptime: process.uptime() });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    if (await serveStatic(res, pathname)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>Industry dashboard</title>' +
        '<body style="font:14px system-ui;background:#0a0c10;color:#e6e8ee;padding:40px">' +
        '<h1>Frontend not built</h1><p>Run <code>npm run dev</code> (Vite on :5173) or <code>npm run build</code> first.</p>',
    );
    return;
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { error: (err as Error).message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Industry dashboard API listening on http://${HOST}:${PORT}`);
});
