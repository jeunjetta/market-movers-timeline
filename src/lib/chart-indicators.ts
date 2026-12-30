/**
 * Client-side SMA / EMA from loaded daily closes, plus volume histogram points
 * from bars that carry a real upstream volume.
 */

import type { ChartBar } from './chart-bars';
import { dailyBarsForSma, simpleMovingAverage, type SmaPoint } from './chart-sma';

export const SMA_50_PERIOD = 50;
export const EMA_20_PERIOD = 20;

export type IndicatorPoint = SmaPoint;

export function canComputeEma(bars: readonly ChartBar[], period = EMA_20_PERIOD): boolean {
  return dailyBarsForSma(bars).length >= period;
}

/**
 * EMA seeded with the SMA of the first `period` daily closes, then
 * `EMA = close * k + prior * (1 - k)` with `k = 2 / (period + 1)`.
 */
export function exponentialMovingAverage(
  bars: readonly ChartBar[],
  period = EMA_20_PERIOD
): IndicatorPoint[] {
  const daily = dailyBarsForSma(bars);
  if (daily.length < period || period < 1) return [];
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i += 1) ema += daily[i]!.close;
  ema /= period;
  const out: IndicatorPoint[] = [{ tsMs: daily[period - 1]!.tsMs, value: ema }];
  for (let i = period; i < daily.length; i += 1) {
    ema = daily[i]!.close * k + ema * (1 - k);
    out.push({ tsMs: daily[i]!.tsMs, value: ema });
  }
  return out;
}

export function sma50(bars: readonly ChartBar[]): IndicatorPoint[] {
  return simpleMovingAverage(bars, SMA_50_PERIOD);
}

export interface VolumePoint {
  tsMs: number;
  value: number;
}

/** Histogram points for bars that have a finite non-negative volume. */
export function volumeHistogram(bars: readonly ChartBar[]): VolumePoint[] {
  const out: VolumePoint[] = [];
  for (const bar of bars) {
    if (!Number.isFinite(bar.tsMs) || !Number.isFinite(bar.volume) || (bar.volume ?? 0) < 0) continue;
    out.push({ tsMs: bar.tsMs, value: bar.volume as number });
  }
  return out;
}

/** True when at least one loaded bar has a usable non-zero volume. */
export function hasVolumeBars(bars: readonly ChartBar[]): boolean {
  for (const bar of bars) {
    if (Number.isFinite(bar.volume) && (bar.volume as number) > 0) return true;
  }
  return false;
}

/**
 * Volume toggle stays hidden until both hourly and daily fetches for the
 * current ticker have finished and the plotted series has non-zero volume.
 * Daily bars can arrive first with volume while hourly MU-style prints are
 * still pending and later replace the series with zeros.
 */
export function volumeToggleAvailable(
  hourly: readonly ChartBar[] | null,
  daily: readonly ChartBar[] | null,
  bars: readonly ChartBar[]
): boolean {
  if (hourly === null || daily === null) return false;
  return hasVolumeBars(bars);
}
