/**
 * Query path for `GET /api/market/prices`.
 * Several tickers share one request so a group chart does not open a call per series.
 */

import { integerPriceQueryMs } from './chart-ticker.js';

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
