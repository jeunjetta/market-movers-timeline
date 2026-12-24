/**
 * Runtime HTTP & API Server (`server/index.ts`)
 *
 * Serves:
 * - `GET|HEAD /api/health`                    -> Server & model health check, v3 event count, `meta`, `db` (DuckDB / MotherDuck status, `v2Counts` when the v3 read succeeds). HEAD uses the same status and no body. A failed v3 read returns HTTP 503, `ok: false`, and `db.connected: false`.
 * - `GET    /api/v3/movers`                   -> Public live v3 movers with display names (`?limit=` clamped 1..500, default 100)
 * - `GET    /api/v3/event-groups`             -> Public live v3 event groups
 * - `GET    /api/v3/edges`                    -> Public live v3 edges whose both ends are live
 * - `GET    /api/v3/sources`                  -> Public live v3 sources
 * - `GET    /api/v3/price-moves`              -> Public live v3 price_move rows (`/api/v3/price_move` is an alias)
 * - `GET    /api/v3/verified`                 -> Public live v3 verification rows
 * - `GET    /api/v3/movers/:id/verification`  -> Latest live check plus full history for one mover
 * - `POST   /api/v2/import`                   -> Fail-closed admin import of the 7 v2 sheet tabs
 * - `GET    /api/market/graph`                -> Full market graph dataset (+ `meta`: sync times, schema & build version)
 * - `GET    /api/market/tickers`              -> Curated multi-ticker registry (strict allowlist)
 * - `GET    /api/market/prices`               -> Cached columnar price series (`?tickers=&from=&to=&interval=`)
 * - `GET    /api/market/stream`               -> SSE stream: `init` on connect, then `update` when a shared 60s v3 re-read changes
 * - `GET    /api/auth/config`                 -> Public Clerk publishable key (if set) and `authConfigured` boolean
 * - `POST   /api/market/events`               -> Queue an event proposal (pending_submissions; auth required)
 * - `PATCH  /api/market/events/:id`           -> Queue an event edit
 * - `DELETE /api/market/events/:id`           -> Queue an event removal
 * - `POST   /api/market/comments`             -> Queue a comment
 * - `PATCH  /api/market/comments/:id`         -> Queue a comment edit
 * - `DELETE /api/market/comments/:id`         -> Queue a comment removal
 * - `POST   /api/market/edges`                -> Queue a causal-link suggestion
 * - `PATCH  /api/market/edges/:id`            -> Queue a causal-link edit
 * - `DELETE /api/market/edges/:id`            -> Queue a causal-link removal
 * - `POST   /api/market/entity-relations`     -> Queue an entity-relation suggestion
 * - `PATCH  /api/market/entity-relations/:id` -> Queue an entity-relation edit
 * - `DELETE /api/market/entity-relations/:id` -> Queue an entity-relation removal
 * - `POST   /api/market/import`               -> Import events (operator session required)
 * - `POST   /api/market/sync-config`          -> Save live auto-sync feed URL and interval (operator)
 * - `POST   /api/market/sync-now`             -> Trigger an immediate sync from the configured feed (operator)
 * - `POST   /api/market/sync-source`          -> Configure and immediately sync the live feed (operator)
 * - `POST   /api/market/reset`                -> Reset the dataset to the bundled seed spreadsheet (operator)
 * - `POST   /api/market/research`             -> Gemini online research for a market event (signed-in visitor)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isClerkSecretConfigured, publicClerkPublishableKey, requireAuth, type AuthUser } from './auth.js';
import { loadServerConfig, resolveRuntimeApiKey, type ServerConfig } from './config.js';
import { buildMeta, withMeta } from './build-meta.js';
import { CURRENT_SCHEMA_VERSION, marketGraphStore } from './market-graph-store.js';
import {
  applyBtcCurve,
  liveBtcCurvePoints,
  readSiteDataset,
  SiteDatasetError,
  timelineFingerprint,
  type V3SiteStore,
} from './site-dataset.js';
import { researchMarketEventOnline } from './market-research.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';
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
  type PublicEdge,
  type PublicEventGroup,
  type PublicMover,
  type PublicPriceMove,
  type PublicSource,
  type PublicVerificationLookup,
  type PublicVerified,
  type V2TableCounts,
} from './duckdb-store.js';
import {
  importV2Sheet,
  V2_TAB_NAMES,
  V2SheetInputError,
  type V2TabName,
} from './v2-sheet-importer.js';
import {
  buildVisitorSubmission,
  serializeQueuedSubmission,
  type SubmissionKind,
} from './visitor-submissions.js';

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
function datasetWithMeta(dataset: ReturnType<typeof marketGraphStore.getDataset>) {
  return withMeta({
    dataset,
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
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, PATCH, DELETE, OPTIONS',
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
  if ((req?.method ?? 'GET') === 'HEAD') {
    res.end();
    return;
  }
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
  ready?(): Promise<boolean>;
}

export interface ApiHandlerOptions {
  config?: ServerConfig;
  /** Multi-ticker price service (injectable for tests); defaults to the shared process-wide service. */
  priceService?: MultiTickerPriceService;
  /** Database health source for `/api/health` (injectable for tests); defaults to the shared DuckDB / MotherDuck store. */
  dbStore?: ApiDbStore;
  /** How often one shared poller re-reads v3 for SSE clients. Default 60s. */
  streamPollMs?: number;
}

