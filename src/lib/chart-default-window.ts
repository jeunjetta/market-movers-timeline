import type { ChartTimeWindow } from './chart-search-window.js';
import { addEasternDays } from './et-ticks.js';

const DAY_MS = 86_400_000;

/** Days before and after the current US Eastern calendar date. */
export const DEFAULT_CHART_WINDOW_DAYS = 7;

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
 * Keep `window` when `eventMs` already sits inside it. Otherwise expand the
 * nearer edge, with a two-day pad, so a deep-linked event stays on the chart.
 */
export function chartWindowIncludingEvent(
  window: ChartTimeWindow,
  eventMs: number,
  padMs: number = 2 * DAY_MS
): ChartTimeWindow {
  if (!Number.isFinite(eventMs)) return window;
  if (eventMs >= window.minMs && eventMs <= window.maxMs) return window;
  return {
    minMs: Math.min(window.minMs, eventMs - padMs),
    maxMs: Math.max(window.maxMs, eventMs + padMs),
  };
}
