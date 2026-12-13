/**
 * Runtime HTTP & API Server (`server/index.ts`)
 *
 * Serves:
 * - `GET    /api/health`                      -> Server & model health check, market event count, `meta`, `db` (DuckDB / MotherDuck status, `v2Counts` when connected)
 * - `GET    /api/v2/movers`                   -> Public v2 mover rows (`?limit=` clamped 1..500, default 100)
 * - `POST   /api/v2/import`                   -> Fail-closed admin import of the 7 v2 sheet tabs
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

import crypto from 'node:crypto';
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
import {
  DuckDbStore,
  getDefaultDuckDbStore,
  closeDefaultDuckDbStore,
  type DbHealth,
  type Mover,
  type V2TableCounts,
} from './duckdb-store.js';
import {
  importV2Sheet,
  V2_TAB_NAMES,
  V2SheetInputError,
  type V2TabName,
} from './v2-sheet-importer.js';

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


export interface ApiDbStore {
  getHealth(): Promise<DbHealth>;
  getV2TableCounts?(): Promise<V2TableCounts>;
  getMovers?(limit?: number): Promise<Mover[]>;
  ready?(): Promise<boolean>;
}

export interface ApiHandlerOptions {
  config?: ServerConfig;
  /** Multi-ticker price service (injectable for tests); defaults to the shared process-wide service. */
  priceService?: MultiTickerPriceService;
  /** Database health source for `/api/health` (injectable for tests); defaults to the shared DuckDB / MotherDuck store. */
  dbStore?: ApiDbStore;
}

const V2_IMPORT_DISABLED_ERROR = 'Import endpoint is disabled (admin token not configured)';

function configuredImportToken(env: NodeJS.ProcessEnv = process.env): string {
  return (env.V2_IMPORT_ADMIN_TOKEN ?? '').trim();
}

/** Constant-time bearer check. Buffer lengths are compared before `timingSafeEqual`. */
export function v2ImportAuthorization(
  req: http.IncomingMessage,
  env: NodeJS.ProcessEnv = process.env
): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  const expected = configuredImportToken(env);
  if (!expected) {
    return { ok: false, status: 503, error: V2_IMPORT_DISABLED_ERROR };
  }
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer\s+(\S+)\s*$/i.exec(header.trim()) : null;
  const provided = match?.[1] ?? '';
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true };
}

export function parseMoversLimit(
  raw: string | null
): { ok: true; limit: number } | { ok: false; error: string } {
  if (raw === null || raw.trim() === '') return { ok: true, limit: 100 };
  if (!/^-?\d+$/.test(raw.trim())) return { ok: false, error: 'limit must be an integer' };
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return { ok: false, error: 'limit must be an integer' };
  return { ok: true, limit: Math.min(500, Math.max(1, n)) };
}

function serializeMover(mover: Mover): Record<string, unknown> {
  return {
    id: mover.id,
    content_hash: mover.content_hash ?? null,
    start_at: mover.start_at.toISOString(),
    start_variance: mover.start_variance ?? null,
    end_at: mover.end_at ? mover.end_at.toISOString() : null,
    end_variance: mover.end_variance ?? null,
    short_text: mover.short_text,
    long_text: mover.long_text,
    type: mover.type,
    num_views: mover.num_views ?? null,
    potential_impact: mover.potential_impact ?? null,
    perceived_impact_pathway: mover.perceived_impact_pathway ?? null,
    created_at: mover.created_at ? mover.created_at.toISOString() : null,
    updated_at: mover.updated_at ? mover.updated_at.toISOString() : null,
  };
}

function parseImportTabs(
  value: unknown
): { ok: true; tabs?: Partial<Record<V2TabName, string>> } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: 'tabs must be an object of CSV strings' };
  }
  const tabs: Partial<Record<V2TabName, string>> = {};
  for (const [key, csv] of Object.entries(value)) {
    if (!(V2_TAB_NAMES as readonly string[]).includes(key)) {
      return { ok: false, error: `Unknown tab "${key}"` };
    }
    if (typeof csv !== 'string') {
      return { ok: false, error: `Tab "${key}" must be a CSV string` };
    }
    tabs[key as V2TabName] = csv;
  }
  return { ok: true, tabs };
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

    const dbStore = options?.dbStore ?? getDefaultDuckDbStore();

    // 1. GET /api/health
    if (pathname === '/api/health' && method === 'GET') {
      const health = await dbStore.getHealth();
      const db: DbHealth = { ...health };
      if (db.connected && typeof dbStore.getV2TableCounts === 'function') {
        try {
          db.v2Counts = await dbStore.getV2TableCounts();
        } catch {
          // A v2 count failure must not fail the health check or flip `connected`.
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
          db,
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

    if (pathname === '/api/v2/movers' && method === 'GET') {
      const limit = parseMoversLimit(parsedUrl.searchParams.get('limit'));
      if (!limit.ok) {
        sendJson(res, 400, { ok: false, error: limit.error }, req);
        return true;
      }
      if (!(dbStore instanceof DuckDbStore) || !(await dbStore.ready())) {
        sendJson(res, 503, { ok: false, error: 'DuckDB store unavailable' }, req);
        return true;
      }
      try {
        const movers = (await dbStore.getMovers(limit.limit)).map(serializeMover);
        sendJson(res, 200, { ok: true, movers, count: movers.length }, req);
      } catch {
        sendJson(res, 500, { ok: false, error: 'Failed to read movers' }, req);
      }
      return true;
    }

    if (pathname === '/api/v2/import' && method === 'POST') {
      const auth = v2ImportAuthorization(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { ok: false, error: auth.error }, req);
        return true;
      }
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON body' }, req);
        return true;
      }
      if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'dryRun must be a boolean' }, req);
        return true;
      }
      if (body.sheetId !== undefined && typeof body.sheetId !== 'string') {
        sendJson(res, 400, { ok: false, error: 'sheetId must be a string' }, req);
        return true;
      }
      const parsedTabs = parseImportTabs(body.tabs);
      if (!parsedTabs.ok) {
        sendJson(res, 400, { ok: false, error: parsedTabs.error }, req);
        return true;
      }
      const sheetId = typeof body.sheetId === 'string' ? body.sheetId : undefined;
      const tabs = parsedTabs.tabs;
      const hasTabs = tabs !== undefined && Object.keys(tabs).length > 0;
      if (!hasTabs && !(sheetId && sheetId.trim())) {
        sendJson(res, 400, { ok: false, error: 'Provide sheetId or tabs' }, req);
        return true;
      }
      if (!(dbStore instanceof DuckDbStore) || !(await dbStore.ready())) {
        sendJson(res, 503, { ok: false, error: 'DuckDB store unavailable' }, req);
        return true;
      }
      try {
        const summary = await importV2Sheet(dbStore, {
          sheetId,
          tabs,
          dryRun: body.dryRun === true,
        });
        if (!summary.success) {
          sendJson(
            res,
            422,
            { ok: false, error: 'Import rejected', errors: summary.errors, counts: summary.counts },
            req
          );
          return true;
        }
        sendJson(
          res,
          200,
          { ok: true, dryRun: body.dryRun === true, counts: summary.counts },
          req
        );
      } catch (err) {
        if (err instanceof V2SheetInputError) {
          sendJson(res, 400, { ok: false, error: err.message }, req);
          return true;
        }
        sendJson(res, 500, { ok: false, error: 'Import failed' }, req);
      }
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
