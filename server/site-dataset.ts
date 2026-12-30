/**
 * The site's dataset read. `/api/market/graph` and `/api/market/stream` call
 * this module only. The published timeline is live v3 rows; there is no JSON fallback.
 * Event spot prices come from stored BTC-USD bars. Each UTC day uses one
 * interval, finest first: hourly, otherwise 6-hour, otherwise daily. A bar
 * after the read clock is dropped, and an event after that clock is not a
 * chart point.
 * The chart curve is those points blended with the Coinbase candle series (ADR-002).
 */

import { mapV3ToDataset } from '../src/lib/v3-dataset-map.js';
import type { MarketGraphDataset, PricePoint } from '../src/types/market-graph.js';
import { fetchRealCoinbaseBtcHistory, loadCachedBtcCandles, mergeRealCandlesWithSheetPrices } from './btc-price-feed.js';
import { readNowMs } from './now.js';
import type {
  PublicActor,
  PublicEdge,
  PublicEventGroup,
  PublicMover,
  PublicPriceMove,
  PublicSource,
  PublicVerified,
  StoredBars,
} from './duckdb-store.js';

const DAY_MS = 24 * 3_600_000;
const CURVE_TTL_MS = 30 * 60 * 1000;
/** Finest stored bar size first. Each UTC day keeps exactly one of these. */
const BTC_BAR_INTERVALS = ['1h', '6h', '1d'] as const;

let curveMemo: { at: number; points: PricePoint[] } | null = null;

/** Public v3 reads the site dataset needs. DuckDbStore satisfies this. */
export interface V3SiteStore {
  ready(): Promise<boolean>;
  getAllPublicMovers(): Promise<PublicMover[]>;
  getPublicPriceMoves(): Promise<PublicPriceMove[]>;
  getPublicEdges(): Promise<PublicEdge[]>;
  getPublicActors(): Promise<PublicActor[]>;
  getPublicSources(): Promise<PublicSource[]>;
  getPublicVerified(): Promise<PublicVerified[]>;
  getPublicEventGroups(): Promise<PublicEventGroup[]>;
  getBars(ticker: string, interval: string, fromMs: number, toMs: number): Promise<StoredBars>;
}

export class SiteDatasetError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = 'SiteDatasetError';
  }
}

function barsFromStored(stored: StoredBars): { tsMs: number; close: number }[] {
  return stored.t.map((tsMs, index) => ({ tsMs, close: stored.c[index] ?? Number.NaN }));
}

/**
 * One interval per UTC day, finest first. A day with hourly bars keeps only
 * those bars. A day without them keeps 6-hour bars, otherwise the daily bar.
 * Bars after `nowMs` are left out.
 */
export function mergeBarsFinestFirst(
  series: readonly { tsMs: number; close: number }[][],
  nowMs = Number.POSITIVE_INFINITY
): { tsMs: number; close: number }[] {
  const claimed = new Set<number>();
  const merged: { tsMs: number; close: number }[] = [];
  for (const bars of series) {
    const byDay = new Map<number, { tsMs: number; close: number }[]>();
    for (const bar of bars) {
      if (!Number.isFinite(bar.tsMs) || !Number.isFinite(bar.close) || bar.close <= 0 || bar.tsMs > nowMs) continue;
      const day = Math.floor(bar.tsMs / DAY_MS);
      if (claimed.has(day)) continue;
      const list = byDay.get(day);
      if (list) list.push(bar);
      else byDay.set(day, [bar]);
    }
    for (const [day, list] of byDay) {
      claimed.add(day);
      merged.push(...list);
    }
  }
  merged.sort((a, b) => a.tsMs - b.tsMs || a.close - b.close);
  const unique: { tsMs: number; close: number }[] = [];
  for (const bar of merged) {
    const previous = unique[unique.length - 1];
    if (previous && previous.tsMs === bar.tsMs) continue;
    unique.push(bar);
  }
  return unique;
}

