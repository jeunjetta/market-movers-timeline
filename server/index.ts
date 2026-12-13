/**
 * Runtime HTTP & API Server (`server/index.ts`)
 *
 * Serves:
 * - `GET    /api/health`                      -> Server & model health check, market event count, `meta`, `db` (DuckDB / MotherDuck status)
 * - `GET    /api/market/graph`                -> Full market graph dataset (+ `meta`: sync times, schema & build version)
 * - `GET    /api/market/tickers`              -> Curated multi-ticker registry (strict allowlist)
 * - `GET    /api/market/prices`               -> Cached columnar price series (`?tickers=&from=&to=&interval=`)
 * - `GET    /api/market/stream`               -> SSE stream: `init` (on connect) then `update` (every change), both carrying `meta`
 * - `POST   /api/market/events`               -> Add a market event (with optional links)
 * - `DELETE /api/market/events/:id`           -> Delete a market event
 * - `POST   /api/market/edges`                -> Add a causal relationship edge
 * - `DELETE /api/market/edges/:id`            -> Delete a causal relationship edge
 * - `POST   /api/market/entity-relations`     -> Add an entity relationship
 * - `DELETE /api/market/entity-relations/:id` -> Delete an entity relationship
 * - `POST   /api/market/import`               -> Import events from a CSV/XLSX/JSON upload
 * - `POST   /api/market/sync-config`          -> Save live auto-sync feed URL and interval
 * - `POST   /api/market/sync-now`             -> Trigger an immediate sync from the configured feed
 * - `POST   /api/market/sync-source`          -> Configure and immediately sync the live feed
 * - `POST   /api/market/reset`                -> Reset the dataset to the bundled seed spreadsheet
 * - `POST   /api/market/research`             -> Gemini online research for a market event
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServerConfig, resolveRuntimeApiKey, type ServerConfig } from './config.js';
import { buildMeta, withMeta } from './build-meta.js';
import { CURRENT_SCHEMA_VERSION, marketGraphStore } from './market-graph-store.js';
import { researchMarketEventOnline } from './market-research.js';
import {
  getDefaultPriceService,
  parsePricesQuery,
  type MultiTickerPriceService,
} from './multi-ticker-price-service.js';
import { listTickers } from './ticker-registry.js';
import { getDefaultDuckDbStore, closeDefaultDuckDbStore, type DbHealth } from './duckdb-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(APP_ROOT, 'dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ico': 'image/x-icon',
};


/** Dataset plus freshness/build metadata, as served by the graph endpoint and SSE stream. */
function datasetWithMeta() {
  return withMeta({
    dataset: marketGraphStore.getDataset(),
    pricesFetchedAt: marketGraphStore.getPricesFetchedAt(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
}

function buildCorsHeaders(req?: http.IncomingMessage): Record<string, string> {
  const origin = req?.headers?.origin;
  if (origin && typeof origin === 'string') {
    try {
      const parsed = new URL(origin);
      const h = parsed.hostname.toLowerCase();
      const appUrl = (process.env.APP_URL || '').trim();
      let allowed =
        parsed.protocol === 'https:' &&
        (h === 'ai.studio' || h.endsWith('.ai.studio') || h === 'aistudio.google.com');
      if (!allowed && appUrl) {
        try {
          allowed = parsed.origin === new URL(appUrl).origin;
        } catch {
          // Ignore malformed APP_URL
        }
      }
      if (allowed) {
        return {
          'Access-Control-Allow-Origin': origin,
          'Vary': 'Origin',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        };
      }
    } catch {
      // Ignore malformed origin header
    }
  }
  return {};
}

export function sendJson(res: http.ServerResponse, statusCode: number, body: unknown, req?: http.IncomingMessage): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildCorsHeaders(req),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > 35 * 1024 * 1024) {
        reject(new Error('Request body too large (exceeds 35MB limit).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === 'object' && parsed !== null) {
          resolve(parsed as Record<string, unknown>);
        } else {
          resolve({});
        }
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}


export interface ApiHandlerOptions {
  config?: ServerConfig;
  /** Multi-ticker price service (injectable for tests); defaults to the shared process-wide service. */
  priceService?: MultiTickerPriceService;
  /** Database health source for `/api/health` (injectable for tests); defaults to the shared DuckDB / MotherDuck store. */
  dbStore?: { getHealth(): Promise<DbHealth> };
}

/** Cache policy for successful multi-ticker price responses. */
export const MARKET_PRICES_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=600';

function sendCacheableJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  cacheControl: string,
  req?: http.IncomingMessage
): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildCorsHeaders(req),
    'Cache-Control': cacheControl,
  });
  res.end(JSON.stringify(body));
}

