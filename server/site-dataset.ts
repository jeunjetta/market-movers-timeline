/**
 * The site's dataset read. `/api/market/graph` and `/api/market/stream` call
 * this module only. The published timeline is live v3 rows; there is no JSON fallback.
 */

import { mapV3ToDataset } from '../src/lib/v3-dataset-map.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';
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

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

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
    let priceBars: { tsMs: number; close: number }[] = [];
    if (movers.length > 0) {
      const times = movers.map((mover) => mover.start_at.getTime()).filter((ms) => Number.isFinite(ms));
      if (times.length > 0) {
        const fromMs = Math.min(...times) - HOUR_MS;
        const toMs = Math.max(...times) + DAY_MS;
        priceBars = barsFromStored(await store.getBars('BTC-USD', '1h', fromMs, toMs));
      }
    }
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
