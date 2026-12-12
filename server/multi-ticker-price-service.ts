/**
 * Multi-ticker price service behind `GET /api/market/prices`.
 *
 * - Routes each curated ticker to its `PriceProvider` (Coinbase / Yahoo, FRED fallback for `^TNX`).
 * - In-memory cache keyed by `ticker|interval|fromBucket|toBucket` with single-flight de-duplication.
 * - TTL: 5 min crypto; 15 min intraday equities during US market hours; 6 h otherwise and for daily bars.
 * - Stale-on-error: if every upstream fails, a cached copy up to 24 h old is served with `stale: true`.
 */
import type {
  MarketPricesResponse,
  PriceInterval,
  PriceProviderId,
  PriceSeries,
  PriceSeriesError,
  RequestedPriceInterval,
} from '../src/types/price-series.js';
import {
  INTERVAL_MS,
  PriceProviderError,
  createDefaultProviders,
  type PriceBars,
  type PriceProvider,
} from './price-providers.js';
import { parseTickerList, type TickerDefinition } from './ticker-registry.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const STALE_MAX_AGE_MS = 24 * HOUR_MS;
export const CRYPTO_TTL_MS = 5 * MINUTE_MS;
export const EQUITY_MARKET_HOURS_TTL_MS = 15 * MINUTE_MS;
export const OFF_HOURS_TTL_MS = 6 * HOUR_MS;
/** Bars before `from` included so clients can carry forward a base across weekends/holidays. */
export const EQUITY_LOOKBACK_MS = 5 * DAY_MS;
export const MAX_CACHE_ENTRIES = 512;

const NY_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** True during the regular US cash session (Mon–Fri 09:30–16:00 New York time; holidays not modelled). */
export function isUsMarketHours(nowMs: number): boolean {
  const parts = NY_PARTS.formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

/** Cache TTL for a ticker/interval at `nowMs`. Windows that ended in the past are cached for 6 h. */
export function cacheTtlMs(
  def: TickerDefinition,
  interval: PriceInterval,
  nowMs: number,
  toMs = nowMs
): number {
  const historical = toMs < nowMs - INTERVAL_MS[interval];
  if (def.session === '24x7') return historical ? OFF_HOURS_TTL_MS : CRYPTO_TTL_MS;
  if (interval === '1d' || historical) return OFF_HOURS_TTL_MS;
  return isUsMarketHours(nowMs) ? EQUITY_MARKET_HOURS_TTL_MS : OFF_HOURS_TTL_MS;
}

/**
 * Resolve `auto`: windows over 180 days use `6h` for 24/7 crypto and `1d` for everything else;
 * windows over 2 years use `1d` everywhere; shorter windows use `1h`.
 */
export function resolveInterval(
  requested: RequestedPriceInterval,
  def: TickerDefinition,
  spanMs: number
): PriceInterval {
  if (requested !== 'auto') return requested;
  if (spanMs > 730 * DAY_MS) return '1d';
  if (spanMs > 180 * DAY_MS) return def.session === '24x7' ? '6h' : '1d';
  return '1h';
}

export function lookbackMs(def: TickerDefinition, interval: PriceInterval): number {
  return def.session === '24x7'
    ? INTERVAL_MS[interval]
    : Math.max(EQUITY_LOOKBACK_MS, INTERVAL_MS[interval]);
}

export function cacheKey(
  ticker: string,
  interval: PriceInterval,
  fromMs: number,
  toMs: number
): string {
  const size = INTERVAL_MS[interval];
  return [ticker, interval, Math.floor(fromMs / size), Math.ceil(toMs / size)].join('|');
}

interface CacheEntry {
  bars: PriceBars;
  source: string;
  fetchedAtMs: number;
  ttlMs: number;
}

export interface MultiTickerPriceServiceOptions {
  providers?: Partial<Record<PriceProviderId, PriceProvider>>;
  now?: () => number;
  maxEntries?: number;
}

export class PriceSeriesUnavailableError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PriceSeriesUnavailableError';
    this.code = code;
  }
}

