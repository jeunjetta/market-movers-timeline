/**
 * Query path for `GET /api/market/prices`.
 * Several tickers share one request so a group chart does not open a call per series.
 */

import { canonicalTickerSymbol, integerPriceQueryMs } from './chart-ticker.js';

export function marketPricesPath(
  tickers: readonly string[],
  interval: '1h' | '1d',
  fromMs: number,
  toMs: number
): string {
  const params = new URLSearchParams({
    tickers: tickers.join(','),
    from: integerPriceQueryMs(fromMs),
    to: integerPriceQueryMs(toMs),
    interval,
  });
  return `/api/market/prices?${params.toString()}`;
}

/** Drop tickers the prices response skipped. Matching ignores case. */
export function tickersAfterPriceSkip(
  tickers: readonly string[],
  skipped: readonly string[] | undefined
): string[] {
  if (!skipped || skipped.length === 0) return [...tickers];
  const drop = new Set(skipped.map((ticker) => canonicalTickerSymbol(ticker)).filter(Boolean));
  return tickers.filter((ticker) => !drop.has(canonicalTickerSymbol(ticker)));
}
