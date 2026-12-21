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
  nowMs = Date.now(),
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

function priceAtOrBefore(points: readonly PricePoint[], atMs: number): number | null {
  let price: number | null = null;
  for (const point of points) {
    if (point.timestampMs > atMs) break;
    if (point.btc > 0) price = point.btc;
  }
  return price;
}

/**
 * Keep stored bars and event quotes, and draw the chart from the Coinbase series
 * when we have one. A past event with no stored bar takes the curve price at or
 * before it. An event after the last curve point stays unpriced.
 */
export function applyBtcCurve(
  dataset: MarketGraphDataset,
  candles: readonly PricePoint[]
): MarketGraphDataset {
  if (candles.length <= 20) return dataset;
  const blended = mergeRealCandlesWithSheetPrices(candles, dataset.prices);
  const lastMs = blended[blended.length - 1]?.timestampMs ?? 0;
  const quotes: PricePoint[] = [];
  const events = dataset.events.map((event) => {
    if (event.btcPriceAtTime != null || event.timestampMs > lastMs) return event;
    const btc = priceAtOrBefore(blended, event.timestampMs);
    if (btc == null || btc <= 1000) return event;
    quotes.push({ date: event.date, timestampMs: event.timestampMs, btc, eventId: event.id });
    return { ...event, btcPriceAtTime: btc };
  });
  return {
    ...dataset,
    events,
    prices: quotes.length > 0 ? mergeRealCandlesWithSheetPrices(blended, quotes) : blended,
  };
}

/** Live v3 rows mapped onto the timeline dataset. Throws when the store cannot serve v3. */
export async function readV3SiteDataset(
  store: V3SiteStore,
  nowMs: number = Date.now()
): Promise<MarketGraphDataset> {
  if (!(await store.ready())) {
    throw new SiteDatasetError('v3 store unavailable');
  }
  try {
    const movers = await store.getAllPublicMovers();
    const priceBars = await btcPriceBars(store, movers, nowMs);
    return mapV3ToDataset({
      movers,
      priceMoves: await store.getPublicPriceMoves(),
      edges: await store.getPublicEdges(),
      actors: await store.getPublicActors(),
      sources: await store.getPublicSources(),
      verified: await store.getPublicVerified(),
      eventGroups: await store.getPublicEventGroups(),
      priceBars,
      nowMs,
    });
  } catch (err) {
    if (err instanceof SiteDatasetError) throw err;
    throw new SiteDatasetError('v3 dataset unavailable');
  }
}

/** Dataset the site serves. Always live v3 rows. A failed read throws and does not fall back. */
export async function readSiteDataset(options: {
  store: V3SiteStore;
  nowMs?: number;
}): Promise<MarketGraphDataset> {
  return readV3SiteDataset(options.store, options.nowMs);
}
