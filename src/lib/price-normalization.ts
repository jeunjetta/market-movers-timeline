/**
 * Pure price-normalization helpers for overlaying several tickers on one chart.
 *
 * Every series keeps its own timestamps: 24/7 crypto keeps weekend bars and market-hours
 * equities keep their gaps. Nothing here invents a bar for a time a market was closed.
 */
import type { NormalizeMode } from '../types/price-series.js';

export interface PriceSeriesLike {
  t: readonly number[];
  c: readonly number[];
  normalize?: NormalizeMode;
}

export type BaseSource = 'carry-forward' | 'first-in-window';

export interface RebaseBase {
  value: number;
  timestampMs: number;
  source: BaseSource;
}

export interface RebasedSeries {
  mode: NormalizeMode;
  /** Base close used for the window, or null when no usable bar exists. */
  base: number | null;
  baseTimestampMs: number | null;
  baseSource: BaseSource | null;
  /** In-window timestamps (the series' own bars, never fabricated). */
  t: number[];
  /** Rebased values: % change (`percent`) or point change (`delta`) from the base. */
  v: number[];
}

function isUsableBase(value: number, mode: NormalizeMode): boolean {
  if (!Number.isFinite(value)) return false;
  return mode === 'delta' || value !== 0;
}

/**
 * Pick the rebase base for a window using carry-forward:
 * the last close at or before `windowStartMs`, otherwise the first bar inside the window.
 */
export function findRebaseBase(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number,
  mode: NormalizeMode = series.normalize ?? 'percent'
): RebaseBase | null {
  const { t, c } = series;
  const n = Math.min(t.length, c.length);
  let carry: RebaseBase | null = null;
  for (let i = 0; i < n; i++) {
    const ts = t[i]!;
    if (!Number.isFinite(ts) || ts > windowStartMs) continue;
    const value = c[i]!;
    if (!isUsableBase(value, mode)) continue;
    if (!carry || ts >= carry.timestampMs) {
      carry = { value, timestampMs: ts, source: 'carry-forward' };
    }
  }
  if (carry) return carry;

  let first: RebaseBase | null = null;
  for (let i = 0; i < n; i++) {
    const ts = t[i]!;
    if (!Number.isFinite(ts) || ts < windowStartMs || ts > windowEndMs) continue;
    const value = c[i]!;
    if (!isUsableBase(value, mode)) continue;
    if (!first || ts < first.timestampMs) {
      first = { value, timestampMs: ts, source: 'first-in-window' };
    }
  }
  return first;
}

/**
 * Rebase a series to the visible window `[windowStartMs, windowEndMs]`.
 * - `percent`: `(c / base - 1) * 100`
 * - `delta`:   `c - base` (points, or yield percentage points for `^TNX`)
 * Only the series' own in-window bars are returned, in time order.
 */
export function rebaseSeriesToWindow(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number,
  mode: NormalizeMode = series.normalize ?? 'percent'
): RebasedSeries {
  const base = findRebaseBase(series, windowStartMs, windowEndMs, mode);
  if (!base) {
    return { mode, base: null, baseTimestampMs: null, baseSource: null, t: [], v: [] };
  }
  const pairs: [number, number][] = [];
  const n = Math.min(series.t.length, series.c.length);
  for (let i = 0; i < n; i++) {
    const ts = series.t[i]!;
    const close = series.c[i]!;
    if (!Number.isFinite(ts) || !Number.isFinite(close)) continue;
    if (ts < windowStartMs || ts > windowEndMs) continue;
    pairs.push([ts, close]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const t: number[] = [];
  const v: number[] = [];
  for (const [ts, close] of pairs) {
    t.push(ts);
    v.push(mode === 'percent' ? (close / base.value - 1) * 100 : close - base.value);
  }
  return {
    mode,
    base: base.value,
    baseTimestampMs: base.timestampMs,
    baseSource: base.source,
    t,
    v,
  };
}

/** % change from the window start (carry-forward base). */
export function percentChangeFromWindowStart(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number
): RebasedSeries {
  return rebaseSeriesToWindow(series, windowStartMs, windowEndMs, 'percent');
}

/** Point change from the window start, for yields and volatility indices (`^TNX`, `^VIX`). */
export function pointDeltaFromWindowStart(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number
): RebasedSeries {
  return rebaseSeriesToWindow(series, windowStartMs, windowEndMs, 'delta');
}

/** Point-delta series are shown on a secondary axis. */
export function usesSecondaryAxis(mode: NormalizeMode): boolean {
  return mode === 'delta';
}

export interface ValueAtCursor {
  index: number;
  timestampMs: number;
  value: number;
  /** Cursor time minus the bar time. */
  gapMs: number;
  /** True when the cursor is further past the bar than one expected bar spacing (e.g. weekend, after hours). */
  isStaleGap: boolean;
}

/** Median spacing between consecutive bars, or null for fewer than two bars. */
export function medianBarSpacingMs(t: readonly number[]): number | null {
  const diffs: number[] = [];
  for (let i = 1; i < t.length; i++) {
    const d = t[i]! - t[i - 1]!;
    if (Number.isFinite(d) && d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return null;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)]!;
}

/**
 * Crosshair lookup: the last bar at or before `timestampMs` (binary search on sorted `t`).
 * `isStaleGap` flags a cursor that sits in a gap (market closed / missing data), judged against
 * `expectedBarMs` (defaults to the series' median bar spacing).
 */
export function getValueAtOrBefore(
  series: PriceSeriesLike,
  timestampMs: number,
  options: { expectedBarMs?: number } = {}
): ValueAtCursor | null {
  const { t, c } = series;
  let lo = 0;
  let hi = Math.min(t.length, c.length) - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! <= timestampMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  while (found >= 0 && !Number.isFinite(c[found]!)) found--;
  if (found < 0) return null;
  const barTs = t[found]!;
  const gapMs = timestampMs - barTs;
  const expected = options.expectedBarMs ?? medianBarSpacingMs(t);
  const isStaleGap = expected !== null && gapMs > expected;
  return { index: found, timestampMs: barTs, value: c[found]!, gapMs, isStaleGap };
}