/** BTC-USD bars covering the movers, one interval per UTC day, nothing after now. */
async function btcPriceBars(
  store: V3SiteStore,
  movers: readonly PublicMover[],
  nowMs: number
): Promise<{ tsMs: number; close: number }[]> {
  const times = movers.map((mover) => mover.start_at.getTime()).filter((ms) => Number.isFinite(ms));
  if (times.length === 0) return [];
  const fromMs = Math.min(...times) - 2 * DAY_MS;
  const toMs = Math.max(...times) + 2 * DAY_MS;
  const series = await Promise.all(
    BTC_BAR_INTERVALS.map(async (interval) => barsFromStored(await store.getBars('BTC-USD', interval, fromMs, toMs)))
  );
  return mergeBarsFinestFirst(series, nowMs);
}

async function fetchLiveBtcCandles(): Promise<PricePoint[]> {
  if (process.env.NODE_ENV === 'test') return [];
  const { points } = await fetchRealCoinbaseBtcHistory();
  return points;
}

function loadCurveCache(): PricePoint[] {
  if (process.env.NODE_ENV === 'test') return [];
  return loadCachedBtcCandles();
}

/** Coinbase 6h/1h candles, cached for 30 minutes. A failed fetch uses the disk cache. */
export async function liveBtcCurvePoints(
  nowMs = readNowMs(),
  fetchCandles: () => Promise<readonly PricePoint[]> = fetchLiveBtcCandles,
  loadCache: () => readonly PricePoint[] = loadCurveCache
): Promise<PricePoint[]> {
  if (curveMemo && nowMs >= curveMemo.at && nowMs - curveMemo.at < CURVE_TTL_MS) {
    return curveMemo.points;
  }
  let points: PricePoint[] = [];
  try {
    const fetched = await fetchCandles();
    if (fetched.length > 20) points = fetched.map((point) => ({ ...point }));
  } catch {
    points = [];
  }
  if (points.length === 0) {
    const cached = loadCache();
    if (cached.length > 20) points = cached.map((point) => ({ ...point }));
  }
  if (points.length > 20) curveMemo = { at: nowMs, points };
  return points;
}

export function clearLiveBtcCurveCache(): void {
  curveMemo = null;
}

/**
 * Stable identity of a served timeline. `updatedAt` and `sync.lastSyncedAt` are the
 * read clock, so a poll can ignore them and send `update` only when the rows change.
 */
export function timelineFingerprint(dataset: MarketGraphDataset): string {
  const { updatedAt: _updatedAt, meta: _meta, sync, ...rest } = dataset;
  return JSON.stringify({ ...rest, sync: { ...sync, lastSyncedAt: null } });
}

/** Keep event quotes, and draw the chart from the continuous Coinbase series when we have one. */
export function applyBtcCurve(
  dataset: MarketGraphDataset,
  candles: readonly PricePoint[]
): MarketGraphDataset {
  if (candles.length <= 20) return dataset;
  return { ...dataset, prices: mergeRealCandlesWithSheetPrices(candles, dataset.prices) };
}

/** Live v3 rows mapped onto the timeline dataset. Throws when the store cannot serve v3. */
export async function readV3SiteDataset(
  store: V3SiteStore,
  nowMs: number = readNowMs()
): Promise<MarketGraphDataset> {
  if (!(await store.ready())) {
    throw new SiteDatasetError('v3 store unavailable');
  }
  try {
    const moversPromise = store.getAllPublicMovers();
    const priceBarsPromise = moversPromise.then((movers) => btcPriceBars(store, movers, nowMs));
    const [movers, priceBars, priceMoves, edges, actors, sources, verified, eventGroups] =
      await Promise.all([
        moversPromise,
        priceBarsPromise,
        store.getPublicPriceMoves(),
        store.getPublicEdges(),
        store.getPublicActors(),
        store.getPublicSources(),
        store.getPublicVerified(),
        store.getPublicEventGroups(),
      ]);
    return mapV3ToDataset({
      movers,
      priceMoves,
      edges,
      actors,
      sources,
      verified,
      eventGroups,
      priceBars,
      nowMs,
    });
  } catch (err) {
    if (err instanceof SiteDatasetError) throw err;
    throw new SiteDatasetError('v3 dataset unavailable');
  }
}

