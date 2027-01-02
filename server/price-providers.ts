/**
 * Swappable upstream candle providers for the multi-ticker price feed.
 *
 * - Coinbase Exchange public candles (crypto `*-USD` pairs), 300-candle chunks.
 * - Yahoo Finance chart API (US equities, ETFs, macro indices).
 * - FRED CSV (daily 10-year yield, `DGS10`) as the `^TNX` fallback.
 * - Hyperliquid public info API (HIP-3 perps such as `xyz:CL`).
 *
 * Every provider returns clean, time-sorted bars: null / NaN / non-finite closes are dropped.
 * Failures surface as `PriceProviderError` with a typed `code`.
 */
import type { PriceInterval, PriceProviderId } from '../src/types/price-series.js';
import { canonicalTickerSymbol } from '../src/lib/chart-ticker.js';

export interface PriceBars {
  t: number[];
  c: number[];
  /** Parallel volumes when the upstream candles included them. */
  v?: number[];
}

export interface PriceFetchRequest {
  symbol: string;
  fromMs: number;
  toMs: number;
  interval: PriceInterval;
}

export interface PriceProvider {
  readonly id: PriceProviderId;
  /** Human-readable source label for a fetch (e.g. "Coinbase Exchange BTC-USD 1h candles"). */
  describe(req: PriceFetchRequest): string;
  fetchBars(req: PriceFetchRequest): Promise<PriceBars>;
}

export type PriceProviderErrorCode =
  | 'rate_limited'
  | 'upstream_error'
  | 'html_challenge'
  | 'invalid_response'
  | 'network_error'
  | 'no_data';

export class PriceProviderError extends Error {
  readonly code: PriceProviderErrorCode;
  readonly provider: PriceProviderId;
  readonly status?: number;

  constructor(
    provider: PriceProviderId,
    code: PriceProviderErrorCode,
    message: string,
    status?: number
  ) {
    super(message);
    this.name = 'PriceProviderError';
    this.provider = provider;
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProviderOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export const INTERVAL_MS: Record<PriceInterval, number> = {
  '1h': 3_600_000,
  '6h': 21_600_000,
  '1d': 86_400_000,
};

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (compatible; MarketMoversTimeline/1.0; +https://marketmoverstimeline.com)';

function finiteVolume(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const volume = Number(raw);
  if (!Number.isFinite(volume) || volume < 0) return undefined;
  return volume;
}

function barsFromMaps(
  byTs: Map<number, number>,
  volumeByTs: Map<number, number> | null
): PriceBars {
  const sorted = Array.from(byTs.entries()).sort((a, b) => a[0] - b[0]);
  const t = sorted.map((e) => e[0]);
  const c = sorted.map((e) => e[1]);
  if (!volumeByTs) return { t, c };
  const v = t.map((ts) => volumeByTs.get(ts) ?? Number.NaN);
  if (v.every((value) => !Number.isFinite(value))) return { t, c };
  return { t, c, v: v.map((value) => (Number.isFinite(value) ? value : 0)) };
}

/** Drop non-finite bars, sort by time and keep the last close per timestamp. */
export function cleanBars(
  t: readonly unknown[],
  c: readonly unknown[],
  v?: readonly unknown[]
): PriceBars {
  const byTs = new Map<number, number>();
  const volumeByTs = v ? new Map<number, number>() : null;
  const n = Math.min(t.length, c.length);
  for (let i = 0; i < n; i++) {
    const rawTs = t[i];
    const rawClose = c[i];
    if (rawTs === null || rawTs === undefined || rawClose === null || rawClose === undefined)
      continue;
    const ts = Number(rawTs);
    const close = Number(rawClose);
    if (!Number.isFinite(ts) || !Number.isFinite(close)) continue;
    byTs.set(ts, close);
    if (volumeByTs && v) {
      const volume = finiteVolume(v[i]);
      if (volume !== undefined) volumeByTs.set(ts, volume);
    }
  }
  return barsFromMaps(byTs, volumeByTs);
}

/** Keep only the last bar in each UTC bucket of `bucketMs` (no bars are invented for empty buckets). */
export function downsampleToBuckets(bars: PriceBars, bucketMs: number): PriceBars {
  const t: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  const hasVolume = Array.isArray(bars.v) && bars.v.length === bars.t.length;
  let lastBucket = Number.NaN;
  for (let i = 0; i < bars.t.length; i++) {
    const bucket = Math.floor(bars.t[i]! / bucketMs);
    const volume = hasVolume ? (bars.v![i] ?? 0) : 0;
    if (bucket === lastBucket) {
      t[t.length - 1] = bars.t[i]!;
      c[c.length - 1] = bars.c[i]!;
      if (hasVolume) v[v.length - 1] = (v[v.length - 1] ?? 0) + volume;
    } else {
      t.push(bars.t[i]!);
      c.push(bars.c[i]!);
      if (hasVolume) v.push(volume);
      lastBucket = bucket;
    }
  }
  return hasVolume ? { t, c, v } : { t, c };
}

async function guardedFetch(
  provider: PriceProviderId,
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit
): Promise<{ res: Response; text: string }> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PriceProviderError(provider, 'network_error', provider + ' request failed: ' + msg);
  }
  if (res.status === 429) {
    throw new PriceProviderError(
      provider,
      'rate_limited',
      provider + ' rate limited (HTTP 429)',
      429
    );
  }
  if (!res.ok) {
    throw new PriceProviderError(
      provider,
      'upstream_error',
      provider + ' HTTP ' + res.status,
      res.status
    );
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PriceProviderError(provider, 'network_error', provider + ' body read failed: ' + msg);
  }
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const head = text.trimStart().slice(0, 64).toLowerCase();
  if (
    contentType.includes('text/html') ||
    head.startsWith('<!doctype html') ||
    head.startsWith('<html')
  ) {
    throw new PriceProviderError(
      provider,
      'html_challenge',
      provider + ' returned an HTML page instead of data'
    );
  }
  return { res, text };
}

function parseJson(provider: PriceProviderId, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PriceProviderError(
      provider,
      'invalid_response',
      provider + ' returned non-JSON data'
    );
  }
}

