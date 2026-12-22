import type { ChartTimeWindow } from './chart-search-window.js';
import { addEasternDays } from './et-ticks.js';

/** Days before and after the current US Eastern calendar date. */
export const DEFAULT_CHART_WINDOW_DAYS = 7;

export interface ChartWindowEvent {
  id: string;
  timestampMs: number;
}

/**
 * Default chart window: the US Eastern calendar day seven days ago through
 * the Eastern day seven days ahead. Bounds are UTC epoch milliseconds.
 * `nowMs` is injectable so tests can freeze the clock.
 */
export function defaultChartWindow(nowMs: number = Date.now()): ChartTimeWindow {
  const minMs = addEasternDays(nowMs, -DEFAULT_CHART_WINDOW_DAYS);
  const maxMs = addEasternDays(nowMs, DEFAULT_CHART_WINDOW_DAYS + 1) - 1;
  return { minMs, maxMs };
}

/**
 * Keep `window` when `eventMs` already sits inside it. Otherwise centre a
 * matching US Eastern ±7 day window on the deep-linked event so that event
 * sits in the middle of the chart rather than on a stretched edge.
 */
export function chartWindowIncludingEvent(
  window: ChartTimeWindow,
  eventMs: number
): ChartTimeWindow {
  if (!Number.isFinite(eventMs)) return window;
  if (eventMs >= window.minMs && eventMs <= window.maxMs) return window;
  return defaultChartWindow(eventMs);
}

/**
 * Latest event whose timestamp falls inside `window`. Ties keep the higher id.
 * Returns null when the window contains no events.
 */
export function latestEventIdInWindow(
  events: readonly ChartWindowEvent[],
  window: ChartTimeWindow
): string | null {
  let latestId: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    if (!Number.isFinite(event.timestampMs)) continue;
    if (event.timestampMs < window.minMs || event.timestampMs > window.maxMs) continue;
    if (
      event.timestampMs > latestMs ||
      (event.timestampMs === latestMs && (latestId === null || event.id > latestId))
    ) {
      latestMs = event.timestampMs;
      latestId = event.id;
    }
  }
  return latestId;
}

/**
 * Landing selection for a plain `/` load: the latest event inside the default
 * US Eastern today ±7 day window, or null when that window is empty.
 */
export function defaultLandingEventId(
  events: readonly ChartWindowEvent[],
  nowMs: number = Date.now()
): string | null {
  return latestEventIdInWindow(events, defaultChartWindow(nowMs));
}
