/**
 * Landing-chart price load state.
 * A slow ticker fetch stays in `loading` until both hourly and daily responses
 * arrive. The empty plot is only for a completed fetch with zero bars.
 */

export type ChartPriceLoadState = 'loading' | 'empty' | 'ready';

export function chartPriceLoadState(
  hourly: readonly unknown[] | null,
  daily: readonly unknown[] | null,
  barCount: number
): ChartPriceLoadState {
  const barsReady = hourly !== null && daily !== null;
  if (!barsReady) return barCount > 0 ? 'ready' : 'loading';
  return barCount === 0 ? 'empty' : 'ready';
}
