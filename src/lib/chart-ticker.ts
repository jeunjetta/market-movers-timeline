/**
 * Resolve the landing chart ticker from the search box and the Asset filter.
 * On the default BTC Asset, a whole-query ticker or short crypto alias switches the series.
 * A non-default Asset locks the series. Company names stay event searches so "Cloudflare"
 * does not switch the series.
 */

export const DEFAULT_CHART_TICKER = 'BTC-USD';
export const DEFAULT_ASSET_FILTER = 'BTC/USD';

/** HIP-3 coins are `dex:COIN` with a lowercase dex prefix (`xyz:CL`). */
const HIP3_TICKER_RE = /^([A-Za-z0-9]{1,16}):([A-Za-z0-9]{1,16})$/;

/**
 * Canonical price-feed ticker. HIP-3 names keep a lowercase dex prefix and an
 * uppercase coin (`XYZ:CL` → `xyz:CL`); every other symbol is uppercased.
 */
export function canonicalTickerSymbol(ticker: string): string {
  const trimmed = ticker.trim();
  const hip3 = HIP3_TICKER_RE.exec(trimmed);
  if (hip3) return hip3[1]!.toLowerCase() + ':' + hip3[2]!.toUpperCase();
  return trimmed.toUpperCase();
}

export function isHip3Ticker(ticker: string): boolean {
  return HIP3_TICKER_RE.test(ticker.trim());
}

export interface ChartTickerInfo {
  ticker: string;
  label: string;
}

/** Curated allowlist mirrored from `GET /api/market/tickers`. */
export const CHART_TICKERS: readonly ChartTickerInfo[] = Object.freeze([
  { ticker: 'BTC-USD', label: 'Bitcoin' },
  { ticker: 'ETH-USD', label: 'Ethereum' },
  { ticker: 'SOL-USD', label: 'Solana' },
  { ticker: 'SPY', label: 'S&P 500 (SPY)' },
  { ticker: 'QQQ', label: 'Nasdaq-100 (QQQ)' },
  { ticker: 'SOXX', label: 'Semiconductors (SOXX)' },
  { ticker: 'NVDA', label: 'NVIDIA' },
  { ticker: 'GOOGL', label: 'Alphabet' },
  { ticker: 'MSFT', label: 'Microsoft' },
  { ticker: 'TSLA', label: 'Tesla' },
  { ticker: 'NET', label: 'Cloudflare' },
  { ticker: 'GLD', label: 'Gold (GLD)' },
  { ticker: '^TNX', label: 'US 10-year Treasury yield' },
  { ticker: 'DXY', label: 'US Dollar Index' },
  { ticker: '^VIX', label: 'CBOE Volatility Index' },
  { ticker: 'BZ=F', label: 'Brent crude futures' },
  { ticker: 'CL=F', label: 'WTI crude futures' },
  { ticker: 'xyz:CL', label: 'WTI perpetual (xyz:CL)' },
]);

const BY_TICKER = new Map(CHART_TICKERS.map((item) => [canonicalTickerSymbol(item.ticker), item]));

/**
 * Public-event symbols the current price feed can serve. Same charset as the
 * server allowlist. A later registry row can add a symbol this pattern misses.
 */
const PUBLIC_EVENT_TICKER_RE = /^(?:\^[A-Z0-9]{1,10}|[A-Z0-9]{1,10}=F|[A-Z0-9][A-Z0-9.-]{0,14})$/;
/** HIP-3 builder-deployed perps (`xyz:CL`) after canonicalisation. */
const HIP3_EVENT_TICKER_RE = /^[a-z0-9]{1,16}:[A-Z0-9]{1,16}$/;

/** True when the current price feed can serve this symbol. */
export function tickerHasPriceSource(ticker: string): boolean {
  const symbol = canonicalTickerSymbol(ticker);
  if (!symbol) return false;
  if (BY_TICKER.has(symbol)) return true;
  if (isHip3Ticker(symbol) && HIP3_EVENT_TICKER_RE.test(symbol)) return true;
  return PUBLIC_EVENT_TICKER_RE.test(symbol);
}

/** Keep tickers the current price feed can serve, in request order. */
export function tickersWithPriceSource(tickers: readonly string[]): string[] {
  return tickers.filter((ticker) => tickerHasPriceSource(ticker));
}

const SEARCH_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  BTC: 'BTC-USD',
  'BTC/USD': 'BTC-USD',
  BITCOIN: 'BTC-USD',
  ETH: 'ETH-USD',
  'ETH/USD': 'ETH-USD',
  SOL: 'SOL-USD',
  'SOL/USD': 'SOL-USD',
});

export function chartTickerInfo(ticker: string): ChartTickerInfo {
  return BY_TICKER.get(ticker) ?? { ticker, label: ticker };
}

/** Map the Filters Asset value (`BTC/USD`, `ETH-USD`, `NVDA`) onto a price-feed ticker. */
export function chartTickerFromAssetFilter(asset: string): string {
  const raw = asset.trim();
  if (!raw) return DEFAULT_CHART_TICKER;
  const canonical = canonicalTickerSymbol(raw);
  if (canonical === 'BTC/USD' || canonical === 'BTC-USD' || canonical === 'BTC') {
    return DEFAULT_CHART_TICKER;
  }
  const alias = SEARCH_ALIASES[canonical];
  if (alias) return alias;
  if (BY_TICKER.has(canonical) || isHip3Ticker(canonical)) return canonical;
  return raw;
}

