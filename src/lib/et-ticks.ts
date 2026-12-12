/**
 * US Eastern (New York) time helpers for the ECharts 6 `?chart=v2` spike (#39).
 *
 * ECharts time axes place ticks in the browser's local zone (or UTC with
 * `useUTC`), never in an arbitrary IANA zone. To get ticks on New York
 * midnights for every reader (and on any CI runner), the chart plots
 * "ET wall-clock" milliseconds: the instant shifted by its own Eastern UTC
 * offset, read back with UTC getters. These helpers do that conversion and
 * format the axis labels, handling the `EST`/`EDT` switch (23- and 25-hour days).
 */

export const ET_ZONE = 'America/New_York';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type EasternZone = 'EST' | 'EDT';

export interface EasternParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  zone: EasternZone;
}

const PARTS_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: ET_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

function isValidMs(ms: number): boolean {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15;
}

/** Wall-clock parts of an instant in New York, or null for an invalid instant. */
export function easternParts(ms: number): EasternParts | null {
  if (!isValidMs(ms)) return null;
  const raw: Record<string, string> = {};
  for (const part of PARTS_FORMAT.formatToParts(new Date(ms))) raw[part.type] = part.value;
  return {
    year: Number(raw.year),
    month: Number(raw.month),
    day: Number(raw.day),
    hour: Number(raw.hour) % 24,
    minute: Number(raw.minute),
    zone: raw.timeZoneName === 'EDT' ? 'EDT' : 'EST',
  };
}

/** Eastern UTC offset in minutes at an instant: -300 (EST) or -240 (EDT). */
export function easternOffsetMinutes(ms: number): number {
  const p = easternParts(ms);
  if (!p) return -300;
  const wallMinute = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const instantMinute = Math.floor(ms / 60_000) * 60_000;
  return Math.round((wallMinute - instantMinute) / 60_000);
}

/** `EST` or `EDT` at an instant. */
export function easternZone(ms: number): EasternZone {
  return easternOffsetMinutes(ms) === -240 ? 'EDT' : 'EST';
}

/** Instant -> ET wall-clock ms (the value the v2 chart plots on its UTC time axis). */
export function toEtWallMs(ms: number): number {
  return ms + easternOffsetMinutes(ms) * 60_000;
}

/**
 * ET wall-clock ms -> instant. Wall times inside the spring-forward gap map to
 * the instant one hour later; repeated fall-back wall times resolve to EDT (first pass).
 */
export function fromEtWallMs(wallMs: number): number {
  const asEdt = wallMs + 240 * 60_000;
  if (easternOffsetMinutes(asEdt) === -240) return asEdt;
  return wallMs + 300 * 60_000;
}

/** Instant of New York midnight that starts the Eastern day containing `ms`. */
export function easternDayStart(ms: number): number {
  const p = easternParts(ms);
  if (!p) return Number.NaN;
  const utcMidnight = Date.UTC(p.year, p.month - 1, p.day);
  const guess = utcMidnight - easternOffsetMinutes(ms) * 60_000;
  return utcMidnight - easternOffsetMinutes(guess) * 60_000;
}

/** Instant of the New York midnight `days` Eastern days after the day containing `ms`. */
export function addEasternDays(ms: number, days: number): number {
  const start = easternDayStart(ms);
  if (!Number.isFinite(start)) return Number.NaN;
  // Land at noon of the target day so 23h and 25h DST days cannot skip or repeat a date.
  return easternDayStart(start + days * DAY_MS + 12 * HOUR_MS);
}

/** Length in hours of the Eastern day containing `ms` (23 or 25 on DST switch days). */
export function easternDayLengthHours(ms: number): number {
  const start = easternDayStart(ms);
  return (addEasternDays(start, 1) - start) / HOUR_MS;
}

/** True when an instant is exactly New York midnight. */
export function isEasternMidnight(ms: number): boolean {
  const p = easternParts(ms);
  return Boolean(p && p.hour === 0 && p.minute === 0 && ms % 60_000 === 0);
}

/** New York midnights in `(startMs, endMs]`, capped at `maxCount`. */
export function easternDayBoundaries(startMs: number, endMs: number, maxCount = 400): number[] {
  if (!isValidMs(startMs) || !isValidMs(endMs) || endMs <= startMs) return [];
  const out: number[] = [];
  let next = addEasternDays(startMs, 1);
  while (next <= endMs && out.length < maxCount) {
    out.push(next);
    next = addEasternDays(next, 1);
  }
  return out;
}

/** `EST`, `EDT` or `EST/EDT` for a visible range (sampled daily, so a DST switch is never missed). */
export function zoneLabelForRange(startMs: number, endMs: number): string {
  if (!isValidMs(startMs) || !isValidMs(endMs)) return 'ET';
  const lo = Math.min(startMs, endMs);
  const hi = Math.max(startMs, endMs);
  const zones = new Set<EasternZone>([easternZone(lo), easternZone(hi)]);
  const step = Math.max(DAY_MS, (hi - lo) / 800);
  for (let t = lo; t < hi && zones.size < 2; t += step) zones.add(easternZone(t));
  return zones.size > 1 ? 'EST/EDT' : [...zones][0];
}

function clock(hour: number, minute: number): string {
  const suffix = hour < 12 ? 'AM' : 'PM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0
    ? h12 + ' ' + suffix
    : h12 + ':' + String(minute).padStart(2, '0') + ' ' + suffix;
}

/**
 * Axis label for an ET wall-clock tick value, given the visible span in ms.
 * - span up to 3 days: `3 PM` / `3:30 PM`, and `Dec 12` on midnights
 * - span up to ~5 months: `Dec 12`, with the year on Jan 1 (`Jan 1, 2027`)
 * - longer: `Dec 2026` (never an ambiguous two-digit year)
 */
export function formatEtWallTick(wallMs: number, visibleSpanMs: number): string {
  if (!isValidMs(wallMs)) return '';
  const d = new Date(wallMs);
  const month = MONTHS[d.getUTCMonth()];
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const span = Number.isFinite(visibleSpanMs) && visibleSpanMs > 0 ? visibleSpanMs : 30 * DAY_MS;
  if (span <= 3 * DAY_MS) {
    if (hour === 0 && minute === 0) return month + ' ' + day;
    return clock(hour, minute);
  }
  if (span <= 150 * DAY_MS) {
    if (d.getUTCMonth() === 0 && day === 1) return month + ' 1, ' + d.getUTCFullYear();
    return month + ' ' + day;
  }
  return month + ' ' + d.getUTCFullYear();
}

/** Full ET label for an ET wall-clock value, e.g. `Dec 12, 2026 3:05 PM EST`. */
export function formatEtWallFull(wallMs: number): string {
  if (!isValidMs(wallMs)) return '—';
  const d = new Date(wallMs);
  const zone = easternZone(fromEtWallMs(wallMs));
  return (
    MONTHS[d.getUTCMonth()] +
    ' ' +
    d.getUTCDate() +
    ', ' +
    d.getUTCFullYear() +
    ' ' +
    clock(d.getUTCHours(), d.getUTCMinutes()) +
    ' ' +
    zone
  );
}

/** Date-only ET label for an ET wall-clock value, e.g. `Dec 12, 2026`. */
export function formatEtWallDate(wallMs: number): string {
  if (!isValidMs(wallMs)) return '—';
  const d = new Date(wallMs);
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
}