function errorCode(err: unknown): string {
  return err instanceof PriceProviderError || err instanceof PriceSeriesUnavailableError
    ? err.code
    : 'upstream_error';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class MultiTickerPriceService {
  private readonly providers: Record<PriceProviderId, PriceProvider>;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<CacheEntry>>();

  constructor(options: MultiTickerPriceServiceOptions = {}) {
    this.providers = { ...createDefaultProviders(), ...options.providers };
    this.now = options.now ?? (() => Date.now());
    this.maxEntries = options.maxEntries ?? MAX_CACHE_ENTRIES;
  }

  /** Number of cached series (for tests and diagnostics). */
  get cacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
  }

  /** Fetch one ticker's series for `[fromMs, toMs]` plus a short carry-forward lookback before `fromMs`. */
  async getSeries(
    def: TickerDefinition,
    fromMs: number,
    toMs: number,
    interval: PriceInterval
  ): Promise<PriceSeries> {
    const key = cacheKey(def.ticker, interval, fromMs, toMs);
    const nowMs = this.now();
    this.evictExpired(nowMs);

    const cached = this.cache.get(key);
    let entry: CacheEntry;
    let stale = false;
    if (cached && nowMs - cached.fetchedAtMs < cached.ttlMs) {
      entry = cached;
    } else {
      try {
        entry = await this.singleFlight(key, () => this.fetchFresh(def, fromMs, toMs, interval));
      } catch (err) {
        const fallback = this.cache.get(key);
        if (fallback && this.now() - fallback.fetchedAtMs <= STALE_MAX_AGE_MS) {
          entry = fallback;
          stale = true;
        } else {
          throw err;
        }
      }
    }

    const minTs = fromMs - lookbackMs(def, interval);
    const t: number[] = [];
    const c: number[] = [];
    for (let i = 0; i < entry.bars.t.length; i++) {
      const ts = entry.bars.t[i]!;
      if (ts < minTs || ts > toMs) continue;
      t.push(ts);
      c.push(entry.bars.c[i]!);
    }
    return {
      ticker: def.ticker,
      label: def.label,
      unit: def.unit,
      session: def.session,
      normalize: def.normalize,
      axis: def.axis,
      interval,
      source: entry.source,
      fetchedAt: new Date(entry.fetchedAtMs).toISOString(),
      stale,
      t,
      c,
    };
  }

  /** Fetch several curated tickers; per-ticker failures are reported in `errors` rather than thrown. */
  async getMany(
    defs: readonly TickerDefinition[],
    fromMs: number,
    toMs: number,
    requested: RequestedPriceInterval
  ): Promise<MarketPricesResponse> {
    const series: PriceSeries[] = [];
    const errors: PriceSeriesError[] = [];
    const results = await Promise.allSettled(
      defs.map((def) =>
        this.getSeries(def, fromMs, toMs, resolveInterval(requested, def, toMs - fromMs))
      )
    );
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        series.push(result.value);
      } else {
        errors.push({
          ticker: defs[i]!.ticker,
          code: errorCode(result.reason),
          message: errorMessage(result.reason),
        });
      }
    });
    return {
      generatedAt: new Date(this.now()).toISOString(),
      interval: requested,
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      series,
      errors,
    };
  }

  private singleFlight(key: string, run: () => Promise<CacheEntry>): Promise<CacheEntry> {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = run()
      .then((entry) => {
        this.cache.delete(key);
        this.cache.set(key, entry);
        while (this.cache.size > this.maxEntries) {
          const oldest = this.cache.keys().next().value as string;
          this.cache.delete(oldest);
        }
        return entry;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  private async fetchFresh(
    def: TickerDefinition,
    fromMs: number,
    toMs: number,
    interval: PriceInterval
  ): Promise<CacheEntry> {
    const size = INTERVAL_MS[interval];
    const nowMs = this.now();
    const fetchFrom = Math.floor(fromMs / size) * size - lookbackMs(def, interval);
    const fetchTo = Math.min(Math.ceil(toMs / size) * size, nowMs);
    const attempts: { provider: PriceProvider; symbol: string }[] = [
      { provider: this.providers[def.provider], symbol: def.providerSymbol },
    ];
    if (def.fallbackProvider) {
      attempts.push({
        provider: this.providers[def.fallbackProvider],
        symbol: def.fallbackSymbol ?? def.providerSymbol,
      });
    }

    let firstError: unknown = null;
    for (const { provider, symbol } of attempts) {
      const req = { symbol, fromMs: fetchFrom, toMs: fetchTo, interval };
      try {
        const bars = fetchFrom < fetchTo ? await provider.fetchBars(req) : { t: [], c: [] };
        return {
          bars,
          source: provider.describe(req),
          fetchedAtMs: this.now(),
          ttlMs: cacheTtlMs(def, interval, nowMs, toMs),
        };
      } catch (err) {
        firstError ??= err;
      }
    }
    throw firstError;
  }

  private evictExpired(nowMs: number): void {
    for (const [key, entry] of this.cache) {
      if (nowMs - entry.fetchedAtMs > STALE_MAX_AGE_MS) this.cache.delete(key);
    }
  }
}

let defaultService: MultiTickerPriceService | null = null;

/** Process-wide service so every request shares one cache. */
export function getDefaultPriceService(): MultiTickerPriceService {
  defaultService ??= new MultiTickerPriceService();
  return defaultService;
}

export const DEFAULT_PRICE_WINDOW_MS = 30 * DAY_MS;
export const MAX_PRICE_WINDOW_MS = 10 * 365 * DAY_MS;
export const MAX_HOURLY_WINDOW_MS = 730 * DAY_MS;
export const MAX_TICKERS_PER_REQUEST = 15;

export interface PricesQuery {
  tickers: TickerDefinition[];
  fromMs: number;
  toMs: number;
  interval: RequestedPriceInterval;
}

export type ParsePricesQueryResult =
  | { ok: true; query: PricesQuery }
  | { ok: false; error: string };

function parseTime(raw: string | null): number | null | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const v = raw.trim();
  const ms = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/** Validate `GET /api/market/prices` query parameters against the allowlist and sane date ranges. */
export function parsePricesQuery(params: URLSearchParams, nowMs: number): ParsePricesQueryResult {
  const { tickers, unknown } = parseTickerList(params.get('tickers'));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: 'Unknown ticker(s): ' + unknown.join(', ') + '. See GET /api/market/tickers.',
    };
  }
  if (tickers.length === 0) {
    return { ok: false, error: 'Provide at least one ticker, e.g. ?tickers=BTC-USD,SPY.' };
  }
  if (tickers.length > MAX_TICKERS_PER_REQUEST) {
    return { ok: false, error: 'Too many tickers (max ' + MAX_TICKERS_PER_REQUEST + ').' };
  }

  const rawInterval = (params.get('interval') ?? 'auto').trim() || 'auto';
  if (!['auto', '1h', '6h', '1d'].includes(rawInterval)) {
    return { ok: false, error: 'interval must be one of auto, 1h, 6h, 1d.' };
  }
  const interval = rawInterval as RequestedPriceInterval;

  const to = parseTime(params.get('to'));
  const from = parseTime(params.get('from'));
  if (to === null || from === null) {
    return { ok: false, error: 'from/to must be ISO-8601 dates or epoch milliseconds.' };
  }
  const toMs = to ?? nowMs;
  const fromMs = from ?? toMs - DEFAULT_PRICE_WINDOW_MS;
  if (fromMs >= toMs) {
    return { ok: false, error: 'from must be earlier than to.' };
  }
  if (toMs - fromMs > MAX_PRICE_WINDOW_MS) {
    return { ok: false, error: 'Date range is too long (max 10 years).' };
  }
  if (interval === '1h' && toMs - fromMs > MAX_HOURLY_WINDOW_MS) {
    return { ok: false, error: 'interval=1h supports ranges up to 730 days; use 6h, 1d or auto.' };
  }
  return { ok: true, query: { tickers, fromMs, toMs, interval } };
}