function allowedSearchTickers(assetTickers: readonly string[] = []): Set<string> {
  const allowed = new Set<string>(BY_TICKER.keys());
  for (const ticker of assetTickers) {
    const canonical = canonicalTickerSymbol(ticker);
    if (!canonical) continue;
    allowed.add(canonical === 'BTC/USD' ? DEFAULT_CHART_TICKER : canonical);
  }
  return allowed;
}

/**
 * When the whole search query is a ticker or short alias, return that ticker.
 * Accepts the curated registry and any ticker already on the Filters Asset list
 * (for example COIN from a public event price_move). Other queries return null
 * so the Asset filter (or BTC default) stays in charge.
 */
export function tickerFromSearchQuery(
  query: string,
  assetTickers: readonly string[] = []
): string | null {
  const raw = query.trim();
  if (!raw) return null;
  const canonical = canonicalTickerSymbol(raw);
  const alias = SEARCH_ALIASES[canonical];
  if (alias) return alias;
  if (canonical === 'BTC/USD') return DEFAULT_CHART_TICKER;
  return allowedSearchTickers(assetTickers).has(canonical) ? canonical : null;
}

/** True while the reader is typing a query that is not yet a chart ticker. */
export function isUnresolvedChartSearch(
  query: string,
  assetTickers: readonly string[] = []
): boolean {
  return query.trim().length > 0 && tickerFromSearchQuery(query, assetTickers) === null;
}

/** Keep a URL ticker only when it is a registry, alias, or Asset-list ticker. */
export function knownChartTicker(
  raw: string | null | undefined,
  assetTickers: readonly string[] = []
): string | null {
  if (!raw?.trim()) return null;
  return tickerFromSearchQuery(raw, assetTickers);
}

/**
 * Chart series for the current search, Asset filter, and followed event.
 * A followed event ticker wins while the reader is following that selection.
 * Search auto-select does not start following, so a whole-query ticker such as
 * "NET" or "SOL" still charts that ticker when the query also matches a BTC row.
 * A non-default Asset locks the series (Metsuke #171: search after Asset NVDA
 * stays on NVDA). On the default BTC Asset, a whole-query ticker search wins.
 */
export function resolveChartTicker(
  searchQuery: string,
  assetFilter: string,
  eventTicker?: string | null,
  assetTickers: readonly string[] = [],
  urlTicker?: string | null
): string {
  const followed = eventTicker?.trim();
  if (followed) return chartTickerFromAssetFilter(followed);
  const fromAsset = chartTickerFromAssetFilter(assetFilter);
  if (fromAsset !== DEFAULT_CHART_TICKER) return fromAsset;
  const fromSearch = tickerFromSearchQuery(searchQuery, assetTickers);
  if (fromSearch) return fromSearch;
  const restored = urlTicker?.trim();
  if (restored) return chartTickerFromAssetFilter(restored);
  return DEFAULT_CHART_TICKER;
}

/** Epoch milliseconds as an integer query value. Fractional zooms must not 400 the prices API. */
export function integerPriceQueryMs(ms: number): string {
  return String(Math.round(ms));
}

function chartTickerCaption(ticker: string): string {
  const info = chartTickerInfo(ticker);
  if (info.label === info.ticker) return info.ticker;
  return info.label.includes(`(${info.ticker})`) ? info.label : `${info.label} (${info.ticker})`;
}

export function chartHeading(ticker: string): string {
  if (ticker === DEFAULT_CHART_TICKER) return 'Coinbase BTC/USD Trend & Market Movers';
  return `${chartTickerCaption(ticker)} Trend & Market Movers`;
}

export function chartAriaLabel(ticker: string, rangeLabel: string, indexed: boolean): string {
  if (indexed) {
    return `Price chart, series as percent change from the window start. ${rangeLabel}. Drag to pan, scroll or pinch to zoom.`;
  }
  if (ticker === DEFAULT_CHART_TICKER) {
    return `Coinbase BTC/USD price chart. ${rangeLabel}. Drag to pan, scroll or pinch to zoom.`;
  }
  return `${chartTickerCaption(ticker)} price chart. ${rangeLabel}. Drag to pan, scroll or pinch to zoom.`;
}

export function chartSeriesTitle(ticker: string, indexed: boolean): string {
  if (indexed) return ticker === DEFAULT_CHART_TICKER ? 'BTC' : ticker;
  return ticker === DEFAULT_CHART_TICKER ? 'BTC-USD' : ticker;
}

export function chartFeedCaption(ticker: string, pointCount: number): string {
  if (ticker === DEFAULT_CHART_TICKER) return `Real Coinbase candles (${pointCount} pts)`;
  return `Real ${ticker} prices`;
}

export function chartHoverHint(ticker: string): string {
  if (ticker === DEFAULT_CHART_TICKER) {
    return 'Hover or tap along the Coinbase BTC curve or any numbered pin below to read the full event details.';
  }
  return `Hover or tap along the ${ticker} series or any numbered pin below to read the full event details.`;
}
