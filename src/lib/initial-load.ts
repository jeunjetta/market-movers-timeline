import type { MarketGraphDataset } from '../types/market-graph.js';
import { GRAPH_FULL_PATH, GRAPH_SUMMARY_PATH, datasetRevisionId } from './graph-summary.js';
import { readDatasetCache, writeDatasetCache } from './dataset-cache.js';

export type GraphFetcher = (
  input: string,
  init?: { headers?: Record<string, string> }
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

type PrefetchOutcome =
  | { ok: true; dataset: MarketGraphDataset; etag: string | null }
  | { ok: false; error: Error };

let inFlightPrefetch: Promise<PrefetchOutcome> | null = null;
let lastFullDataset: MarketGraphDataset | null = null;
let latestDataset: MarketGraphDataset | null = null;

async function fetchMarketGraphOutcome(
  fetcher: GraphFetcher,
  path: string,
  etag?: string | null
): Promise<PrefetchOutcome> {
  try {
    const headers: Record<string, string> = {};
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetcher(path, { headers });
    if (res.status === 304) {
      const cached = readDatasetCache();
      if (cached) return { ok: true, dataset: cached.dataset, etag: cached.etag };
      return { ok: false, error: new Error('HTTP 304') };
    }
    if (!res.ok) {
      return { ok: false, error: new Error(`HTTP ${res.status}`) };
    }
    const dataset = (await res.json()) as MarketGraphDataset;
    const nextEtag = res.headers?.get('etag') ?? null;
    latestDataset = dataset;
    if (dataset.detail !== 'summary') {
      lastFullDataset = dataset;
      writeDatasetCache(dataset, nextEtag);
    }
    return { ok: true, dataset, etag: nextEtag };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err : new Error('Unable to load market graph.'),
    };
  }
}

/**
 * Begin fetching the coarse `/api/market/graph?detail=summary` payload as soon
 * as the app boots so it runs in parallel with `/api/auth/config`.
 */
export function startMarketGraphPrefetch(fetcher: GraphFetcher = fetch): void {
  if (inFlightPrefetch) return;
  inFlightPrefetch = fetchMarketGraphOutcome(fetcher, GRAPH_SUMMARY_PATH);
}

/**
 * Consume the boot prefetch once (or fetch fresh if none is active).
 * Throws on HTTP or network failure just like a direct graph fetch.
 */
export async function consumeMarketGraphPrefetch(
  fetcher: GraphFetcher = fetch
): Promise<MarketGraphDataset> {
  const pending = inFlightPrefetch;
  inFlightPrefetch = null;
  const outcome = pending ? await pending : await fetchMarketGraphOutcome(fetcher, GRAPH_SUMMARY_PATH);
  if (!outcome.ok) throw outcome.error;
  return outcome.dataset;
}

/** Full public dataset, including sources and verification history. */
export async function fetchFullMarketGraph(fetcher: GraphFetcher = fetch): Promise<MarketGraphDataset> {
  const cached = readDatasetCache();
  const outcome = await fetchMarketGraphOutcome(fetcher, GRAPH_FULL_PATH, cached?.etag);
  if (!outcome.ok) throw outcome.error;
  return outcome.dataset;
}

export function peekCachedMarketGraph(): MarketGraphDataset | null {
  if (lastFullDataset) return lastFullDataset;
  if (latestDataset) return latestDataset;
  return readDatasetCache()?.dataset ?? null;
}

export function rememberFullMarketGraph(dataset: MarketGraphDataset): void {
  latestDataset = dataset;
  if (dataset.detail === 'summary') return;
  lastFullDataset = dataset;
  writeDatasetCache(dataset, readDatasetCache()?.etag ?? null);
}

/** Reset module state (used in unit tests). */
export function resetMarketGraphPrefetch(): void {
  inFlightPrefetch = null;
  lastFullDataset = null;
  latestDataset = null;
}

/**
 * Open the SSE stream only after the full graph is in memory.
 * A coarse summary has a different revision than the full payload, so
 * connecting earlier would download the uncompressed full dataset on `init`.
 */
export function shouldConnectDatasetStream(
  loading: boolean,
  dataset?: MarketGraphDataset | null
): boolean {
  if (loading || !dataset) return false;
  return dataset.detail !== 'summary';
}

export function datasetStreamUrl(
  updatedAt: string | null | undefined,
  dataset?: MarketGraphDataset | null
): string {
  const params = new URLSearchParams();
  if (updatedAt) params.set('have', updatedAt);
  if (dataset) params.set('rev', datasetRevisionId(dataset));
  const query = params.toString();
  return query ? `/api/market/stream?${query}` : '/api/market/stream';
}
