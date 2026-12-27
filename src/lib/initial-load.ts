import type { MarketGraphDataset } from '../types/market-graph.js';

export type GraphFetcher = (input: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

type PrefetchOutcome =
  | { ok: true; dataset: MarketGraphDataset }
  | { ok: false; error: Error };

let inFlightPrefetch: Promise<PrefetchOutcome> | null = null;

async function fetchMarketGraphOutcome(fetcher: GraphFetcher): Promise<PrefetchOutcome> {
  try {
    const res = await fetcher('/api/market/graph');
    if (!res.ok) {
      return { ok: false, error: new Error(`HTTP ${res.status}`) };
    }
    const dataset = (await res.json()) as MarketGraphDataset;
    return { ok: true, dataset };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err : new Error('Unable to load market graph.'),
    };
  }
}

/**
 * Begin fetching `/api/market/graph` as soon as the app boots so it runs in
 * parallel with `/api/auth/config` rather than waiting for React + Clerk mount.
 */
export function startMarketGraphPrefetch(fetcher: GraphFetcher = fetch): void {
  if (inFlightPrefetch) return;
  inFlightPrefetch = fetchMarketGraphOutcome(fetcher);
}

/**
 * Consume the boot prefetch once (or fetch fresh if none is active).
 * Throws on HTTP or network failure just like a direct `fetch('/api/market/graph')`.
 */
export async function consumeMarketGraphPrefetch(
  fetcher: GraphFetcher = fetch
): Promise<MarketGraphDataset> {
  const pending = inFlightPrefetch;
  inFlightPrefetch = null;
  const outcome = pending ? await pending : await fetchMarketGraphOutcome(fetcher);
  if (!outcome.ok) throw outcome.error;
  return outcome.dataset;
}

/** Reset module state (used in unit tests). */
export function resetMarketGraphPrefetch(): void {
  inFlightPrefetch = null;
}

/**
 * Open the SSE stream only after the initial `/api/market/graph` payload finishes
 * so initial load does not download two full dataset payloads in parallel.
 */
export function shouldConnectDatasetStream(loading: boolean): boolean {
  return !loading;
}
