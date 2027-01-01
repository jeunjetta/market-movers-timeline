/**
 * Coarse first-load slice of the public timeline dataset.
 * The landing chart, event list, and default selection only need short labels,
 * times, tickers, long text for search, and the landing-window price curve.
 * Sources, verification, pathway, actor skews, and older prices arrive on the
 * full `/api/market/graph` payload after first paint.
 */

import type { MarketEventNode, MarketGraphDataset, PricePoint } from '../types/market-graph.js';
import { defaultChartWindow } from './chart-default-window.js';

const DAY_MS = 86_400_000;
/** Extra history kept before the landing window so the fallback line can start. */
const SUMMARY_PRICE_PAD_MS = 2 * DAY_MS;

export const GRAPH_SUMMARY_DETAIL = 'summary';
export const GRAPH_FULL_PATH = '/api/market/graph';
export const GRAPH_SUMMARY_PATH = '/api/market/graph?detail=summary';

export type DatasetDetail = 'summary' | 'full';

export function isSummaryDataset(dataset: MarketGraphDataset | null | undefined): boolean {
  return dataset?.detail === GRAPH_SUMMARY_DETAIL;
}

function summaryEvent(event: MarketEventNode): MarketEventNode {
  const {
    displayTimeAedt: _displayTimeAedt,
    createdAt: _createdAt,
    createdByName: _createdByName,
    ...rest
  } = event;
  return {
    ...rest,
    sources: [],
    verificationHistory: [],
    latestVerification: null,
    whoBenefits: '',
    perceivedImpactPathway: '',
    actorSkews: [],
  };
}

/**
 * Keep the landing-window curve, plus the last quote before it so the fallback
 * line can start. Older history returns on the full graph.
 */
export function summaryPricesForLanding(
  prices: readonly PricePoint[],
  nowMs: number
): PricePoint[] {
  const window = defaultChartWindow(nowMs);
  const fromMs = window.minMs - SUMMARY_PRICE_PAD_MS;
  const kept: PricePoint[] = [];
  let before: PricePoint | null = null;
  for (const point of prices) {
    if (!Number.isFinite(point.timestampMs)) continue;
    if (point.timestampMs < fromMs) {
      before = point;
      continue;
    }
    if (point.timestampMs > window.maxMs) continue;
    kept.push(point);
  }
  if (before && (kept.length === 0 || kept[0]!.timestampMs > fromMs)) {
    return [before, ...kept];
  }
  return kept;
}

/** Drop fine detail that first paint does not need. Public fields stay verbatim. */
export function toSummaryDataset(
  dataset: MarketGraphDataset,
  nowMs: number = Date.now()
): MarketGraphDataset {
  return {
    ...dataset,
    detail: GRAPH_SUMMARY_DETAIL,
    events: dataset.events.map(summaryEvent),
    prices: summaryPricesForLanding(dataset.prices, nowMs),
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
