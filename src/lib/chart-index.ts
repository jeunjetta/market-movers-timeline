/**
 * Rebase overlay series to 100 at the visible window start.
 * Uses the existing carry-forward base from `price-normalization.ts`.
 */

import {
  findRebaseBase,
  percentChangeFromWindowStart,
  type PriceSeriesLike,
} from './price-normalization.js';

export interface IndexedPoint {
  tsMs: number;
  value: number;
}

export interface IndexedSeries {
  base: number | null;
  baseTimestampMs: number | null;
  points: IndexedPoint[];
}

/**
 * `100 * close / base` for each in-window bar. The first usable print at or
 * before the window start is 100 when that print is the carry-forward base
 * and also falls inside the window; otherwise the first in-window bar is
 * scaled against the carry-forward close.
 */
export function rebaseSeriesToIndex100(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number
): IndexedSeries {
  const base = findRebaseBase(series, windowStartMs, windowEndMs, 'percent');
  if (!base) {
    return { base: null, baseTimestampMs: null, points: [] };
  }

  const pairs: [number, number][] = [];
  const n = Math.min(series.t.length, series.c.length);
  for (let i = 0; i < n; i++) {
    const ts = series.t[i]!;
    const close = series.c[i]!;
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    if (ts < windowStartMs || ts > windowEndMs) continue;
    pairs.push([ts, close]);
  }
  pairs.sort((a, b) => a[0] - b[0]);

  const points: IndexedPoint[] = [];
  for (const [tsMs, close] of pairs) {
    points.push({ tsMs, value: (close / base.value) * 100 });
  }
  return { base: base.value, baseTimestampMs: base.timestampMs, points };
}

/**
 * `%` change from the window start for each in-window bar.
 * Overlay charts share this axis so a stock and BTC stay comparable.
 */
export function rebaseSeriesToPercentChange(
  series: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number
): IndexedSeries {
  const rebased = percentChangeFromWindowStart(series, windowStartMs, windowEndMs);
  return {
    base: rebased.base,
    baseTimestampMs: rebased.baseTimestampMs,
    points: rebased.t.map((tsMs, index) => ({ tsMs, value: rebased.v[index]! })),
  };
}

/** True when two or more priced series should share one indexed axis. */
export function shouldIndexOverlay(seriesCount: number): boolean {
  return seriesCount >= 2;
}
