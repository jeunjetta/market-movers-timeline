/**
 * Map timeline events onto chart markers and range bands.
 * Labels use the event short text only. `price_move` rows stay annotations.
 */

import { moverShortText } from './mover-text.js';
import { showsExpectedBadge } from './v3-dataset-map.js';

export interface ChartMarkerEvent {
  id: string;
  title: string;
  shortLabel?: string;
  summary?: string;
  timestampMs: number;
  endTimestampMs?: number | null;
  isForecast?: boolean;
}

export interface ChartMarker {
  eventId: string;
  timeMs: number;
  label: string;
  /** Start is still ahead of the page-load clock. */
  future: boolean;
  /** Future forecast: hollow/dashed marker plus the Expected label. */
  expected: boolean;
}

export interface ChartRangeBand {
  eventId: string;
  startMs: number;
  endMs: number;
  label: string;
}

export interface ChartEventGraphics {
  markers: ChartMarker[];
  bands: ChartRangeBand[];
}

/** Short chart label: stored short text (`title`), never the long summary. */
export function eventChartLabel(event: ChartMarkerEvent): string {
  return moverShortText({
    title: event.title,
    shortLabel: event.shortLabel ?? '',
    summary: event.summary ?? '',
  });
}

/** True when the event start is still ahead of `nowMs`. */
export function eventIsFuture(timestampMs: number, nowMs: number): boolean {
  return Number.isFinite(timestampMs) && Number.isFinite(nowMs) && timestampMs > nowMs;
}

/**
 * Chart marker copy. Future forecasts keep movers short text and add Expected.
 * Other rows keep the short label verbatim.
 */
export function eventChartAriaLabel(event: ChartMarkerEvent, nowMs: number): string {
  const label = eventChartLabel(event);
  if (!label) return '';
  if (showsExpectedBadge(event.isForecast, event.timestampMs, nowMs)) {
    return `${label}, Expected`;
  }
  return label;
}

function rangeEndMs(event: ChartMarkerEvent): number | null {
  const end = event.endTimestampMs;
  if (end === null || end === undefined || !Number.isFinite(end)) return null;
  if (end <= event.timestampMs) return null;
  return end;
}

/**
 * Point events become markers. Range events (`endTimestampMs` after the start)
 * become shaded bands and keep a marker at the start so they stay selectable.
 */
export function mapEventsToChartGraphics(
  events: readonly ChartMarkerEvent[],
  minMs: number,
  maxMs: number,
  nowMs: number = Number.POSITIVE_INFINITY
): ChartEventGraphics {
  const markers: ChartMarker[] = [];
  const bands: ChartRangeBand[] = [];
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || maxMs < minMs) {
    return { markers, bands };
  }

  for (const event of events) {
    if (!event.id || !Number.isFinite(event.timestampMs)) continue;
    const label = eventChartLabel(event);
    if (!label) continue;
    const endMs = rangeEndMs(event);
    const startMs = event.timestampMs;
    const overlaps =
      endMs === null
        ? startMs >= minMs && startMs <= maxMs
        : endMs >= minMs && startMs <= maxMs;
    if (!overlaps) continue;

    const future = eventIsFuture(startMs, nowMs);
    markers.push({
      eventId: event.id,
      timeMs: startMs,
      label,
      future,
      expected: showsExpectedBadge(event.isForecast, startMs, nowMs),
    });
    if (endMs !== null) {
      bands.push({
        eventId: event.id,
        startMs: Math.max(startMs, minMs),
        endMs: Math.min(endMs, maxMs),
        label,
      });
    }
  }

  markers.sort((a, b) => a.timeMs - b.timeMs || a.eventId.localeCompare(b.eventId));
  bands.sort((a, b) => a.startMs - b.startMs || a.eventId.localeCompare(b.eventId));
  return { markers, bands };
}

/** Snap a marker time onto the nearest plotted bar so Lightweight Charts can place it. */
export function snapMarkerTimeMs(timeMs: number, barTimes: readonly number[]): number | null {
  if (!Number.isFinite(timeMs) || barTimes.length === 0) return null;
  let best = barTimes[0]!;
  let bestGap = Math.abs(best - timeMs);
  for (let i = 1; i < barTimes.length; i++) {
    const candidate = barTimes[i]!;
    const gap = Math.abs(candidate - timeMs);
    if (gap < bestGap || (gap === bestGap && candidate < best)) {
      best = candidate;
      bestGap = gap;
    }
  }
  return best;
}
