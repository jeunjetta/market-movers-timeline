/**
 * Runtime HTTP & API Server (`server/index.ts`)
 *
 * Serves:
 * - `GET|HEAD /api/health`                    -> Cheap liveness: `ok`, `status`, `environment`, `buildVersion`. No v3 or MotherDuck read. HEAD uses the same status and no body.
 * - `GET|HEAD /api/health?deep=1`             -> Previous health JSON: v3 event count, `meta`, `db` (DuckDB / MotherDuck status, live v3 `counts` when the v3 read succeeds). HEAD uses the same status and no body. A failed v3 read returns HTTP 503, `ok: false`, and `db.connected: false`.
 * - `GET    /api/v3/movers`                   -> Public live v3 movers with display names (`?limit=` clamped 1..500, default 100)
 * - `GET    /api/v3/event-groups`             -> Public live v3 event groups
 * - `GET    /api/v3/edges`                    -> Public live v3 edges whose both ends are live
 * - `GET    /api/v3/sources`                  -> Public live v3 sources
 * - `GET    /api/v3/price-moves`              -> Public live v3 price_move rows (`/api/v3/price_move` is an alias)
 * - `GET    /api/v3/verified`                 -> Public live v3 verification rows
 * - `GET    /api/v3/movers/:id/verification`  -> Latest live check plus full history for one mover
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
 * - `POST   /api/market/research`             -> Gemini online research for a market event (signed-in visitor)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isClerkSecretConfigured, publicClerkPublishableKey, requireAuth, type AuthUser } from './auth.js';
import { loadServerConfig, resolveRuntimeApiKey, type ServerConfig } from './config.js';
import { buildMeta, resolveBuildVersion, withMeta } from './build-meta.js';
import { resolveAppEnvironment } from './environment.js';
import {
  applyBtcCurve,
  liveBtcCurvePoints,
  readCachedSiteDataset,
  SiteDatasetError,
  timelineFingerprint,
  type V3SiteStore,
} from './site-dataset.js';
import { researchHttpFailure, researchMarketEventOnline } from './market-research.js';
import {
  GRAPH_CACHE_CONTROL,
  V3_READ_CACHE_CONTROL,
  etagMatches,
  acceptsGzip,
  gzipIfAccepted,
  mergeVaryHeader,
  payloadEtag,
  publicCacheHeaders,
} from './http-cache.js';
import {
  clearPreparedJsonCache,
  prepareJson,
  readPreparedJson,
  writePreparedJson,
  type PreparedJson,
} from './public-json-cache.js';
import { datasetRevisionId, toSummaryDataset } from '../src/lib/graph-summary.js';
import { defaultChartWindow } from '../src/lib/chart-default-window.js';
import { canonicalTickerSymbol } from '../src/lib/chart-ticker.js';
import { readNowMs } from './now.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';
import {
  getDefaultPriceService,
  parsePricesQuery,
  type MultiTickerPriceService,
} from './multi-ticker-price-service.js';
import { handlePublicSeoRequest, latestPublicLastmod } from './seo-routes.js';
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


/** v3 public dataset schema version reported in `meta`. */
export const V3_SCHEMA_VERSION = 3;