function asV3SiteStore(store: ApiDbStore): V3SiteStore | null {
  const candidate = store as Partial<V3SiteStore>;
  if (
    typeof candidate.ready === 'function' &&
    typeof candidate.getAllPublicMovers === 'function' &&
    typeof candidate.getPublicPriceMoves === 'function' &&
    typeof candidate.getPublicEdges === 'function' &&
    typeof candidate.getPublicActors === 'function' &&
    typeof candidate.getPublicSources === 'function' &&
    typeof candidate.getPublicVerified === 'function' &&
    typeof candidate.getPublicEventGroups === 'function' &&
    typeof candidate.getBars === 'function'
  ) {
    return candidate as V3SiteStore;
  }
  return null;
}

async function loadSiteDataset(store: ApiDbStore) {
  const v3 = asV3SiteStore(store);
  if (!v3) throw new SiteDatasetError('v3 store unavailable');
  return readSiteDataset({ store: v3 });
}

/** Graph and SSE payloads. Health stays on `loadSiteDataset` so a probe does not wait on Coinbase. */
async function loadPublicTimeline(store: ApiDbStore) {
  const dataset = await loadSiteDataset(store);
  return applyBtcCurve(dataset, await liveBtcCurvePoints());
}

const V3_STREAM_POLL_MS = 60_000;