const COINBASE_GRANULARITY: Record<PriceInterval, number> = {
  '1h': 3600,
  '6h': 21600,
  '1d': 86400,
};

/** Coinbase Exchange public candles for any `*-USD` product, fetched in 300-candle chunks. */
export function createCoinbaseProvider(
  options: ProviderOptions & { maxCandlesPerCall?: number } = {}
): PriceProvider {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxCandles = options.maxCandlesPerCall ?? 300;
  return {
    id: 'coinbase',
    describe: (req) => 'Coinbase Exchange ' + req.symbol + ' ' + req.interval + ' candles',
    async fetchBars(req) {
      const granularitySec = COINBASE_GRANULARITY[req.interval];
      const stepMs = granularitySec * 1000;
      const t: number[] = [];
      const c: number[] = [];
      const v: number[] = [];
      for (let cursor = req.fromMs; cursor < req.toMs; ) {
        const chunkEnd = Math.min(req.toMs, cursor + (maxCandles - 1) * stepMs);
        const url = new URL(
          'https://api.exchange.coinbase.com/products/' +
            encodeURIComponent(req.symbol) +
            '/candles'
        );
        url.searchParams.set('granularity', String(granularitySec));
        url.searchParams.set('start', new Date(cursor).toISOString());
        url.searchParams.set('end', new Date(chunkEnd).toISOString());
        const { text } = await guardedFetch('coinbase', fetchImpl, url.toString(), {
          headers: { Accept: 'application/json', 'User-Agent': 'MarketMoversTimeline/1.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const raw = parseJson('coinbase', text);
        if (!Array.isArray(raw)) {
          throw new PriceProviderError(
            'coinbase',
            'invalid_response',
            'Coinbase candles payload is not an array'
          );
        }
        for (const entry of raw as unknown[]) {
          if (!Array.isArray(entry) || entry.length < 5) continue;
          const timeSec = Number(entry[0]);
          t.push(timeSec * 1000);
          c.push(entry[4] === null ? Number.NaN : Number(entry[4]));
          v.push(entry.length > 5 && entry[5] !== null ? Number(entry[5]) : Number.NaN);
        }
        cursor = chunkEnd + stepMs;
      }
      const bars = cleanBars(t, c, v);
      const kept = bars.t.map((_, i) => i).filter((i) => bars.c[i]! > 0);
      const next: PriceBars = { t: kept.map((i) => bars.t[i]!), c: kept.map((i) => bars.c[i]!) };
      if (bars.v) next.v = kept.map((i) => bars.v![i]!);
      return next;
    },
  };
}

interface YahooChartPayload {
  chart?: {
    result?:
      | {
          timestamp?: unknown[];
          indicators?: { quote?: { close?: unknown[]; volume?: unknown[] }[] };
        }[]
      | null;
    error?: { code?: string; description?: string } | null;
  };
}

/** Yahoo Finance v8 chart API. `6h` is served by bucketing hourly bars (last close per 6h UTC bucket). */
export function createYahooProvider(options: ProviderOptions = {}): PriceProvider {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8000;
  return {
    id: 'yahoo',
    describe: (req) => 'Yahoo Finance ' + req.symbol + ' ' + req.interval + ' chart',
    async fetchBars(req) {
      const url = new URL(
        'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(req.symbol)
      );
      url.searchParams.set('period1', String(Math.floor(req.fromMs / 1000)));
      url.searchParams.set('period2', String(Math.ceil(req.toMs / 1000)));
      url.searchParams.set('interval', req.interval === '1d' ? '1d' : '60m');
      url.searchParams.set('includePrePost', 'false');
      url.searchParams.set('events', '');
      const { text } = await guardedFetch('yahoo', fetchImpl, url.toString(), {
        headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const payload = parseJson('yahoo', text) as YahooChartPayload;
      const chartError = payload?.chart?.error;
      if (chartError) {
        throw new PriceProviderError(
          'yahoo',
          'no_data',
          'Yahoo chart error: ' + (chartError.description ?? chartError.code ?? 'unknown')
        );
      }
      const result = payload?.chart?.result?.[0];
      if (!result) {
        throw new PriceProviderError(
          'yahoo',
          'invalid_response',
          'Yahoo chart payload has no result'
        );
      }
      const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
      const closes = result.indicators?.quote?.[0]?.close ?? [];
      const volumes = result.indicators?.quote?.[0]?.volume;
      const bars = cleanBars(
        timestamps.map((s) => (s === null || s === undefined ? s : Number(s) * 1000)),
        closes,
        Array.isArray(volumes) ? volumes : undefined
      );
      return req.interval === '6h' ? downsampleToBuckets(bars, INTERVAL_MS['6h']) : bars;
    },
  };
}

/** Hour (UTC) used to stamp a FRED daily observation: 21:00 UTC, after the US cash close. */
const FRED_CLOSE_HOUR_UTC = 21;

/** Parse a FRED `fredgraph.csv` body, skipping `.` / blank (missing) observations. */
export function parseFredCsv(text: string): PriceBars {
  const t: number[] = [];
  const c: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const [date, value] = line.split(',');
    if (!date || value === undefined) continue;
    const v = value.trim();
    if (v === '' || v === '.') continue;
    const ts = Date.parse(
      date.trim() + 'T' + String(FRED_CLOSE_HOUR_UTC).padStart(2, '0') + ':00:00Z'
    );
    t.push(ts);
    c.push(Number(v));
  }
  return cleanBars(t, c);
}

/** FRED daily series CSV (e.g. `DGS10`). Always daily, whatever interval is requested. */
export function createFredProvider(options: ProviderOptions = {}): PriceProvider {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8000;
  return {
    id: 'fred',
    describe: (req) => 'FRED ' + req.symbol + ' (daily)',
    async fetchBars(req) {
      const url = new URL('https://fred.stlouisfed.org/graph/fredgraph.csv');
      url.searchParams.set('id', req.symbol);
      url.searchParams.set('cosd', new Date(req.fromMs - 86_400_000).toISOString().slice(0, 10));
      url.searchParams.set('coed', new Date(req.toMs).toISOString().slice(0, 10));
      const { text } = await guardedFetch('fred', fetchImpl, url.toString(), {
        headers: { Accept: 'text/csv', 'User-Agent': BROWSER_USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!/^\s*[A-Za-z_]+\s*,/.test(text)) {
        throw new PriceProviderError(
          'fred',
          'invalid_response',
          'FRED returned an unexpected CSV body'
        );
      }
      const bars = parseFredCsv(text);
      const keep = bars.t
        .map((_, i) => i)
        .filter((i) => bars.t[i]! >= req.fromMs && bars.t[i]! <= req.toMs);
      return { t: keep.map((i) => bars.t[i]!), c: keep.map((i) => bars.c[i]!) };
    },
  };
}

interface HyperliquidCandle {
  t?: unknown;
  c?: unknown;
  v?: unknown;
}

const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

/**
 * Hyperliquid public `candleSnapshot` for HIP-3 coins (`xyz:CL`).
 * `6h` is served by bucketing hourly bars (last close per 6h UTC bucket).
 */
export function createHyperliquidProvider(options: ProviderOptions = {}): PriceProvider {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8000;
  return {
    id: 'hyperliquid',
    describe: (req) => 'Hyperliquid ' + req.symbol + ' ' + req.interval + ' candles',
    async fetchBars(req) {
      const interval = req.interval === '1d' ? '1d' : '1h';
      const coin = canonicalTickerSymbol(req.symbol);
      const { text } = await guardedFetch('hyperliquid', fetchImpl, HYPERLIQUID_INFO_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'MarketMoversTimeline/1.0',
        },
        body: JSON.stringify({
          type: 'candleSnapshot',
          req: {
            coin,
            interval,
            startTime: req.fromMs,
            endTime: req.toMs,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const payload = parseJson('hyperliquid', text);
      if (!Array.isArray(payload)) {
        throw new PriceProviderError(
          'hyperliquid',
          'invalid_response',
          'Hyperliquid candles payload is not an array'
        );
      }
      const t: unknown[] = [];
      const c: unknown[] = [];
      const v: unknown[] = [];
      let sawVolume = false;
      for (const entry of payload as unknown[]) {
        if (!entry || typeof entry !== 'object') continue;
        const candle = entry as HyperliquidCandle;
        t.push(candle.t);
        c.push(candle.c);
        if (candle.v !== undefined && candle.v !== null) {
          sawVolume = true;
          v.push(candle.v);
        } else {
          v.push(undefined);
        }
      }
      const bars = cleanBars(t, c, sawVolume ? v : undefined);
      return req.interval === '6h' ? downsampleToBuckets(bars, INTERVAL_MS['6h']) : bars;
    },
  };
}

export function createDefaultProviders(
  options: ProviderOptions = {}
): Record<PriceProviderId, PriceProvider> {
  return {
    coinbase: createCoinbaseProvider(options),
    yahoo: createYahooProvider(options),
    fred: createFredProvider(options),
    hyperliquid: createHyperliquidProvider(options),
  };
}
