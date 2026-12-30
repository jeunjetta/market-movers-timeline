/**
 * Coarse first-load slice of the public timeline dataset.
 * The landing chart, event list, and default selection only need short labels,
 * times, tickers, long text for search, and prices. Sources, verification,
 * pathway, and actor skews arrive on the full `/api/market/graph` payload
 * after first paint.
 */

import type { MarketEventNode, MarketGraphDataset } from '../types/market-graph.js';

export const GRAPH_SUMMARY_DETAIL = 'summary';
export const GRAPH_FULL_PATH = '/api/market/graph';
export const GRAPH_SUMMARY_PATH = '/api/market/graph?detail=summary';

export type DatasetDetail = 'summary' | 'full';

export function isSummaryDataset(dataset: MarketGraphDataset | null | undefined): boolean {
  return dataset?.detail === GRAPH_SUMMARY_DETAIL;
}

function summaryEvent(event: MarketEventNode): MarketEventNode {
  return {
    ...event,
    sources: [],
    verificationHistory: [],
    latestVerification: null,
    whoBenefits: '',
    perceivedImpactPathway: '',
    actorSkews: [],
    createdByName: undefined,
  };
}

/** Drop fine detail that first paint does not need. Public fields stay verbatim. */
export function toSummaryDataset(dataset: MarketGraphDataset): MarketGraphDataset {
  return {
    ...dataset,
    detail: GRAPH_SUMMARY_DETAIL,
    events: dataset.events.map(summaryEvent),
  };
}

export function graphPathForDetail(detail: DatasetDetail): string {
  return detail === GRAPH_SUMMARY_DETAIL ? GRAPH_SUMMARY_PATH : GRAPH_FULL_PATH;
}

/**
 * Stable identity of a served timeline. `updatedAt` is the read clock, so two
 * reads of the same rows share a revision even when the clock moved.
 */
export function datasetRevision(dataset: MarketGraphDataset): string {
  const { updatedAt: _updatedAt, meta: _meta, sync, detail: _detail, ...rest } = dataset;
  return JSON.stringify({
    ...rest,
    sync: { ...sync, lastSyncedAt: null },
  });
}

/** Short stable id for ETag / SSE `rev`, derived from `datasetRevision`. */
export function datasetRevisionId(dataset: MarketGraphDataset): string {
  const raw = datasetRevision(dataset);
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