function timelineHash(dataset: MarketGraphDataset): string {
  return crypto.createHash('sha256').update(timelineFingerprint(dataset)).digest('hex');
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

export const OPERATOR_PATHS = new Set([
  '/api/market/import',
  '/api/market/sync-config',
  '/api/market/sync-now',
  '/api/market/sync-source',
  '/api/market/reset',
]);

function isMarketMutation(method: string, pathname: string): boolean {
  return (
    pathname.startsWith('/api/market/') &&
    (method === 'POST' || method === 'PATCH' || method === 'DELETE')
  );
}

function visitorWriteTarget(
  method: string,
  pathname: string
): { kind: SubmissionKind; targetId?: string } | null {
  if (method === 'POST' && pathname === '/api/market/events') return { kind: 'event' };
  if (method === 'POST' && pathname === '/api/market/comments') return { kind: 'comment' };
  if (method === 'POST' && pathname === '/api/market/edges') return { kind: 'causal_link' };
  if (method === 'POST' && pathname === '/api/market/entity-relations') return { kind: 'entity_relation' };

  const routed: Array<{ prefix: string; update: SubmissionKind; remove: SubmissionKind }> = [
    { prefix: '/api/market/events/', update: 'event_update', remove: 'event_delete' },
    { prefix: '/api/market/comments/', update: 'comment_update', remove: 'comment_delete' },
    { prefix: '/api/market/edges/', update: 'causal_link_update', remove: 'causal_link_delete' },
    {
      prefix: '/api/market/entity-relations/',
      update: 'entity_relation_update',
      remove: 'entity_relation_delete',
    },
  ];
  for (const route of routed) {
    if (!pathname.startsWith(route.prefix)) continue;
    const targetId = decodeURIComponent(pathname.slice(route.prefix.length)).trim();
    if (method === 'PATCH') return { kind: route.update, targetId };
    if (method === 'DELETE') return { kind: route.remove, targetId };
  }
  return null;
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

/** UTC ISO-8601 (`...Z`). The public site converts these times to US Eastern. */
function isoUtc(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function serializePublicMover(row: PublicMover): Record<string, unknown> {
  return {
    id: row.id,
    content_hash: row.content_hash,
    start_at: isoUtc(row.start_at),
    start_variance: row.start_variance,
    end_at: isoUtc(row.end_at),
    end_variance: row.end_variance,
    short_text: row.short_text,
    long_text: row.long_text,
    type: row.type,
    num_views: row.num_views,
    potential_impact: row.potential_impact ?? null,
    perceived_impact_pathway: row.perceived_impact_pathway,
    who_benefits: row.who_benefits,
    is_commentary: row.is_commentary === true,
    is_forecast: row.is_forecast === true,
    created_at: isoUtc(row.created_at),
    updated_at: isoUtc(row.updated_at),
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function serializePublicVerified(row: PublicVerified): Record<string, unknown> {
  return {
    id: row.id,
    id_mover: row.id_mover,
    confidence: row.confidence,
    conclusion: row.conclusion,
    short_text: row.short_text,
    long_text: row.long_text,
    other_motive: row.other_motive,
    verified_at: isoUtc(row.verified_at),
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function serializePublicVerificationLookup(lookup: PublicVerificationLookup): Record<string, unknown> {
  return {
    latest: lookup.latest ? serializePublicVerified(lookup.latest) : null,
    history: lookup.history.map(serializePublicVerified),
  };
}

function serializePublicPriceMove(row: PublicPriceMove): Record<string, unknown> {
  return {
    id: row.id,
    ticker: row.ticker,
    start_at: isoUtc(row.start_at),
    start_variance: row.start_variance,
    end_at: isoUtc(row.end_at),
    end_variance: row.end_variance,
    price_before: row.price_before,
    price_after: row.price_after,
    price_delta: row.price_delta,
    price_delta_pct: row.price_delta_pct,
    bounce_back: row.bounce_back,
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function serializePublicEventGroup(row: PublicEventGroup): Record<string, unknown> {
  return {
    id: row.id,
    short_text: row.short_text,
    long_text: row.long_text,
    group_type: row.group_type,
    start_at: isoUtc(row.start_at),
    end_at: isoUtc(row.end_at),
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function serializePublicEdge(row: PublicEdge): Record<string, unknown> {
  return {
    id: row.id,
    from_id: row.from_id,
    from_type: row.from_type,
    to_id: row.to_id,
    to_type: row.to_type,
    type: row.type,
    skew: row.skew,
    confidence: row.confidence,
    context_title: row.context_title,
    context_at: isoUtc(row.context_at),
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function serializePublicSource(row: PublicSource): Record<string, unknown> {
  return {
    id: row.id,
    url: row.url,
    publisher: row.publisher,
    source_type: row.source_type,
    title: row.title,
    published_at: isoUtc(row.published_at),
    created_by_name: row.created_by_name,
    updated_by_name: row.updated_by_name,
    verified_by_name: row.verified_by_name,
  };
}

function v3ReadFailure(err: unknown, fallback: string): { status: 503 | 500; error: string } {
  const message = err instanceof Error ? err.message : '';
  if (message.includes('public v3 reads require a v3 database')) {
    return { status: 503, error: 'v3 database required' };
  }
  return { status: 500, error: fallback };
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

  const streamClients = new Set<http.ServerResponse>();
  let streamTimer: ReturnType<typeof setInterval> | null = null;
  let streamHash = '';
  let streamPollRunning = false;
  const streamPollMs = options?.streamPollMs ?? V3_STREAM_POLL_MS;

  const stopStreamPoll = () => {
    if (streamTimer) {
      clearInterval(streamTimer);
      streamTimer = null;
    }
  };

  const pollStreams = async () => {
    if (streamPollRunning || streamClients.size === 0) return;
    streamPollRunning = true;
    try {
      const store = options?.dbStore ?? getDefaultDuckDbStore();
      const next = datasetWithMeta(await loadPublicTimeline(store));
      const hash = timelineHash(next);
      if (hash === streamHash) return;
      streamHash = hash;
      const frame = `event: update\ndata: ${JSON.stringify(next)}\n\n`;
      for (const client of streamClients) {
        if (!client.writableEnded) client.write(frame);
      }
    } catch {
      // A failed re-read leaves clients on the last good payload.
    } finally {
      streamPollRunning = false;
    }
  };

  const ensureStreamPoll = () => {
    if (streamTimer || streamClients.size === 0) return;
    streamTimer = setInterval(() => {
      void pollStreams();
    }, streamPollMs);
    streamTimer.unref?.();
  };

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

    // 1. GET|HEAD /api/health
    if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
      const health = await dbStore.getHealth();
      const db: DbHealth = { ...health };
      if (db.connected && typeof dbStore.getV2TableCounts === 'function') {
        try {
          db.v2Counts = await dbStore.getV2TableCounts();
        } catch {
          // A v2 count failure must not fail the health check or flip `connected`.
        }
      }
      let served: Awaited<ReturnType<typeof loadSiteDataset>> | null = null;
      let datasetError: string | null = null;
      try {
        served = await loadSiteDataset(dbStore);
      } catch {
        datasetError = 'v3 dataset unavailable';
      }
      const healthy = served !== null;
      if (!healthy) {
        // A failed v3 read is a degraded health response, even if DuckDB itself connected.
        db.connected = false;
        delete db.v2Counts;
      }
      sendJson(
        res,
        healthy ? 200 : 503,
        {
          ok: healthy,
          status: healthy ? 'ok' : 'degraded',
          model: config.modelName,
          hasApiKey: config.hasApiKey,
          authConfigured: isClerkSecretConfigured(),
          marketEventsCount: served ? served.events.length : null,
          datasetSource: 'v3',
          ...(datasetError ? { datasetError } : {}),
          db,
          ...(served
            ? {
                meta: buildMeta({
                  dataset: served,
                  pricesFetchedAt: marketGraphStore.getPricesFetchedAt(),
                  schemaVersion: CURRENT_SCHEMA_VERSION,
                }),
              }
            : {}),
        },
        req
      );
      return true;
    }

    if (pathname === '/api/auth/config' && method === 'GET') {
      sendJson(
        res,
        200,
        {
          publishableKey: publicClerkPublishableKey(),
          authConfigured: isClerkSecretConfigured(),
        },
        req
      );
      return true;
    }

    if (pathname.startsWith('/api/v3')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, {
          'Content-Type': 'application/json; charset=utf-8',
          ...buildCorsHeaders(req),
          Allow: 'GET, HEAD',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
        return true;
      }

      const verificationMatch = /^\/api\/v3\/movers\/([^/]+)\/verification$/.exec(pathname);
      const isV3Read =
        pathname === '/api/v3/movers' ||
        pathname === '/api/v3/event-groups' ||
        pathname === '/api/v3/edges' ||
        pathname === '/api/v3/sources' ||
        pathname === '/api/v3/price-moves' ||
        pathname === '/api/v3/price_move' ||
        pathname === '/api/v3/verified' ||
        verificationMatch !== null;
      if (!isV3Read) {
        sendJson(res, 404, { error: `Unknown API endpoint: ${pathname}` }, req);
        return true;
      }

      if (!(dbStore instanceof DuckDbStore) || !(await dbStore.ready())) {
        sendJson(res, 503, { ok: false, error: 'DuckDB store unavailable' }, req);
        return true;
      }

      try {
        if (pathname === '/api/v3/movers') {
          const limit = parseMoversLimit(parsedUrl.searchParams.get('limit'));
          if (!limit.ok) {
            sendJson(res, 400, { ok: false, error: limit.error }, req);
            return true;
          }
          const movers = (await dbStore.getPublicMovers(limit.limit)).map(serializePublicMover);
          sendJson(res, 200, { ok: true, movers, count: movers.length }, req);
          return true;
        }
        if (pathname === '/api/v3/event-groups') {
          const eventGroups = (await dbStore.getPublicEventGroups()).map(serializePublicEventGroup);
          sendJson(res, 200, { ok: true, eventGroups, count: eventGroups.length }, req);
          return true;
        }
        if (pathname === '/api/v3/edges') {
          const edges = (await dbStore.getPublicEdges()).map(serializePublicEdge);
          sendJson(res, 200, { ok: true, edges, count: edges.length }, req);
          return true;
        }
        if (pathname === '/api/v3/sources') {
          const sources = (await dbStore.getPublicSources()).map(serializePublicSource);
          sendJson(res, 200, { ok: true, sources, count: sources.length }, req);
          return true;
        }
        if (pathname === '/api/v3/price-moves' || pathname === '/api/v3/price_move') {
          const priceMoves = (await dbStore.getPublicPriceMoves()).map(serializePublicPriceMove);
          sendJson(res, 200, { ok: true, priceMoves, count: priceMoves.length }, req);
          return true;
        }
        if (pathname === '/api/v3/verified') {
          const verified = (await dbStore.getPublicVerified()).map(serializePublicVerified);
          sendJson(res, 200, { ok: true, verified, count: verified.length }, req);
          return true;
        }
        let idMover = '';
        try {
          idMover = decodeURIComponent(verificationMatch?.[1] ?? '').trim();
        } catch {
          sendJson(res, 400, { ok: false, error: 'mover id is malformed' }, req);
          return true;
        }
        if (!idMover) {
          sendJson(res, 400, { ok: false, error: 'mover id is required' }, req);
          return true;
        }
        const lookup = serializePublicVerificationLookup(await dbStore.getPublicVerificationLookup(idMover));
        sendJson(res, 200, { ok: true, id_mover: idMover, ...lookup }, req);
        return true;
      } catch (err) {
        const failure = v3ReadFailure(err, 'Failed to read v3 data');
        sendJson(res, failure.status, { ok: false, error: failure.error }, req);
        return true;
      }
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
      const eventTickers = new Set<string>();
      const siteStore = asV3SiteStore(dbStore);
      if (siteStore) {
        try {
          for (const move of await siteStore.getPublicPriceMoves()) {
            const ticker = move.ticker?.trim().toUpperCase();
            if (ticker) eventTickers.add(ticker);
          }
        } catch {
          // A dataset read failure leaves the curated allowlist in charge.
        }
      }
      const parsed = parsePricesQuery(parsedUrl.searchParams, Date.now(), eventTickers);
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
      try {
        sendJson(res, 200, datasetWithMeta(await loadPublicTimeline(dbStore)), req);
      } catch (err) {
        const status = err instanceof SiteDatasetError ? err.status : 503;
        sendJson(res, status, { error: 'v3 dataset unavailable' }, req);
      }
      return true;
    }

    if (pathname === '/api/market/stream' && method === 'GET') {
      let initial;
      try {
        initial = datasetWithMeta(await loadPublicTimeline(dbStore));
      } catch {
        sendJson(res, 503, { error: 'v3 dataset unavailable' }, req);
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...buildCorsHeaders(req),
      });
      res.write(`event: init\ndata: ${JSON.stringify(initial)}\n\n`);
      if (streamClients.size === 0) streamHash = timelineHash(initial);
      streamClients.add(res);
      ensureStreamPoll();

      const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
      }, 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        streamClients.delete(res);
        if (streamClients.size === 0) stopStreamPoll();
      });
      return true;
    }

    let authUser: AuthUser | null = null;
    if (isMarketMutation(method, pathname)) {
      authUser = await requireAuth(req, res, buildCorsHeaders(req));
      if (!authUser) return true;
      if (OPERATOR_PATHS.has(pathname) && authUser.role !== 'operator') {
        sendJson(res, 403, { error: 'Forbidden' }, req);
        return true;
      }
    }

    const queuedWrite = visitorWriteTarget(method, pathname);
    if (queuedWrite && authUser) {
      let body: Record<string, unknown> = {};
      if (method !== 'DELETE') {
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' }, req);
          return true;
        }
        if (queuedWrite.kind === 'event' && typeof body.event === 'object' && body.event !== null) {
          body = { ...body, ...(body.event as Record<string, unknown>) };
        }
      }
      let knownEventIds: Set<string>;
      try {
        knownEventIds = new Set((await loadSiteDataset(dbStore)).events.map((event) => event.id));
      } catch (err) {
        if (err instanceof SiteDatasetError) {
          sendJson(res, err.status, { error: 'v3 dataset unavailable' }, req);
          return true;
        }
        throw err;
      }
      const built = buildVisitorSubmission({
        user: authUser,
        kind: queuedWrite.kind,
        body,
        targetId: queuedWrite.targetId,
        knownEventIds,
      });
      if (!built.ok) {
        sendJson(res, 400, { error: built.error }, req);
        return true;
      }
      if (!(dbStore instanceof DuckDbStore) || !(await dbStore.ready())) {
        sendJson(res, 503, { error: 'DuckDB store unavailable' }, req);
        return true;
      }
      try {
        await dbStore.upsertPendingSubmissions([built.submission]);
        sendJson(
          res,
          201,
          { ok: true, queued: true, submission: serializeQueuedSubmission(built.submission) },
          req
        );
      } catch {
        sendJson(res, 500, { error: 'Failed to save submission' }, req);
      }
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
        let existingEvents;
        try {
          existingEvents = (await loadSiteDataset(dbStore)).events;
        } catch (err) {
          if (err instanceof SiteDatasetError) {
            sendJson(res, err.status, { error: 'v3 dataset unavailable' }, req);
            return true;
          }
          throw err;
        }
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
