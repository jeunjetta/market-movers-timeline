import type { MarketGraphMeta } from '../types/market-graph.js';

/** Placeholder shown when a timestamp is missing, unparseable or outside the Date range. */
export const NO_TIME = '—';

const EASTERN_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZoneName: 'short',
});

/**
 * Format an instant as US Eastern wall-clock time with the zone written next to it,
 * e.g. `Dec 12, 2026 11:29 PM EST` (`EST` or `EDT` as applicable).
 * Accepts epoch milliseconds, an ISO string or a Date; returns `—` for anything
 * invalid or out of range instead of throwing.
 */
export function formatEasternClock(value: number | string | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return NO_TIME;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return NO_TIME;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return NO_TIME;
  const parts: Record<string, string> = {};
  for (const part of EASTERN_PARTS.formatToParts(date)) parts[part.type] = part.value;
  const { month, day, year, hour, minute, dayPeriod, timeZoneName } = parts;
  if (!month || !day || !year || !hour || !minute || !dayPeriod || !timeZoneName) return NO_TIME;
  return `${month} ${day}, ${year} ${hour}:${minute} ${dayPeriod} ${timeZoneName}`;
}

/** Compact build/schema label, e.g. `v1.0.0+abc1234 · s16`. */
export function formatBuildLabel(meta: Pick<MarketGraphMeta, 'buildVersion' | 'schemaVersion'> | null | undefined): string {
  if (!meta) return NO_TIME;
  return `${meta.buildVersion} · s${meta.schemaVersion}`;
}
