import type { ChartTimeWindow } from './chart-search-window.js';
import { addEasternDays, easternParts } from './et-ticks.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Days before and after the current US Eastern calendar date. */
export const DEFAULT_CHART_WINDOW_DAYS = 7;

export interface ChartWindowEvent {
  id: string;
  timestampMs: number;
}

/**
 * Reader-facing US Eastern label for a chart window, e.g. `15 Dec – 29 Dec 2026 ET`.
 * Uses the Eastern calendar day of each bound so the zone stays explicit.
 */
export function formatChartWindowEtLabel(window: ChartTimeWindow): string {
  const start = easternParts(window.minMs);
  const end = easternParts(window.maxMs);
  if (!start || !end) return 'US Eastern window';
  const startDay = `${start.day} ${MONTHS[start.month - 1]}`;
  const endDay = `${end.day} ${MONTHS[end.month - 1]}`;
  if (start.year === end.year) return `${startDay} – ${endDay} ${end.year} ET`;
  return `${startDay} ${start.year} – ${endDay} ${end.year} ET`;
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

const CAUSE_WINDOW_PAD_MS = 12 * 3_600_000;

/**
 * Stretch `window` so every timestamp sits inside it. A 12-hour pad keeps an
 * edge marker off the plot boundary. Unchanged when every timestamp is already inside.
 */
export function expandChartWindowToInclude(
  window: ChartTimeWindow,
  timestamps: readonly number[]
): ChartTimeWindow {
  let minMs = window.minMs;
  let maxMs = window.maxMs;
  let stretched = false;
  for (const ts of timestamps) {
    if (!Number.isFinite(ts)) continue;
    if (ts < minMs) {
      minMs = ts;
      stretched = true;
    }
    if (ts > maxMs) {
      maxMs = ts;
      stretched = true;
    }
  }
  if (!stretched) return window;
  return {
    minMs: minMs < window.minMs ? minMs - CAUSE_WINDOW_PAD_MS : minMs,
    maxMs: maxMs > window.maxMs ? maxMs + CAUSE_WINDOW_PAD_MS : maxMs,
  };
}

/**
 * Shared chart and network window for the current selection.
 * Uses the page-load today ±7 ET span, or that same span centred on a selected
 * event that sits outside it. A later Ledger, network, or chart click uses this
 * same rule so both views move together without a reload.
 * `linkedTimestamps` then stretches that window to cover linked earlier causes.
 */
export function selectionChartWindow(
  nowMs: number,
  selectedTimestampMs: number | null,
  linkedTimestamps: readonly number[] = []
): ChartTimeWindow {
  const base = defaultChartWindow(nowMs);
  const selected =
    selectedTimestampMs == null ? base : chartWindowIncludingEvent(base, selectedTimestampMs);
  return expandChartWindowToInclude(selected, linkedTimestamps);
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
 * Landing selection for a plain `/` load, using the page-load clock.
 * Prefer the latest event at or before `nowMs` inside the US Eastern today ±7
 * day window. If that window has no past events, use the earliest upcoming
 * event in it. Ties keep the higher id. Returns null when the window is empty.
 */
export function defaultLandingEventId(
  events: readonly ChartWindowEvent[],
  nowMs: number = Date.now()
): string | null {
  const window = defaultChartWindow(nowMs);
  let pastId: string | null = null;
  let pastMs = Number.NEGATIVE_INFINITY;
  let nextId: string | null = null;
  let nextMs = Number.POSITIVE_INFINITY;
  for (const event of events) {
    if (!Number.isFinite(event.timestampMs)) continue;
    if (event.timestampMs < window.minMs || event.timestampMs > window.maxMs) continue;
    if (event.timestampMs <= nowMs) {
      if (
        event.timestampMs > pastMs ||
        (event.timestampMs === pastMs && (pastId === null || event.id > pastId))
      ) {
        pastMs = event.timestampMs;
        pastId = event.id;
      }
      continue;
    }
    if (
      event.timestampMs < nextMs ||
      (event.timestampMs === nextMs && (nextId === null || event.id > nextId))
    ) {
      nextMs = event.timestampMs;
      nextId = event.id;
    }
  }
  return pastId ?? nextId;
}
