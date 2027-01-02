/**
 * Shared types for the multi-ticker price feed (`GET /api/market/tickers`, `GET /api/market/prices`)
 * and the client-side normalization helpers in `src/lib/price-normalization.ts`.
 */

/** How a series is shown on a shared chart: `percent` = % change from the window start; `delta` = point change (yields/indices). */
export type NormalizeMode = 'percent' | 'delta';

/**
 * Trading session a ticker's candles follow. Crypto trades 24/7; equities only in US market hours;
 * FX 24/5; CME Globex / ICE futures nearly 24h Sunday–Friday with a daily break.
 */
export type TickerSession = '24x7' | 'us-equity' | 'fx-24x5' | 'futures-24x5';

/** Unit of a ticker's raw close values. */
export type TickerUnit = 'usd' | 'pct_yield' | 'index';

/** Upstream candle sources. */
export type PriceProviderId = 'coinbase' | 'yahoo' | 'fred' | 'hyperliquid';

export type AssetClass = 'crypto' | 'equity' | 'etf' | 'macro';

/** Concrete candle intervals the price feed serves. */
export type PriceInterval = '1h' | '6h' | '1d';

/** Interval accepted by `GET /api/market/prices` (`auto` resolves per ticker). */
export type RequestedPriceInterval = PriceInterval | 'auto';

/** Chart axis a ticker belongs on: point-delta series (`^TNX`, `^VIX`) go on a secondary axis. */
export type ChartAxis = 'primary' | 'secondary';

/** Public view of one curated ticker (as returned by `GET /api/market/tickers`). */
export interface TickerInfo {
  ticker: string;
  label: string;
  assetClass: AssetClass;
  provider: PriceProviderId;
  fallbackProvider?: PriceProviderId;
  session: TickerSession;
  unit: TickerUnit;
  normalize: NormalizeMode;
  axis: ChartAxis;
}

/** One columnar price series: parallel arrays of epoch-ms timestamps (`t`) and closes (`c`). */
export interface PriceSeries {
  ticker: string;
  label: string;
  unit: TickerUnit;
  session: TickerSession;
  normalize: NormalizeMode;
  axis: ChartAxis;
  interval: PriceInterval;
  source: string;
  fetchedAt: string;
  stale: boolean;
  t: number[];
  c: number[];
  /** Parallel volumes when the upstream candles included them. */
  v?: number[];
}

export interface PriceSeriesError {
  ticker: string;
  code: string;
  message: string;
}

/** Body of `GET /api/market/prices`. */
export interface MarketPricesResponse {
  generatedAt: string;
  interval: RequestedPriceInterval;
  from: string;
  to: string;
  series: PriceSeries[];
  errors: PriceSeriesError[];
  /** Requested tickers with no price source. The rest of the batch still returns. */
  skipped?: string[];
}
