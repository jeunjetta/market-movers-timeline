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

export const SYDNEY_ZONE = 'Australia/Sydney';

const SYDNEY_PARTS = new Intl.DateTimeFormat('en-AU', {
  timeZone: SYDNEY_ZONE,
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZoneName: 'short',
});

function instantMs(value: number | string | Date | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? ms : null;
}

/** Sydney abbreviation for one instant, from Intl (`AEST` or `AEDT`). */
export function sydneyZoneAbbr(value: number | string | Date | null | undefined): string {
  const ms = instantMs(value);
  if (ms === null) return '';
  const name = SYDNEY_PARTS.formatToParts(new Date(ms)).find((part) => part.type === 'timeZoneName')?.value;
  return name ?? '';
}

/**
 * Format an instant in Australia/Sydney with the abbreviation Intl returns for that date.
 * Returns `—` when the instant is invalid.
 */
export function formatSydneyClock(value: number | string | Date | null | undefined): string {
  const ms = instantMs(value);
  if (ms === null) return NO_TIME;
  const parts: Record<string, string> = {};
  for (const part of SYDNEY_PARTS.formatToParts(new Date(ms))) parts[part.type] = part.value;
  const { month, day, year, hour, minute, dayPeriod, timeZoneName } = parts;
  if (!month || !day || !year || !hour || !minute || !dayPeriod || !timeZoneName) return NO_TIME;
  return `${day} ${month} ${year}, ${hour}:${minute} ${dayPeriod} ${timeZoneName}`;
}

/** Sydney abbreviation for the visible rows: `AEST`, `AEDT`, `AEDT/AEST`, or `Sydney` when none apply. */
export function sydneyZoneLabel(timestamps: readonly number[]): string {
  const abbrs = [...new Set(timestamps.map((ms) => sydneyZoneAbbr(ms)).filter(Boolean))].sort();
  if (abbrs.length === 1) return abbrs[0]!;
  if (abbrs.length > 1) return abbrs.join('/');
  return 'Sydney';
}

/** Ledger CSV header for the Sydney column, derived from the rows being exported. */
export function sydneyCsvHeader(timestamps: readonly number[]): string {
  const label = sydneyZoneLabel(timestamps);
  return label === 'Sydney' ? 'Date/time (Australia/Sydney)' : `Date/time (${label})`;
}

/** Reader-facing ledger zone: Sydney uses the abbreviation that fits the visible rows. */
export function ledgerZoneLabel(
  tz: 'UTC' | 'AEDT' | 'ET',
  timestamps: readonly number[]
): string {
  if (tz === 'AEDT') return sydneyZoneLabel(timestamps);
  return tz;
}

/** Compact build/schema label, e.g. `v1.0.0+abc1234 · s17`. */
export function formatBuildLabel(meta: Pick<MarketGraphMeta, 'buildVersion' | 'schemaVersion'> | null | undefined): string {
  if (!meta) return NO_TIME;
  return `${meta.buildVersion} · s${meta.schemaVersion}`;
}
