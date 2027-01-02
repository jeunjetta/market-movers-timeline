/**
 * Multi-ticker price service behind `GET /api/market/prices`.
 *
 * - Routes each curated ticker to its `PriceProvider` (Coinbase / Yahoo / Hyperliquid, FRED fallback for `^TNX`).
 * - In-memory cache keyed by `ticker|interval|fromBucket|toBucket` with single-flight de-duplication.
 * - TTL: 5 min crypto; 15 min intraday equities during US market hours; 6 h otherwise and for daily bars.
 * - Stale-on-error: if every upstream fails, a cached copy up to 24 h old is served with `stale: true`.
 * - Optional durable `PriceBarStore` (DuckDB / MotherDuck): closed bars are persisted after every upstream
 *   fetch, and windows that ended in the past are served from the store without calling any provider.
 *   Store failures are logged (sanitized) and ignored; the API response never depends on the store.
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
import { canonicalTickerSymbol } from '../src/lib/chart-ticker.js';
import {
  definitionForPublicEventTicker,
  parseTickerList,
  type TickerDefinition,
} from './ticker-registry.js';
import { getDefaultDuckDbStore, withTimeout, type PriceBarStore, type StoredBars } from './duckdb-store.js';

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
/** Upper bound for a durable-store read; on timeout the service falls back to the upstream providers. */
export const STORE_READ_TIMEOUT_MS = 4_000;
/**
 * Yahoo Finance serves 60m bars only for roughly the last 730 days counted back from *now*.
 * Use 729 days so the 5-day equity look-back and interval bucketing stay safely inside that limit.
 */
export const YAHOO_INTRADAY_MAX_AGE_MS = 729 * DAY_MS;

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

/**
 * True while CME Globex / ICE energy futures are open: Sunday 18:00 ET through Friday 17:00 ET,
 * with a daily 17:00–18:00 ET break Monday–Thursday. Holidays are not modelled.
 */
export function isFuturesSessionOpen(nowMs: number): boolean {
  const parts = NY_PARTS.formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = get('weekday');
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  if (weekday === 'Sat') return false;
  if (weekday === 'Sun') return minutes >= 18 * 60;
  if (weekday === 'Fri') return minutes < 17 * 60;
  return minutes < 17 * 60 || minutes >= 18 * 60;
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
  if (def.session === 'futures-24x5') {
    return isFuturesSessionOpen(nowMs) ? EQUITY_MARKET_HOURS_TTL_MS : OFF_HOURS_TTL_MS;
  }
  return isUsMarketHours(nowMs) ? EQUITY_MARKET_HOURS_TTL_MS : OFF_HOURS_TTL_MS;
}

export function lookbackMs(def: TickerDefinition, interval: PriceInterval): number {
  return def.session === '24x7'
    ? INTERVAL_MS[interval]
    : Math.max(EQUITY_LOOKBACK_MS, INTERVAL_MS[interval]);
}

/** Earliest timestamp fetched for a request: `fromMs` floored to the interval bucket, minus the carry-forward look-back. */
export function fetchStartMs(
  def: TickerDefinition,
  fromMs: number,
  interval: PriceInterval
): number {
  const size = INTERVAL_MS[interval];
  return Math.floor(fromMs / size) * size - lookbackMs(def, interval);
}

/**
 * True when `interval` needs Yahoo 60m bars (`1h`, or `6h` which is bucketed from `60m`) for a
 * Yahoo-backed ticker whose fetch start is older than Yahoo's ~730-day intraday lookback from now.
 */
export function exceedsYahooIntradayLookback(
  def: TickerDefinition,
  fromMs: number,
  interval: PriceInterval,
  nowMs: number
): boolean {
  if (def.provider !== 'yahoo' || interval === '1d') return false;
  return fetchStartMs(def, fromMs, interval) < nowMs - YAHOO_INTRADAY_MAX_AGE_MS;
}