/**
 * Create a reusable HTTP API handler for `/api/*` endpoints.
 * Returns `true` if the request matched an API route and was handled, `false` otherwise.
 */
export function createApiHandler(
  options?: ApiHandlerOptions
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  const initialConfig = options?.config ?? loadServerConfig();

  function getEffectiveConfig(): ServerConfig {
    if (options?.config !== undefined) {
      return initialConfig;
    }
    const freshKey = resolveRuntimeApiKey();
    if (freshKey && freshKey !== initialConfig.apiKey) {
      return {
        ...initialConfig,
        apiKey: freshKey,
        hasApiKey: true,
      };
    }
    return initialConfig;
  }

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith('/api/')) {
      return false;
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req));
      res.end();
      return true;
    }

    const config = getEffectiveConfig();

    // 1. GET /api/health
    if (pathname === '/api/health' && method === 'GET') {
      const store = options?.dbStore ?? getDefaultDuckDbStore();
      const db = await store.getHealth();
      let v2Counts: Record<string, number> | undefined;
      if (db.connected && 'getV2TableCounts' in store) {
        try {
          v2Counts = await (store as import('./duckdb-store.js').DuckDbStore).getV2TableCounts();
        } catch {
          // Non-fatal: v2Counts stays undefined
        }
      }
      sendJson(
        res,
        200,
        {
          ok: true,
          status: 'ok',
          model: config.modelName,
          hasApiKey: config.hasApiKey,
          marketEventsCount: marketGraphStore.getDataset().events.length,
          db: v2Counts ? { ...db, v2Counts } : db,
          meta: buildMeta({
            dataset: marketGraphStore.getDataset(),
            pricesFetchedAt: marketGraphStore.getPricesFetchedAt(),
            schemaVersion: CURRENT_SCHEMA_VERSION,
          }),
        },
        req
      );
      return true;
    }

    // --- Multi-ticker price feed (additive; graph + SSE below are unchanged) ---
    if (pathname === '/api/market/tickers' && method === 'GET') {
      sendCacheableJson(res, 200, { tickers: listTickers() }, 'public, max-age=3600', req);
      return true;
    }

    if (pathname === '/api/market/prices' && method === 'GET') {
      const parsed = parsePricesQuery(parsedUrl.searchParams, Date.now());
      if (!parsed.ok) {
        sendJson(res, 400, { error: parsed.error }, req);
        return true;
      }
      const service = options?.priceService ?? getDefaultPriceService();
      const { tickers, fromMs, toMs, interval } = parsed.query;
      const body = await service.getMany(tickers, fromMs, toMs, interval);
      if (body.series.length === 0) {
        sendJson(res, 502, body, req);
        return true;
      }
      sendCacheableJson(res, 200, body, MARKET_PRICES_CACHE_CONTROL, req);
      return true;
    }

    // --- MarketMoversTimeline Graph & Live Sync API ---
    if (pathname === '/api/market/graph' && method === 'GET') {
      sendJson(res, 200, datasetWithMeta(), req);
      return true;
    }

    if (pathname === '/api/market/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...buildCorsHeaders(req),
      });
      res.write(`event: init\ndata: ${JSON.stringify(datasetWithMeta())}\n\n`);

      const unsubscribe = marketGraphStore.subscribe(() => {
        res.write(`event: update\ndata: ${JSON.stringify(datasetWithMeta())}\n\n`);
      });

      const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
      }, 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
      return true;
    }

    if (pathname === '/api/market/events' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const eventInput = (typeof body.event === 'object' && body.event !== null
          ? body.event
          : body) as Record<string, unknown>;
        const title = String(eventInput.title ?? '').trim();
        const date = String(eventInput.date ?? '').trim();
        if (!title || !date) {
          sendJson(res, 400, { error: 'Both `title` and `date` are required.' }, req);
          return true;
        }
        const links = Array.isArray(body.links)
          ? (body.links as Array<{
              targetEventId: string;
              direction: 'outgoing' | 'incoming';
              type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
              label: string;
              strength?: 1 | 2 | 3;
            }>)
          : [];
        const result = marketGraphStore.addEvent(
          {
            ...eventInput,
            title,
            date,
          },
          links
        );
        sendJson(res, 201, result, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to add market event.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname.startsWith('/api/market/events/') && method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/market/events/'.length)).trim();
      if (!id) {
        sendJson(res, 400, { error: 'Missing event ID.' }, req);
        return true;
      }
      const dataset = marketGraphStore.deleteEvent(id);
      sendJson(res, 200, { ok: true, dataset }, req);
      return true;
    }

    if (pathname === '/api/market/edges' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const source = String(body.source ?? '').trim();
        const target = String(body.target ?? '').trim();
        const type = String(body.type ?? 'preceded').trim() as
          | 'triggered'
          | 'amplified'
          | 'preceded'
          | 'mitigated';
        const label = String(body.label ?? '').trim();
        const strength = (Number(body.strength ?? 2) || 2) as 1 | 2 | 3;
        const notes = typeof body.notes === 'string' ? body.notes : undefined;
        const dataset = marketGraphStore.addEdge({ source, target, type, label, strength, notes });
        sendJson(res, 201, { ok: true, dataset }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to add relationship edge.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname.startsWith('/api/market/edges/') && method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/market/edges/'.length)).trim();
      if (!id) {
        sendJson(res, 400, { error: 'Missing edge ID.' }, req);
        return true;
      }
      const dataset = marketGraphStore.deleteEdge(id);
      sendJson(res, 200, { ok: true, dataset }, req);
      return true;
    }

    if (pathname === '/api/market/entity-relations' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const sourceEntity = String(body.sourceEntity ?? '').trim();
        const targetEntity = String(body.targetEntity ?? '').trim();
        const type = String(body.type ?? 'acquaintance_of').trim() as
          | 'affiliated_with'
          | 'acquaintance_of'
          | 'competes_with'
          | 'collaborates_with';
        const label = String(body.label ?? '').trim();
        const sourceType = body.sourceType as 'organisation' | 'person' | 'regulator' | 'market_group' | undefined;
        const targetType = body.targetType as 'organisation' | 'person' | 'regulator' | 'market_group' | undefined;
        const dataset = marketGraphStore.addEntityRelation({
          sourceEntity,
          targetEntity,
          sourceType,
          targetType,
          type,
          label,
        });
        sendJson(res, 201, { ok: true, dataset }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to add entity relationship.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname.startsWith('/api/market/entity-relations/') && method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/market/entity-relations/'.length)).trim();
      if (!id) {
        sendJson(res, 400, { error: 'Missing entity relation ID.' }, req);
        return true;
      }
      const dataset = marketGraphStore.deleteEntityRelation(id);
      sendJson(res, 200, { ok: true, dataset }, req);
      return true;
    }

    if (pathname === '/api/market/import' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        // The Ledger upload sends `filename`, `contentBase64`, and `replaceExisting`.
        // The documented API sends `fileName`, `content`, `isBase64`, and `mode`.
        const fileName = String(
          (typeof body.fileName === 'string' && body.fileName) ||
            (typeof body.filename === 'string' && body.filename) ||
            'import.csv'
        ).trim();
        const explicitContent = typeof body.content === 'string' ? body.content : '';
        const contentBase64 = typeof body.contentBase64 === 'string' ? body.contentBase64 : '';
        const content = explicitContent || contentBase64;
        const isBase64 = Boolean(body.isBase64) || (!explicitContent && contentBase64.length > 0);
        const mode = body.mode === 'replace' || body.replaceExisting === true ? 'replace' : 'merge';
        if (!content) {
          sendJson(res, 400, { error: 'Missing file content for import.' }, req);
          return true;
        }
        const result = marketGraphStore.importFromBuffer(fileName, content, isBase64, mode);
        sendJson(res, 200, { ok: true, ...result }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to parse imported file.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname === '/api/market/sync-config' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const feedUrl = typeof body.feedUrl === 'string' ? body.feedUrl : null;
        const autoRefreshMinutes = Number(body.autoRefreshMinutes ?? 60);
        const dataset = marketGraphStore.configureFeed(feedUrl, autoRefreshMinutes);
        sendJson(res, 200, { ok: true, dataset }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save feed sync configuration.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname === '/api/market/sync-now' && method === 'POST') {
      try {
        const result = await marketGraphStore.syncNow();
        sendJson(res, 200, { ok: true, ...result }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to sync feed.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname === '/api/market/sync-source' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const feedUrl = typeof body.feedUrl === 'string' ? body.feedUrl : null;
        const autoRefreshMinutes = Number(body.autoRefreshMinutes ?? 60);
        const result = await marketGraphStore.configureAndSyncFeed(feedUrl, autoRefreshMinutes);
        sendJson(res, 200, { ok: true, ...result }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to configure feed sync.';
        sendJson(res, 400, { error: message }, req);
        return true;
      }
    }

    if (pathname === '/api/market/reset' && method === 'POST') {
      const dataset = marketGraphStore.resetToSeed();
      sendJson(res, 200, { ok: true, dataset }, req);
      return true;
    }

    if (pathname === '/api/market/research' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const query = String(body.query ?? '').trim();
        if (!query) {
          sendJson(res, 400, { error: 'Please enter a market event or question to research.' }, req);
          return true;
        }
        const existingEvents = marketGraphStore.getDataset().events;
        const result = await researchMarketEventOnline(query, existingEvents, config.apiKey);
        sendJson(res, 200, result, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Online market research failed.';
        const status =
          message.includes('API key') || message.includes('403') || message.includes('PERMISSION_DENIED')
            ? 403
            : 500;
        sendJson(res, status, { error: message }, req);
        return true;
      }
    }

    // --- V2 Multi-Tab Sheet Import API ---
    if (pathname === '/api/v2/import' && method === 'POST') {
      const store = getDefaultDuckDbStore();
      if (!store.isConnected()) {
        const ready = await store.ready();
        if (!ready) {
          sendJson(res, 503, { ok: false, error: 'DuckDB store is unavailable' }, req);
          return true;
        }
      }
      try {
        const body = await readJsonBody(req);
        const { importV2Sheet, V2_TAB_NAMES } = await import('./v2-sheet-importer.js');
        type V2TabName = (typeof V2_TAB_NAMES)[number];
        const sheetId = typeof body.sheetId === 'string' ? body.sheetId : undefined;
        const dryRun = body.dryRun === true;
        let tabs: Partial<Record<V2TabName, string>> | undefined;
        if (body.tabs && typeof body.tabs === 'object') {
          tabs = {} as Partial<Record<V2TabName, string>>;
          for (const tabName of V2_TAB_NAMES) {
            const value = (body.tabs as Record<string, unknown>)[tabName];
            if (typeof value === 'string') {
              tabs[tabName] = value;
            }
          }
        }
        const result = await importV2Sheet(store, { sheetId, tabs, dryRun });
        if (!result.ok) {
          sendJson(res, result.errors.some(e => e.includes('Privacy violation')) ? 422 : 400, result, req);
          return true;
        }
        sendJson(res, 200, result, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'V2 import failed.';
        sendJson(res, 400, { ok: false, error: message }, req);
        return true;
      }
    }

    if (pathname === '/api/v2/movers' && method === 'GET') {
      const store = getDefaultDuckDbStore();
      if (!store.isConnected()) {
        sendJson(res, 200, { ok: true, movers: [], count: 0 }, req);
        return true;
      }
      try {
        const limitParam = parsedUrl.searchParams.get('limit');
        const limit = limitParam ? Math.max(1, Math.min(parseInt(limitParam, 10) || 100, 500)) : 100;
        const movers = await store.getMovers({ limit });
        sendJson(res, 200, { ok: true, movers, count: movers.length }, req);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to fetch movers.';
        sendJson(res, 500, { ok: false, error: message }, req);
        return true;
      }
    }

    sendJson(res, 404, { error: `Unknown API endpoint: ${pathname}` }, req);
    return true;
  };
}

export function createAskHttpServer(options?: ApiHandlerOptions): http.Server {
  const handleApi = createApiHandler(options);

  return http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req));
      res.end();
      return;
    }

    const handledByApi = await handleApi(req, res);
    if (handledByApi) {
      return;
    }

    // Serve static files from `dist/` if built
    if (fs.existsSync(DIST_DIR) && (method === 'GET' || method === 'HEAD')) {
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidatePath = path.resolve(DIST_DIR, relPath);

      if (candidatePath === DIST_DIR || candidatePath.startsWith(DIST_DIR + path.sep)) {
        const targetFile =
          fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()
            ? candidatePath
            : path.join(DIST_DIR, 'index.html');

        if (fs.existsSync(targetFile)) {
          const ext = path.extname(targetFile).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
          res.writeHead(200, { 'Content-Type': contentType });
          if (method === 'HEAD') {
            res.end();
          } else {
            fs.createReadStream(targetFile).pipe(res);
          }
          return;
        }
      }
    }

    // Fallback to root `index.html` if `dist/` has not been built yet
    const rootIndexHtml = path.join(APP_ROOT, 'index.html');
    if (
      (pathname === '/' || pathname === '/index.html') &&
      fs.existsSync(rootIndexHtml) &&
      (method === 'GET' || method === 'HEAD')
    ) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(rootIndexHtml).pipe(res);
      }
      return;
    }

    sendJson(res, 404, { error: `Not found: ${pathname}` }, req);
  });
}

/**
 * Graceful shutdown handler: closes the HTTP server and DuckDB store cleanly on SIGTERM/SIGINT.
 * This ensures pending writes are flushed and connections are properly closed.
 */
function setupGracefulShutdown(server: http.Server): void {
  let isShuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[MarketMoversTimeline] Received ${signal}, shutting down gracefully...`);

    await Promise.all([
      new Promise<void>((resolve) => {
        server.close(() => {
          console.log('[MarketMoversTimeline] HTTP server closed');
          resolve();
        });
      }),
      closeDefaultDuckDbStore()
        .then(() => console.log('[MarketMoversTimeline] DuckDB store closed'))
        .catch((err) => console.error('[MarketMoversTimeline] Error closing DuckDB store:', err)),
    ]);

    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Start server when run directly via `tsx server/index.ts`
const invokedScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedScript === __filename) {
  const config = loadServerConfig();
  const server = createAskHttpServer({ config });
  setupGracefulShutdown(server);
  server.listen(config.port, config.host, () => {
    console.log(
      `[MarketMoversTimeline] Listening on http://${config.host}:${config.port} (model=${config.modelName}, key=${config.hasApiKey ? 'configured' : 'offline-fallback'})`
    );
  });
}
