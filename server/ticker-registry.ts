/**
 * Curated ticker registry (`GET /api/market/tickers`).
 *
 * This is a strict allowlist: `GET /api/market/prices` rejects any ticker not listed here,
 * so the server never proxies arbitrary symbols to upstream data providers.
 */
import type {
  AssetClass,
  ChartAxis,
  NormalizeMode,
  PriceProviderId,
  TickerInfo,
  TickerSession,
  TickerUnit,
} from '../src/types/price-series.js';
import { canonicalTickerSymbol, isHip3Ticker } from '../src/lib/chart-ticker.js';

export interface TickerDefinition {
  ticker: string;
  label: string;
  assetClass: AssetClass;
  provider: PriceProviderId;
  /** Symbol sent to the provider (e.g. `DX-Y.NYB` for `DXY` on Yahoo). */
  providerSymbol: string;
  fallbackProvider?: PriceProviderId;
  fallbackSymbol?: string;
  session: TickerSession;
  unit: TickerUnit;
  normalize: NormalizeMode;
  axis: ChartAxis;
}

function crypto(ticker: string, label: string): TickerDefinition {
  return {
    ticker,
    label,
    assetClass: 'crypto',
    provider: 'coinbase',
    providerSymbol: ticker,
    session: '24x7',
    unit: 'usd',
    normalize: 'percent',
    axis: 'primary',
  };
}

function usListed(ticker: string, label: string, assetClass: AssetClass): TickerDefinition {
  return {
    ticker,
    label,
    assetClass,
    provider: 'yahoo',
    providerSymbol: ticker,
    session: 'us-equity',
    unit: 'usd',
    normalize: 'percent',
    axis: 'primary',
  };
}

function yahooFutures(ticker: string, label: string): TickerDefinition {
  return {
    ticker,
    label,
    assetClass: 'macro',
    provider: 'yahoo',
    providerSymbol: ticker,
    session: 'futures-24x5',
    unit: 'usd',
    normalize: 'percent',
    axis: 'primary',
  };
}

function hyperliquidHip3(ticker: string, label: string): TickerDefinition {
  return {
    ticker,
    label,
    assetClass: 'macro',
    provider: 'hyperliquid',
    providerSymbol: ticker,
    session: '24x7',
    unit: 'usd',
    normalize: 'percent',
    axis: 'primary',
  };
}

export const TICKER_REGISTRY: readonly TickerDefinition[] = Object.freeze([
  crypto('BTC-USD', 'Bitcoin'),
  crypto('ETH-USD', 'Ethereum'),
  crypto('SOL-USD', 'Solana'),
  usListed('SPY', 'S&P 500 (SPY)', 'etf'),
  usListed('QQQ', 'Nasdaq-100 (QQQ)', 'etf'),
  usListed('SOXX', 'Semiconductors (SOXX)', 'etf'),
  usListed('NVDA', 'NVIDIA', 'equity'),
  usListed('GOOGL', 'Alphabet', 'equity'),
  usListed('MSFT', 'Microsoft', 'equity'),
  usListed('TSLA', 'Tesla', 'equity'),
  usListed('NET', 'Cloudflare', 'equity'),
  usListed('GLD', 'Gold (GLD)', 'etf'),
  {
    ticker: '^TNX',
    label: 'US 10-year Treasury yield',
    assetClass: 'macro',
    provider: 'yahoo',
    providerSymbol: '^TNX',
    fallbackProvider: 'fred',
    fallbackSymbol: 'DGS10',
    session: 'us-equity',
    unit: 'pct_yield',
    normalize: 'delta',
    axis: 'secondary',
  },
  {
    ticker: 'DXY',
    label: 'US Dollar Index',
    assetClass: 'macro',
    provider: 'yahoo',
    providerSymbol: 'DX-Y.NYB',
    session: 'fx-24x5',
    unit: 'index',
    normalize: 'percent',
    axis: 'primary',
  },
  {
    ticker: '^VIX',
    label: 'CBOE Volatility Index',
    assetClass: 'macro',
    provider: 'yahoo',
    providerSymbol: '^VIX',
    session: 'us-equity',
    unit: 'index',
    normalize: 'delta',
    axis: 'secondary',
  },
  yahooFutures('BZ=F', 'Brent crude futures'),
  yahooFutures('CL=F', 'WTI crude futures'),
  hyperliquidHip3('xyz:CL', 'WTI perpetual (xyz:CL)'),
]);

const BY_TICKER = new Map(TICKER_REGISTRY.map((d) => [canonicalTickerSymbol(d.ticker), d]));

/** Look up a curated ticker (case-insensitive, surrounding whitespace ignored). */
export function getTickerDefinition(ticker: string): TickerDefinition | undefined {
  return BY_TICKER.get(canonicalTickerSymbol(ticker));
}

/** Yahoo continuous futures (`BZ=F`) plus the existing cash / index / pair charset. */
const EVENT_TICKER_RE = /^(?:\^[A-Z0-9]{1,10}|[A-Z0-9]{1,10}=F|[A-Z0-9][A-Z0-9.-]{0,14})$/;
/** HIP-3 builder-deployed perps (`xyz:CL`) after canonicalisation. */
const HIP3_EVENT_TICKER_RE = /^[a-z0-9]{1,16}:[A-Z0-9]{1,16}$/;

/**
 * Price definition for a ticker that already appears on a public event.
 * Curated symbols keep their registry row. Other public event tickers use
 * Yahoo, Coinbase when the symbol is a `-USD` pair, or Hyperliquid for HIP-3
 * `dex:COIN` names.
 */
export function definitionForPublicEventTicker(ticker: string): TickerDefinition | undefined {
  const symbol = canonicalTickerSymbol(ticker);
  const known = BY_TICKER.get(symbol);
  if (known) return known;
  if (isHip3Ticker(symbol) && HIP3_EVENT_TICKER_RE.test(symbol)) {
    return hyperliquidHip3(symbol, symbol);
  }
  if (!EVENT_TICKER_RE.test(symbol)) return undefined;
  if (symbol.endsWith('-USD')) return crypto(symbol, symbol);
  if (symbol.endsWith('=F')) return yahooFutures(symbol, symbol);
  return usListed(symbol, symbol, symbol.startsWith('^') ? 'macro' : 'equity');
}

/** Public, provider-symbol-free view of the registry. */
export function listTickers(): TickerInfo[] {
  return TICKER_REGISTRY.map((d) => {
    const info: TickerInfo = {
      ticker: d.ticker,
      label: d.label,
      assetClass: d.assetClass,
      provider: d.provider,
      session: d.session,
      unit: d.unit,
      normalize: d.normalize,
      axis: d.axis,
    };
    if (d.fallbackProvider) info.fallbackProvider = d.fallbackProvider;
    return info;
  });
}

/**
 * Parse a comma-separated `tickers` query value against the allowlist.
 * Returns the known definitions (deduplicated, request order) and any unknown symbols.
 */
export function parseTickerList(raw: string | null | undefined): {
  tickers: TickerDefinition[];
  unknown: string[];
} {
  const tickers: TickerDefinition[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const part of (raw ?? '').split(',')) {
    const symbol = part.trim();
    if (!symbol) continue;
    const def = getTickerDefinition(symbol);
    if (!def) {
      unknown.push(symbol);
      continue;
    }
    if (seen.has(def.ticker)) continue;
    seen.add(def.ticker);
    tickers.push(def);
  }
  return { tickers, unknown };
}