/**
 * Resolve `auto`: windows over 180 days use `6h` for 24/7 crypto and `1d` for everything else;
 * windows over 2 years use `1d` everywhere; shorter windows use `1h`. Yahoo-backed tickers whose
 * fetch start (including look-back) is older than Yahoo's ~730-day intraday lookback use `1d`.
 */
export function resolveInterval(
  requested: RequestedPriceInterval,
  def: TickerDefinition,
  spanMs: number,
  fromMs?: number,
  nowMs?: number
): PriceInterval {
  if (requested !== 'auto') return requested;
  let interval: PriceInterval = '1h';
  if (spanMs > 730 * DAY_MS) interval = '1d';
  else if (spanMs > 180 * DAY_MS) interval = def.session === '24x7' ? '6h' : '1d';
  if (
    fromMs !== undefined &&
    nowMs !== undefined &&
    exceedsYahooIntradayLookback(def, fromMs, interval, nowMs)
  ) {
    return '1d';
  }
  return interval;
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

/**
 * Gap the durable store may have inside a requested window and still count as "covered":
 * 24/7 markets only miss the odd empty candle; session-based markets have weekends and holidays.
 */
export function storeGapToleranceMs(def: TickerDefinition, interval: PriceInterval): number {
  return def.session === '24x7' ? 3 * INTERVAL_MS[interval] : EQUITY_LOOKBACK_MS;
}

/**
 * True when stored bars can answer `[fromMs, toMs]` for a window that has already closed: the first bar is
 * near the start, the last near the end, no gap between neighbours exceeds the tolerance, and at least one
 * bar was fetched after the window ended (so the tail was not captured mid-window).
 */
export function storeCoversWindow(
  def: TickerDefinition,
  stored: StoredBars,
  fromMs: number,
  toMs: number,
  interval: PriceInterval
): boolean {
  const n = stored.t.length;
  if (n === 0 || stored.latestFetchedAtMs === null || stored.source === null) return false;
  const size = INTERVAL_MS[interval];
  const tol = storeGapToleranceMs(def, interval);
  const tailTol = def.session === '24x7' ? 2 * size : tol;
  if (stored.t[0]! > fromMs + tol) return false;
  if (stored.t[n - 1]! < toMs - size - tailTol) return false;
  if (stored.latestFetchedAtMs < toMs) return false;
  for (let i = 1; i < n; i++) {
    if (stored.t[i]! - stored.t[i - 1]! > tol) return false;
  }
  return true;
}

function storedPriceBars(found: StoredBars): PriceBars {
  return found.v ? { t: found.t, c: found.c, v: found.v } : { t: found.t, c: found.c };
}

interface CacheEntry {
  bars: PriceBars;
  source: string;
  /** When the bars were fetched from the upstream provider (shown to clients as `fetchedAt`). */
  fetchedAtMs: number;
  /** When this entry entered the in-memory cache (drives TTL, eviction and staleness). */
  cachedAtMs: number;
  ttlMs: number;
  /** Interval the cached bars actually have (FRED fallback data is always daily). */
  interval: PriceInterval;
}

export interface MultiTickerPriceServiceOptions {
  providers?: Partial<Record<PriceProviderId, PriceProvider>>;
  now?: () => number;
  maxEntries?: number;
  /** Durable bar store (DuckDB / MotherDuck). Omit to keep the service purely in-memory. */
  barStore?: PriceBarStore;
  /** When false, upstream bars are served but not written back to the store. */
  persistBars?: boolean;
  /** Receives sanitized store failures; defaults to `console.warn`. */
  warn?: (message: string) => void;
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
  private readonly barStore: PriceBarStore | undefined;
  private readonly persistBars: boolean;
  private readonly warn: (message: string) => void;
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(options: MultiTickerPriceServiceOptions = {}) {
    this.barStore = options.barStore;
    this.persistBars = options.persistBars ?? process.env.MMT_PERSIST_PRICE_BARS !== '0';
    this.warn = options.warn ?? ((message) => console.warn(message));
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

  /** Resolve once every background store write started so far has settled (tests and shutdown). */
  async flushStoreWrites(): Promise<void> {
    await Promise.allSettled([...this.pendingWrites]);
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
    if (cached && nowMs - cached.cachedAtMs < cached.ttlMs) {
      entry = cached;
    } else {
      try {
        entry = await this.singleFlight(key, () => this.fetchFresh(def, fromMs, toMs, interval));
      } catch (err) {
        const fallback = this.cache.get(key);
        if (fallback && this.now() - fallback.cachedAtMs <= STALE_MAX_AGE_MS) {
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
    const v: number[] = [];
    const hasVolume = Array.isArray(entry.bars.v);
    for (let i = 0; i < entry.bars.t.length; i++) {
      const ts = entry.bars.t[i]!;
      if (ts < minTs || ts > toMs) continue;
      t.push(ts);
      c.push(entry.bars.c[i]!);
      if (hasVolume) v.push(entry.bars.v![i] ?? 0);
    }
    const series: PriceSeries = {
      ticker: def.ticker,
      label: def.label,
      unit: def.unit,
      session: def.session,
      normalize: def.normalize,
      axis: def.axis,
      interval: entry.interval,
      source: entry.source,
      fetchedAt: new Date(entry.fetchedAtMs).toISOString(),
      stale,
      t,
      c,
    };
    if (hasVolume) series.v = v;
    return series;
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
        this.getSeries(
          def,
          fromMs,
          toMs,
          resolveInterval(requested, def, toMs - fromMs, fromMs, this.now())
        )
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
    const nowMs = this.now();
    const fetchFrom = fetchStartMs(def, fromMs, interval);
    const fetchTo = Math.min(
      Math.ceil(toMs / INTERVAL_MS[interval]) * INTERVAL_MS[interval],
      nowMs
    );
    const stored = await this.readFromStore(def, fetchFrom, fetchTo, interval, nowMs);
    if (stored) return stored;

    const { deltaFrom, storedBars } = await this.getDeltaFetchStart(def, fetchFrom, fetchTo, interval, nowMs);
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
      const req = { symbol, fromMs: deltaFrom, toMs: fetchTo, interval };
      try {
        const bars = deltaFrom < fetchTo ? await provider.fetchBars(req) : { t: [], c: [] };
        const actual: PriceInterval = provider.id === 'fred' ? '1d' : interval;
        const source = provider.describe(req);
        const fetchedAtMs = this.now();
        const mergedBars = this.mergeBars(storedBars, bars, fetchFrom, fetchTo);
        this.persistToStore(def, actual, bars, source, fetchedAtMs);
        return {
          bars: mergedBars,
          source,
          fetchedAtMs,
          cachedAtMs: fetchedAtMs,
          ttlMs: cacheTtlMs(def, actual, nowMs, toMs),
          interval: actual,
        };
      } catch (err) {
        firstError ??= err;
      }
    }
    throw firstError;
  }

  /**
   * Determine the starting point for delta-fetch: if we have stored bars that cover
   * the beginning of the window without gaps, start from just after the latest one.
   * For live windows (including the current open bar), we still delta-fetch from the
   * latest stored bar to only request missing tail bars, overlapping the latest bar
   * so the open bar refreshes cleanly.
   * Falls back to the full fetch range if the store is unavailable, empty, or has gaps.
   */
  private async getDeltaFetchStart(
    def: TickerDefinition,
    fetchFrom: number,
    fetchTo: number,
    interval: PriceInterval,
    _nowMs: number
  ): Promise<{ deltaFrom: number; storedBars: PriceBars }> {
    const store = this.barStore;
    if (!store || !store.isConnected()) {
      return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
    }
    try {
      const latestTs = await withTimeout(
        store.getLatestBarTimestamp(def.ticker, interval),
        STORE_READ_TIMEOUT_MS,
        'delta-fetch lookup'
      );
      if (latestTs === null || latestTs < fetchFrom) {
        return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
      }
      const found = await withTimeout(
        store.getBars(def.ticker, interval, fetchFrom, latestTs),
        STORE_READ_TIMEOUT_MS,
        'delta-fetch read'
      );
      if (found.t.length === 0) {
        return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
      }
      const tol = storeGapToleranceMs(def, interval);
      if (found.t[0]! > fetchFrom + tol) {
        return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
      }
      for (let i = 1; i < found.t.length; i++) {
        if (found.t[i]! - found.t[i - 1]! > tol) {
          return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
        }
      }
      const deltaFrom = latestTs;
      if (deltaFrom >= fetchTo) {
        return { deltaFrom: fetchTo, storedBars: storedPriceBars(found) };
      }
      return { deltaFrom, storedBars: storedPriceBars(found) };
    } catch (err) {
      this.warn('[price-store] delta-fetch lookup failed, using full fetch: ' + errorMessage(err));
      return { deltaFrom: fetchFrom, storedBars: { t: [], c: [] } };
    }
  }

  /**
   * Merge stored bars with newly fetched bars, deduplicating by timestamp.
   * Newly fetched bars take precedence (more recent data).
   */
  private mergeBars(storedBars: PriceBars, fetchedBars: PriceBars, fromMs: number, toMs: number): PriceBars {
    const byTs = new Map<number, { close: number; volume?: number }>();
    const take = (bars: PriceBars) => {
      const hasVolume = Array.isArray(bars.v);
      for (let i = 0; i < bars.t.length; i++) {
        const ts = bars.t[i]!;
        if (ts >= fromMs && ts <= toMs) {
          const volume = hasVolume ? bars.v![i] : undefined;
          byTs.set(ts, {
            close: bars.c[i]!,
            volume: volume !== undefined && Number.isFinite(volume) ? volume : undefined,
          });
        }
      }
    };
    take(storedBars);
    take(fetchedBars);
    const entries = [...byTs.entries()].sort((a, b) => a[0] - b[0]);
    const merged: PriceBars = {
      t: entries.map(([ts]) => ts),
      c: entries.map(([, row]) => row.close),
    };
    if (entries.some(([, row]) => row.volume !== undefined)) {
      merged.v = entries.map(([, row]) => row.volume ?? 0);
    }
    return merged;
  }

  /**
   * Serve a window that has already closed straight from the durable store. Windows that still include
   * the current bar always go upstream (the in-progress candle is never persisted).
   */
  private async readFromStore(
    def: TickerDefinition,
    fetchFrom: number,
    fetchTo: number,
    interval: PriceInterval,
    nowMs: number
  ): Promise<CacheEntry | null> {
    const store = this.barStore;
    if (!store || !store.isConnected() || fetchFrom >= fetchTo) return null;
    if (fetchTo >= nowMs - INTERVAL_MS[interval]) return null;
    try {
      const found = await withTimeout(
        store.getBars(def.ticker, interval, fetchFrom, fetchTo),
        STORE_READ_TIMEOUT_MS,
        'price store read'
      );
      if (!storeCoversWindow(def, found, fetchFrom, fetchTo, interval)) return null;
      return {
        bars: storedPriceBars(found),
        source: found.source as string,
        fetchedAtMs: found.latestFetchedAtMs as number,
        cachedAtMs: nowMs,
        ttlMs: OFF_HOURS_TTL_MS,
        interval,
      };
    } catch (err) {
      this.warn('[price-store] read failed, using upstream: ' + errorMessage(err));
      return null;
    }
  }

  /** Persist closed bars in the background; a failed write is logged and never affects the response. */
  private persistToStore(
    def: TickerDefinition,
    interval: PriceInterval,
    bars: PriceBars,
    source: string,
    fetchedAtMs: number
  ): void {
    if (!this.persistBars) return;
    const store = this.barStore;
    if (!store || !store.isConnected()) return;
    const size = INTERVAL_MS[interval];
    const closed: PriceBars = { t: [], c: [] };
    const volumes: number[] = [];
    const hasVolume = Array.isArray(bars.v);
    for (let i = 0; i < bars.t.length; i++) {
      if (bars.t[i]! + size <= fetchedAtMs) {
        closed.t.push(bars.t[i]!);
        closed.c.push(bars.c[i]!);
        if (hasVolume) volumes.push(bars.v![i] ?? 0);
      }
    }
    if (hasVolume) closed.v = volumes;
    if (closed.t.length === 0) return;
    const write: Promise<void> = store
      .upsertBars(def.ticker, interval, closed, source, fetchedAtMs)
      .then(
        () => undefined,
        (err: unknown) => this.warn('[price-store] write failed, ignoring: ' + errorMessage(err))
      )
      .finally(() => {
        this.pendingWrites.delete(write);
      });
    this.pendingWrites.add(write);
  }

  private evictExpired(nowMs: number): void {
    for (const [key, entry] of this.cache) {
      if (nowMs - entry.cachedAtMs > STALE_MAX_AGE_MS) this.cache.delete(key);
    }
  }
}

let defaultService: MultiTickerPriceService | null = null;

/** Process-wide service so every request shares one cache. */
export function getDefaultPriceService(): MultiTickerPriceService {
  defaultService ??= new MultiTickerPriceService({ barStore: getDefaultDuckDbStore() });
  return defaultService;
}

export const DEFAULT_PRICE_WINDOW_MS = 30 * DAY_MS;
export const MAX_PRICE_WINDOW_MS = 10 * 365 * DAY_MS;
/** Explicit `interval=1h` is capped at 180 days to bound upstream calls (Coinbase chunks, Yahoo). */
export const MAX_HOURLY_WINDOW_MS = 180 * DAY_MS;
export const MAX_TICKERS_PER_REQUEST = 15;

export interface PricesQuery {
  tickers: TickerDefinition[];
  /** Requested symbols with no price source. Omitted from the fetch, listed on the response. */
  skipped: string[];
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

function resolveRequestedTickers(
  raw: string | null,
  eventTickers: ReadonlySet<string>
): { tickers: TickerDefinition[]; unknown: string[] } {
  const parsed = parseTickerList(raw);
  if (eventTickers.size === 0 || parsed.unknown.length === 0) return parsed;
  const tickers = [...parsed.tickers];
  const unknown: string[] = [];
  const seen = new Set(tickers.map((item) => item.ticker));
  for (const symbol of parsed.unknown) {
    const def = eventTickers.has(canonicalTickerSymbol(symbol))
      ? definitionForPublicEventTicker(symbol)
      : undefined;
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

/** Validate `GET /api/market/prices` query parameters against the allowlist and sane date ranges. */
export function parsePricesQuery(
  params: URLSearchParams,
  nowMs: number,
  eventTickers: ReadonlySet<string> = new Set()
): ParsePricesQueryResult {
  const { tickers, unknown } = resolveRequestedTickers(params.get('tickers'), eventTickers);
  if (tickers.length === 0) {
    if (unknown.length > 0) {
      return {
        ok: false,
        error: 'Unknown ticker(s): ' + unknown.join(', ') + '. See GET /api/market/tickers.',
      };
    }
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
    return { ok: false, error: 'interval=1h supports ranges up to 180 days; use 6h, 1d or auto.' };
  }
  if (interval === '1h' || interval === '6h') {
    const limited = tickers.filter((def) =>
      exceedsYahooIntradayLookback(def, fromMs, interval, nowMs)
    );
    if (limited.length > 0) {
      return {
        ok: false,
        error:
          'interval=' +
          interval +
          ' is not available for ' +
          limited.map((d) => d.ticker).join(', ') +
          ': Yahoo Finance only serves hourly bars for roughly the last 730 days. Use interval=1d or interval=auto' +
          (limited.length < tickers.length ? ', or request the crypto tickers separately.' : '.'),
      };
    }
  }
  return { ok: true, query: { tickers, skipped: unknown, fromMs, toMs, interval } };
}
