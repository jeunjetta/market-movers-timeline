/**
 * Events plotted on the landing chart.
 * A search plots the matching rows (plus linked earlier causes). An empty
 * query keeps the windowed chart set.
 */

import type { MarketEventNode } from '../types/market-graph.js';
import {
  isEventMatchingSignal,
  isHiddenByCommentaryFilter,
  type SignalFilterMode,
} from './graph-analytics.js';

/**
 * Chart set before search. Key Movers still hides quiet past rows.
 * A start after the page-load clock always plots, whatever the severity.
 * A deep-linked or selected event always plots, including a quiet past row.
 */
export function chartEventsForPlot(
  events: readonly MarketEventNode[],
  options: {
    signalMode: SignalFilterMode;
    hideCommentary: boolean;
    nowMs: number;
    alwaysPlotIds?: readonly (string | null | undefined)[];
  }
): MarketEventNode[] {
  const always = new Set(
    (options.alwaysPlotIds ?? []).filter((id): id is string => typeof id === 'string' && id.length > 0)
  );
  return events.filter((event) => {
    const forced = always.has(event.id);
    if (!forced && isHiddenByCommentaryFilter(event, options.hideCommentary)) return false;
    if (forced) return true;
    if (Number.isFinite(event.timestampMs) && event.timestampMs > options.nowMs) return true;
    return isEventMatchingSignal(event, options.signalMode);
  });
}

export function plottedChartEvents<T extends { id: string }>(
  searchQuery: string,
  windowEvents: readonly T[],
  matchEvents: readonly T[],
  ledUpToEvents: readonly T[] = []
): T[] {
  const source = searchQuery.trim() ? matchEvents : windowEvents;
  const byId = new Map<string, T>();
  for (const event of source) byId.set(event.id, event);
  for (const cause of ledUpToEvents) byId.set(cause.id, cause);
  return [...byId.values()];
}
