/**
 * Side event-panel sizing and compact row copy for the landing chart.
 * Collapsed rows stay on one line: time · ticker · short text.
 */

import type { DisplayTimezone } from '../types/market-graph';
import { tickerFromEvent } from './chart-event-ticker';
import { formatEventTime } from './graph-analytics';
import { moverShortText, type MoverTextSource } from './mover-text';
import { formatEasternClock } from './time-format';

export const EVENT_PANEL_MIN_WIDTH = 168;
export const EVENT_PANEL_MAX_WIDTH = 480;
export const EVENT_PANEL_DEFAULT_WIDTH = 248;
export const EVENT_PANEL_MIN_HEIGHT = 180;
export const EVENT_PANEL_MAX_HEIGHT = 520;
export const EVENT_PANEL_DEFAULT_HEIGHT = 280;
export const EVENT_PANEL_NARROW_MAX_PX = 639;
export const EVENT_PANEL_WIDTH_KEY = 'mmt-event-panel-width';

/** Read a stored panel width, or the default when storage is missing or invalid. */
export function readStoredEventPanelWidth(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window === 'undefined' ? null : window.localStorage
): number {
  if (!storage) return EVENT_PANEL_DEFAULT_WIDTH;
  try {
    const raw = storage.getItem(EVENT_PANEL_WIDTH_KEY);
    if (raw == null || raw === '') return EVENT_PANEL_DEFAULT_WIDTH;
    const value = Number(raw);
    if (!Number.isFinite(value)) return EVENT_PANEL_DEFAULT_WIDTH;
    return value;
  } catch {
    return EVENT_PANEL_DEFAULT_WIDTH;
  }
}

/** Persist the chosen panel width. Ignore storage failures such as private mode. */
export function writeStoredEventPanelWidth(
  width: number,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window === 'undefined' ? null : window.localStorage
): void {
  if (!storage || !Number.isFinite(width)) return;
  try {
    storage.setItem(EVENT_PANEL_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // Private browsing can refuse localStorage writes.
  }
}

export interface EventPanelRowSource extends MoverTextSource {
  timestampMs: number;
  displayTimeEt?: string;
  displayTimeUtc?: string;
  displayTimeAedt?: string;
  priceMoves?: readonly { ticker?: string | null }[];
}

/** Clamp a dragged panel width so the chart still has room. */
export function clampEventPanelWidth(width: number, containerWidth: number): number {
  const maxByContainer = Math.max(
    EVENT_PANEL_MIN_WIDTH,
    Math.min(EVENT_PANEL_MAX_WIDTH, Math.floor(containerWidth * 0.55))
  );
  if (!Number.isFinite(width)) return EVENT_PANEL_DEFAULT_WIDTH;
  return Math.max(EVENT_PANEL_MIN_WIDTH, Math.min(maxByContainer, Math.round(width)));
}

/** Clamp a dragged bottom-sheet height on a narrow screen. */
export function clampEventPanelHeight(height: number, viewportHeight: number): number {
  const maxByViewport = Math.max(
    EVENT_PANEL_MIN_HEIGHT,
    Math.min(EVENT_PANEL_MAX_HEIGHT, Math.floor(viewportHeight * 0.7))
  );
  if (!Number.isFinite(height)) return EVENT_PANEL_DEFAULT_HEIGHT;
  return Math.max(EVENT_PANEL_MIN_HEIGHT, Math.min(maxByViewport, Math.round(height)));
}

export function eventPanelIsNarrow(viewportWidth: number): boolean {
  return viewportWidth <= EVENT_PANEL_NARROW_MAX_PX;
}

/** Compact Eastern clock for a one-line row, with the zone written next to the time. */
export function compactEventTime(timestampMs: number): string {
  const full = formatEasternClock(timestampMs);
  if (full === '—') return full;
  return full.replace(/, \d{4}/, '');
}

/** Clock and zone only. The date stays on the sticky day header. */
export function compactEventClock(label: string): string {
  if (!label || label === '—') return label || '—';
  const match = /(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]M\s+)?\S+)\s*$/.exec(label);
  return match?.[1] ?? label;
}

export function eventPanelTicker(event: EventPanelRowSource): string {
  return tickerFromEvent(event) ?? '—';
}

/** Clock shown on a compact row. The sticky day header already names the date. */
export function compactEventRowTime(event: EventPanelRowSource, timezone: DisplayTimezone): string {
  if (timezone === 'ET') return compactEventClock(formatEasternClock(event.timestampMs));
  return compactEventClock(
    formatEventTime(
      {
        timestampMs: event.timestampMs,
        displayTimeUtc: event.displayTimeUtc ?? '',
        displayTimeAedt: event.displayTimeAedt ?? '',
        displayTimeEt: event.displayTimeEt ?? '',
      },
      timezone
    )
  );
}

/** Collapsed one-line label: time | title. */
export function compactEventRowLabel(
  event: EventPanelRowSource,
  timezone: DisplayTimezone = 'ET'
): string {
  return `${compactEventRowTime(event, timezone)} | ${moverShortText(event)}`;
}

/**
 * Every compact row can open. Collapsed rows stay one line; opening wraps the
 * verbatim short title, and long text when it differs.
 */
export function compactRowCanExpand(event: EventPanelRowSource): boolean {
  return Boolean(moverShortText(event) || event.summary.trim());
}