export const SITE_DATASET_FRESH_TTL_MS = 30_000;
export const SITE_DATASET_STALE_TTL_MS = 120_000;

interface SiteDatasetCacheEntry {
  dataset: MarketGraphDataset | null;
  fetchedAt: number;
  inFlight: Promise<MarketGraphDataset> | null;
}

let datasetCacheByStore = new WeakMap<V3SiteStore, SiteDatasetCacheEntry>();

function getStoreCacheEntry(store: V3SiteStore): SiteDatasetCacheEntry {
  let entry = datasetCacheByStore.get(store);
  if (!entry) {
    entry = { dataset: null, fetchedAt: 0, inFlight: null };
    datasetCacheByStore.set(store, entry);
  }
  return entry;
}

export function clearSiteDatasetCache(store?: V3SiteStore): void {
  if (store) {
    datasetCacheByStore.delete(store);
    return;
  }
  datasetCacheByStore = new WeakMap<V3SiteStore, SiteDatasetCacheEntry>();
}

export interface ReadCachedSiteDatasetOptions {
  store: V3SiteStore;
  nowMs?: number;
  freshTtlMs?: number;
  staleTtlMs?: number;
  forceRefresh?: boolean;
  read?: (store: V3SiteStore, nowMs: number) => Promise<MarketGraphDataset>;
}

/**
 * Single-flight + stale-while-revalidate cache around `readV3SiteDataset`.
 * - Concurrent cold requests share one MotherDuck read.
 * - Fresh hits return immediately without touching MotherDuck.
 * - Stale hits return immediately and trigger a background refresh.
 * - Errors are never cached.
 * - Under `NODE_ENV=test`, TTL defaults to 0 unless explicitly passed so
 *   test mutations remain immediately visible.
 */
export async function readCachedSiteDataset(
  options: ReadCachedSiteDatasetOptions
): Promise<MarketGraphDataset> {
  const {
    store,
    nowMs = readNowMs(),
    forceRefresh = false,
    read = readV3SiteDataset,
  } = options;
  const isTest = process.env.NODE_ENV === 'test';
  const freshTtlMs = options.freshTtlMs ?? (isTest ? 0 : SITE_DATASET_FRESH_TTL_MS);
  const staleTtlMs = options.staleTtlMs ?? (isTest ? 0 : SITE_DATASET_STALE_TTL_MS);
  const entry = getStoreCacheEntry(store);

  const startRefresh = (): Promise<MarketGraphDataset> => {
    if (entry.inFlight) return entry.inFlight;
    const promise = read(store, nowMs)
      .then((dataset) => {
        entry.dataset = dataset;
        entry.fetchedAt = nowMs;
        return dataset;
      })
      .finally(() => {
        if (entry.inFlight === promise) entry.inFlight = null;
      });
    entry.inFlight = promise;
    return promise;
  };

  if (!forceRefresh && entry.dataset !== null && nowMs >= entry.fetchedAt) {
    const ageMs = nowMs - entry.fetchedAt;
    if (ageMs < freshTtlMs) {
      return entry.dataset;
    }
    if (ageMs < staleTtlMs) {
      void startRefresh().catch(() => {
        // Keep serving the cached snapshot until a later refresh succeeds.
      });
      return entry.dataset;
    }
  }

  return startRefresh();
}

/** Dataset the site serves. Always live v3 rows. A failed read throws and does not fall back. */
export async function readSiteDataset(options: {
  store: V3SiteStore;
  nowMs?: number;
}): Promise<MarketGraphDataset> {
  return readV3SiteDataset(options.store, options.nowMs);
}
