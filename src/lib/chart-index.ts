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

/**
 * Convert indicator values onto the same percent axis as the primary series.
 * The base is the primary series carry-forward close, not the indicator's own
 * first print, so SMA / EMA stay aligned with the plotted price line.
 */
export function rebaseIndicatorToPercentChange(
  points: readonly { tsMs: number; value: number }[],
  primary: PriceSeriesLike,
  windowStartMs: number,
  windowEndMs: number
): IndexedPoint[] {
  const base = findRebaseBase(primary, windowStartMs, windowEndMs, 'percent');
  if (!base) return [];
  const out: IndexedPoint[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.tsMs) || !Number.isFinite(point.value)) continue;
    if (point.tsMs < windowStartMs || point.tsMs > windowEndMs) continue;
    out.push({ tsMs: point.tsMs, value: (point.value / base.value - 1) * 100 });
  }
  return out;
}

function seriesFromBars(bars: readonly { tsMs: number; close: number }[]): PriceSeriesLike {
  return {
    t: bars.map((bar) => bar.tsMs),
    c: bars.map((bar) => bar.close),
  };
}

/**
 * Indicator points for the landing chart. Overlay mode rebases onto the
 * primary percent axis. If hourly primary bars have not arrived yet, rebase
 * against the daily closes that SMA / EMA were computed from.
 */
export function plottedIndicatorPoints(
  points: readonly { tsMs: number; value: number }[],
  options: {
    indexed: boolean;
    primaryBars: readonly { tsMs: number; close: number }[];
    dailyBars: readonly { tsMs: number; close: number }[];
    windowMinMs: number;
    windowMaxMs: number;
  }
): IndexedPoint[] {
  if (!options.indexed) {
    return points
      .filter((point) => Number.isFinite(point.tsMs) && Number.isFinite(point.value))
      .map((point) => ({ tsMs: point.tsMs, value: point.value }));
  }
  const fromPrimary = rebaseIndicatorToPercentChange(
    points,
    seriesFromBars(options.primaryBars),
    options.windowMinMs,
    options.windowMaxMs
  );
  if (fromPrimary.length > 0) return fromPrimary;
  return rebaseIndicatorToPercentChange(
    points,
    seriesFromBars(options.dailyBars),
    options.windowMinMs,
    options.windowMaxMs
  );
}