/** Dataset plus freshness/build metadata, as served by the graph endpoint and SSE stream. */
function datasetWithMeta(dataset: MarketGraphDataset) {
  return withMeta({
    dataset,
    pricesFetchedAt: null,
    schemaVersion: V3_SCHEMA_VERSION,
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

function writeJsonPayload(
  res: http.ServerResponse,
  statusCode: number,
  payload: string,
  req: http.IncomingMessage | undefined,
  extraHeaders: Record<string, string>,
  preparedGzip?: Buffer
): void {
  const raw = Buffer.from(payload, 'utf8');
  const encoded =
    preparedGzip && acceptsGzip(req) && raw.length >= 256
      ? { body: preparedGzip, encoding: 'gzip' as const }
      : gzipIfAccepted(req, raw);
  const corsHeaders = buildCorsHeaders(req);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    ...corsHeaders,
    ...extraHeaders,
    Vary: mergeVaryHeader(corsHeaders.Vary, 'Accept-Encoding'),
  };
  if (encoded.encoding) headers['Content-Encoding'] = encoded.encoding;
  res.writeHead(statusCode, headers);
  if ((req?.method ?? 'GET') === 'HEAD') {
    res.end();
    return;
  }
  res.end(encoded.body);
}

export function sendJson(res: http.ServerResponse, statusCode: number, body: unknown, req?: http.IncomingMessage): void {
  writeJsonPayload(res, statusCode, JSON.stringify(body), req, { 'Cache-Control': 'no-store' });
}

function sendCachedJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  cacheControl: string,
  req?: http.IncomingMessage,
  serialized?: string,
  etagSeed?: string
): void {
  const payload = serialized ?? JSON.stringify(body);
  const etag = payloadEtag(etagSeed ?? payload);
  sendPreparedCachedJson(res, statusCode, { json: payload, gzip: Buffer.alloc(0), etag }, cacheControl, req);
}

function sendPreparedCachedJson(
  res: http.ServerResponse,
  statusCode: number,
  prepared: PreparedJson,
  cacheControl: string,
  req?: http.IncomingMessage
): void {
  if (statusCode === 200 && etagMatches(req, prepared.etag)) {
    const corsHeaders = buildCorsHeaders(req);
    res.writeHead(304, {
      ...corsHeaders,
      ...publicCacheHeaders(cacheControl, prepared.etag),
      Vary: mergeVaryHeader(corsHeaders.Vary, 'Accept-Encoding'),
    });
    res.end();
    return;
  }
  writeJsonPayload(
    res,
    statusCode,
    prepared.json,
    req,
    publicCacheHeaders(cacheControl, prepared.etag),
    prepared.gzip.length > 0 ? prepared.gzip : undefined
  );
}

const GRAPH_RESPONSE_TTL_MS = 60_000;
const PRICE_RESPONSE_TTL_MS = 30_000;

function responseCacheTtl(ttlMs: number): number {
  return process.env.NODE_ENV === 'test' ? 0 : ttlMs;
}

function preparedGraphResponse(
  dataset: MarketGraphDataset,
  detail: 'summary' | 'full',
  nowMs: number
): PreparedJson {
  const windowKey = detail === 'summary' ? String(defaultChartWindow(nowMs).minMs) : 'full';
  const etagSeed = `${detail}:${datasetRevisionId(dataset)}:${windowKey}`;
  const cacheKey = `graph:${etagSeed}`;
  const cached = readPreparedJson(cacheKey, nowMs);
  if (cached) return cached;
  const body = detail === 'summary' ? toSummaryDataset(dataset, nowMs) : { ...dataset, detail: 'full' as const };
  const prepared = prepareJson(JSON.stringify(body), etagSeed);
  writePreparedJson(cacheKey, prepared, nowMs, responseCacheTtl(GRAPH_RESPONSE_TTL_MS));
  return prepared;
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
  /** Database health source for `/api/health?deep=1` (injectable for tests); defaults to the shared DuckDB / MotherDuck store. */
  dbStore?: ApiDbStore;
  /** How often one shared poller re-reads v3 for SSE clients. Default 60s. */
  streamPollMs?: number;
  /** Gemini research call (injectable for tests). */
  researchMarketEvent?: typeof researchMarketEventOnline;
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

async function loadSiteDataset(store: ApiDbStore, options?: { forceRefresh?: boolean }) {
  const v3 = asV3SiteStore(store);
  if (!v3) throw new SiteDatasetError('v3 store unavailable');
  return readCachedSiteDataset({ store: v3, forceRefresh: options?.forceRefresh });
}

/** Graph and SSE payloads. Health stays on `loadSiteDataset` so a probe does not wait on Coinbase. */
async function loadPublicTimeline(store: ApiDbStore, options?: { forceRefresh?: boolean }) {
  const [dataset, candles] = await Promise.all([
    loadSiteDataset(store, options),
    liveBtcCurvePoints(),
  ]);
  return applyBtcCurve(dataset, candles);
}

/** Pre-warm MotherDuck + Coinbase caches on server startup; never throws. */
export async function warmPublicTimeline(store: ApiDbStore = getDefaultDuckDbStore()): Promise<boolean> {
  try {
    const dataset = datasetWithMeta(await loadPublicTimeline(store));
    const nowMs = readNowMs();
    preparedGraphResponse(dataset, 'summary', nowMs);
    preparedGraphResponse(dataset, 'full', nowMs);
    return true;
  } catch {
    return false;
  }
}

export { clearPreparedJsonCache };

const V3_STREAM_POLL_MS = 60_000;

function timelineHash(dataset: MarketGraphDataset): string {
  return crypto.createHash('sha256').update(timelineFingerprint(dataset)).digest('hex');
}

export const OPERATOR_PATHS = new Set<string>();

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

/** Cache policy for successful multi-ticker price responses. */
export const MARKET_PRICES_CACHE_CONTROL =
  'public, max-age=60, s-maxage=120, stale-while-revalidate=600';

/** Successful event-ticker reads stay in memory this long. Tests re-read every request. */
const EVENT_TICKER_MEMO_TTL_MS = process.env.NODE_ENV === 'test' ? 0 : 60_000;

function sendCacheableJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  cacheControl: string,
  req?: http.IncomingMessage
): void {
  sendCachedJson(res, statusCode, body, cacheControl, req);
}

/**
 * Create a reusable HTTP API handler for `/api/*` endpoints.
 * Returns `true` if the request matched an API route and was handled, `false` otherwise.
 */
export function createApiHandler(
  options?: ApiHandlerOptions
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  const initialConfig = options?.config ?? loadServerConfig();
  const researchMarketEvent = options?.researchMarketEvent ?? researchMarketEventOnline;
  let eventTickerMemo: { at: number; tickers: Set<string> } | null = null;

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
      const next = datasetWithMeta(await loadPublicTimeline(store, { forceRefresh: true }));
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

    // 1. GET|HEAD /api/health — cheap liveness. ?deep=1 keeps the previous count payload.
    if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
      const deep = parsedUrl.searchParams.get('deep') === '1';
      if (!deep) {
        sendJson(
          res,
          200,
          {
            ok: true,
            status: 'ok',
            environment: resolveAppEnvironment(),
            buildVersion: resolveBuildVersion(),
          },
          req
        );
        return true;
      }
    }

    const dbStore = options?.dbStore ?? getDefaultDuckDbStore();

    if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
      const health = await dbStore.getHealth();
      const db: DbHealth = { ...health };
      if (db.connected && typeof dbStore.getV2TableCounts === 'function') {
        try {
          db.counts = await dbStore.getV2TableCounts();
        } catch {
          // A count failure must not fail the health check or flip `connected`.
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
        delete db.counts;
      }
      sendJson(
        res,
        healthy ? 200 : 503,
        {
          ok: healthy,
          status: healthy ? 'ok' : 'degraded',
          environment: resolveAppEnvironment(),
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
                  pricesFetchedAt: null,
                  schemaVersion: V3_SCHEMA_VERSION,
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
          sendCachedJson(res, 200, { ok: true, movers, count: movers.length }, V3_READ_CACHE_CONTROL, req);
          return true;
        }
        if (pathname === '/api/v3/event-groups') {
          const eventGroups = (await dbStore.getPublicEventGroups()).map(serializePublicEventGroup);
          sendCachedJson(res, 200, { ok: true, eventGroups, count: eventGroups.length }, V3_READ_CACHE_CONTROL, req);
          return true;
        }
        if (pathname === '/api/v3/edges') {
          const edges = (await dbStore.getPublicEdges()).map(serializePublicEdge);
          sendCachedJson(res, 200, { ok: true, edges, count: edges.length }, V3_READ_CACHE_CONTROL, req);
          return true;
        }
        if (pathname === '/api/v3/sources') {
          const sources = (await dbStore.getPublicSources()).map(serializePublicSource);
          sendCachedJson(res, 200, { ok: true, sources, count: sources.length }, V3_READ_CACHE_CONTROL, req);
          return true;
        }
        if (pathname === '/api/v3/price-moves' || pathname === '/api/v3/price_move') {
          const priceMoves = (await dbStore.getPublicPriceMoves()).map(serializePublicPriceMove);
          sendCachedJson(res, 200, { ok: true, priceMoves, count: priceMoves.length }, V3_READ_CACHE_CONTROL, req);
          return true;
        }
        if (pathname === '/api/v3/verified') {
          const verified = (await dbStore.getPublicVerified()).map(serializePublicVerified);
          sendCachedJson(res, 200, { ok: true, verified, count: verified.length }, V3_READ_CACHE_CONTROL, req);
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
        sendCachedJson(res, 200, { ok: true, id_mover: idMover, ...lookup }, V3_READ_CACHE_CONTROL, req);
        return true;
      } catch (err) {
        const failure = v3ReadFailure(err, 'Failed to read v3 data');
        sendJson(res, failure.status, { ok: false, error: failure.error }, req);
        return true;
      }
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
        const now = Date.now();
        if (eventTickerMemo && now - eventTickerMemo.at < EVENT_TICKER_MEMO_TTL_MS) {
          for (const ticker of eventTickerMemo.tickers) eventTickers.add(ticker);
        } else {
          try {
            for (const move of await siteStore.getPublicPriceMoves()) {
              const ticker = move.ticker?.trim() ? canonicalTickerSymbol(move.ticker) : '';
              if (ticker) eventTickers.add(ticker);
            }
            eventTickerMemo = { at: now, tickers: new Set(eventTickers) };
          } catch {
            sendJson(res, 503, { error: 'event tickers unavailable' }, req);
            return true;
          }
        }
      }
      const parsed = parsePricesQuery(parsedUrl.searchParams, readNowMs(), eventTickers);
      if (!parsed.ok) {
        sendJson(res, 400, { error: parsed.error }, req);
        return true;
      }
      const service = options?.priceService ?? getDefaultPriceService();
      const { tickers, skipped, fromMs, toMs, interval } = parsed.query;
      const priceCacheKey = `prices:${parsedUrl.searchParams.toString()}`;
      const cachedPrices = readPreparedJson(priceCacheKey, readNowMs());
      if (cachedPrices) {
        sendPreparedCachedJson(res, 200, cachedPrices, MARKET_PRICES_CACHE_CONTROL, req);
        return true;
      }
      const fetched = await service.getMany(tickers, fromMs, toMs, interval);
      const body = { ...fetched, skipped };
      if (body.errors.length > 0 || body.series.length === 0) {
        sendJson(res, 503, body, req);
        return true;
      }
      const preparedPrices = prepareJson(JSON.stringify(body));
      writePreparedJson(priceCacheKey, preparedPrices, readNowMs(), responseCacheTtl(PRICE_RESPONSE_TTL_MS));
      sendPreparedCachedJson(res, 200, preparedPrices, MARKET_PRICES_CACHE_CONTROL, req);
      return true;
    }

    // --- MarketMoversTimeline Graph & Live Sync API ---
    if (pathname === '/api/market/graph' && (method === 'GET' || method === 'HEAD')) {
      try {
        const dataset = datasetWithMeta(await loadPublicTimeline(dbStore));
        const detail = parsedUrl.searchParams.get('detail') === 'summary' ? 'summary' : 'full';
        sendPreparedCachedJson(
          res,
          200,
          preparedGraphResponse(dataset, detail, readNowMs()),
          GRAPH_CACHE_CONTROL,
          req
        );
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
      const have = parsedUrl.searchParams.get('have');
      const rev = parsedUrl.searchParams.get('rev');
      const unchanged =
        (have && have === initial.updatedAt) || (rev && rev === datasetRevisionId(initial));
      if (unchanged) {
        res.write(`event: init\ndata: ${JSON.stringify({ unchanged: true, updatedAt: initial.updatedAt })}\n\n`);
      } else {
        res.write(`event: init\ndata: ${JSON.stringify(initial)}\n\n`);
      }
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
        const result = await researchMarketEvent(query, existingEvents, config.apiKey);
        sendJson(res, 200, result, req);
        return true;
      } catch (err) {
        const failure = researchHttpFailure(err);
        sendJson(res, failure.status, { error: failure.error }, req);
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

    const seoHandled = await handlePublicSeoRequest(req, res, {
      readLastmod: async () => {
        const store = options?.dbStore ?? getDefaultDuckDbStore();
        const v3 = asV3SiteStore(store);
        if (!v3) return null;
        return latestPublicLastmod(await v3.getAllPublicMovers());
      },
    });
    if (seoHandled) {
      return;
    }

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
  let environment: ReturnType<typeof resolveAppEnvironment>;
  try {
    environment = resolveAppEnvironment();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[MarketMoversTimeline] ' + message);
    process.exit(1);
  }
  const config = loadServerConfig();
  const server = createAskHttpServer({ config });
  setupGracefulShutdown(server);
  server.listen(config.port, config.host, () => {
    console.log(
      `[MarketMoversTimeline] Listening on http://${config.host}:${config.port} (env=${environment}, model=${config.modelName}, key=${config.hasApiKey ? 'configured' : 'offline-fallback'})`
    );
  });
}
