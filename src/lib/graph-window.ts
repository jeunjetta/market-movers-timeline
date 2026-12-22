import type { ChartTimeWindow } from './chart-search-window.js';
import { chartWindowIncludingEvent, type ChartWindowEvent } from './chart-default-window.js';

export interface GraphWindowEvent extends ChartWindowEvent {
  timestampMs: number;
}

/** Events whose timestamps sit inside `window`, keeping the original order. */
export function eventsInChartWindow<T extends { timestampMs: number }>(
  events: readonly T[],
  window: ChartTimeWindow
): T[] {
  return events.filter(
    (event) =>
      Number.isFinite(event.timestampMs) &&
      event.timestampMs >= window.minMs &&
      event.timestampMs <= window.maxMs
  );
}

/**
 * Keep the selected event on the network when it sits in `window` even if the
 * Key Movers filter hid it. The chart still selects that latest past row on `/`.
 */
export function includeSelectedWindowEvent<T extends { id: string; timestampMs: number }>(
  windowed: readonly T[],
  allEvents: readonly T[],
  selectedEventId: string | null,
  window: ChartTimeWindow
): T[] {
  if (!selectedEventId) return [...windowed];
  if (windowed.some((event) => event.id === selectedEventId)) return [...windowed];
  const selected = allEvents.find((event) => event.id === selectedEventId);
  if (!selected || !Number.isFinite(selected.timestampMs)) return [...windowed];
  if (selected.timestampMs < window.minMs || selected.timestampMs > window.maxMs) {
    return [...windowed];
  }
  return [...windowed, selected].sort(
    (a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id)
  );
}

/**
 * Network window: the chart landing window, or that same ±7 day span centred
 * on a selected event that sits outside it.
 */
export function networkChartWindow(
  landingWindow: ChartTimeWindow,
  selectedTimestampMs: number | null
): ChartTimeWindow {
  if (selectedTimestampMs == null || !Number.isFinite(selectedTimestampMs)) {
    return landingWindow;
  }
  return chartWindowIncludingEvent(landingWindow, selectedTimestampMs);
}

/**
 * Focus card for the network. Prefer the chart's selected event when it is in
 * the windowed list. Otherwise use the same latest-past / earliest-upcoming
 * rule as `/`. Never fall back to the earliest high-severity row in the dataset.
 */
export function networkFocusEventId(
  events: readonly GraphWindowEvent[],
  selectedEventId: string | null,
  nowMs: number,
  window: ChartTimeWindow
): string | null {
  if (selectedEventId && events.some((event) => event.id === selectedEventId)) {
    return selectedEventId;
  }
  const windowed = eventsInChartWindow(events, window);
  let pastId: string | null = null;
  let pastMs = Number.NEGATIVE_INFINITY;
  let nextId: string | null = null;
  let nextMs = Number.POSITIVE_INFINITY;
  for (const event of windowed) {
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
