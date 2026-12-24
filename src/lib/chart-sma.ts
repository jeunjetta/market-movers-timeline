/**
 * Client-side simple moving average from loaded daily closes.
 * A 200-day SMA needs 200 finite daily bars; otherwise the overlay stays off.
 */

import type { ChartBar } from './chart-bars';

export const SMA_200_PERIOD = 200;
export const SMA_50_PERIOD = 50;

export interface SmaPoint {
  tsMs: number;
  value: number;
}

export function dailyBarsForSma(bars: readonly ChartBar[]): ChartBar[] {
  const byDay = new Map<number, ChartBar>();
  for (const bar of bars) {
    if (!Number.isFinite(bar.tsMs) || !Number.isFinite(bar.close) || bar.close <= 0) continue;
    const day = Math.floor(bar.tsMs / 86_400_000);
    const previous = byDay.get(day);
    if (!previous || bar.tsMs >= previous.tsMs) byDay.set(day, bar);
  }
  return [...byDay.values()].sort((a, b) => a.tsMs - b.tsMs);
}

export function canComputeSma(bars: readonly ChartBar[], period = SMA_200_PERIOD): boolean {
  return dailyBarsForSma(bars).length >= period;
}

/** SMA at each daily close once `period` prior closes exist, inclusive of that day. */
export function simpleMovingAverage(
  bars: readonly ChartBar[],
  period = SMA_200_PERIOD
): SmaPoint[] {
  const daily = dailyBarsForSma(bars);
  if (daily.length < period || period < 1) return [];
  const out: SmaPoint[] = [];
  let sum = 0;
  for (let i = 0; i < daily.length; i += 1) {
    sum += daily[i]!.close;
    if (i >= period) sum -= daily[i - period]!.close;
    if (i >= period - 1) {
      out.push({ tsMs: daily[i]!.tsMs, value: sum / period });
    }
  }
  return out;
}
