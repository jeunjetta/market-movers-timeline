/**
 * Chart ticker for a selected event. A linked price_move names the asset.
 * Events with no ticker leave the current chart alone.
 */

import { DEFAULT_CHART_TICKER } from './chart-ticker';
import { normalizeChartTicker } from './chart-catalyst';

export interface ChartEventTickerSource {
  priceMoves?: readonly { ticker?: string | null }[];
}

/** Prefer a non-BTC move so a stock event charts that stock, not Bitcoin. */
export function tickerFromEvent(event: ChartEventTickerSource | null | undefined): string | null {
  const tickers: string[] = [];
  for (const move of event?.priceMoves ?? []) {
    const raw = move.ticker?.trim();
    if (!raw) continue;
    const ticker = normalizeChartTicker(raw);
    if (!tickers.includes(ticker)) tickers.push(ticker);
  }
  if (tickers.length === 0) return null;
  return tickers.find((ticker) => ticker !== DEFAULT_CHART_TICKER) ?? tickers[0] ?? null;
}

/** Overlay BTC when the followed event is priced in another asset. */
export function shouldOverlayBtc(eventTicker: string | null): boolean {
  return eventTicker !== null && eventTicker !== DEFAULT_CHART_TICKER;
}

/**
 * Ticker the chart should keep while a selection is followed.
 * An event with its own ticker replaces the series. An event with no ticker
 * leaves the series already on the chart.
 */
export function heldChartTicker(
  followsSelection: boolean,
  eventTicker: string | null,
  previousTicker: string | null
): string | null {
  if (!followsSelection) return null;
  return eventTicker ?? previousTicker;
}
