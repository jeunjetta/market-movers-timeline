import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DuckDbStore, type DuckDbStoreConfig, type PriceBarStore, type StoredBars } from '../server/duckdb-store.js';
import {
  MultiTickerPriceService,
  OFF_HOURS_TTL_MS,
  STALE_MAX_AGE_MS,
  storeCoversWindow,
  storeGapToleranceMs,
} from '../server/multi-ticker-price-service.js';
import { PriceProviderError, type PriceBars, type PriceFetchRequest, type PriceProvider } from '../server/price-providers.js';
import { getTickerDefinition } from '../server/ticker-registry.js';

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse('2026-12-12T18:00:00Z');

const def = (ticker: string) => {
  const d = getTickerDefinition(ticker);
  assert.ok(d, ticker);
  return d;
};

function provider(
  id: 'coinbase' | 'yahoo' | 'fred' | 'hyperliquid',
  impl: (req: PriceFetchRequest) => Promise<PriceBars>
): PriceProvider & { calls: PriceFetchRequest[] } {
  const calls: PriceFetchRequest[] = [];
  return {
    id,
    calls,
    describe: (req) => 'mock ' + id + ' ' + req.symbol + ' ' + req.interval,
    fetchBars: (req) => {
      calls.push(req);
      return impl(req);
    },
  };
}

/** One bar per interval step across the requested window (weekdays only when `weekdays` is set). */
function stepBars(step: number, weekdays = false) {
  return async (req: PriceFetchRequest): Promise<PriceBars> => {
    const t: number[] = [];
    const c: number[] = [];
    for (let ts = Math.ceil(req.fromMs / step) * step; ts <= req.toMs; ts += step) {
      const day = new Date(ts).getUTCDay();
      if (weekdays && (day === 0 || day === 6)) continue;
      t.push(ts);
      c.push(100 + ((ts / step) % 11));
    }
    return { t, c };
  };
}

const memoryConfig: DuckDbStoreConfig = { backend: 'duckdb-memory', database: ':memory:', target: ':memory:' };
const stores: DuckDbStore[] = [];
async function realStore(): Promise<DuckDbStore> {
  const store = new DuckDbStore(memoryConfig, { warn: () => undefined });
  stores.push(store);
  assert.equal(await store.ready(), true);
  return store;
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
});

function bars(stored: Partial<StoredBars>): StoredBars {
  return { t: [], c: [], source: 'src', latestFetchedAtMs: NOW, ...stored };
}

describe('storeCoversWindow', () => {
  const btc = def('BTC-USD');
  const spy = def('SPY');
  const from = NOW - 10 * D;
  const to = NOW - 5 * D;
  const hourly = (a: number, b: number) => Array.from({ length: Math.floor((b - a) / H) + 1 }, (_, i) => a + i * H);

  it('accepts contiguous bars that span the whole window', () => {
    const t = hourly(from, to);
    assert.equal(storeCoversWindow(btc, bars({ t, c: t.map(() => 1) }), from, to, '1h'), true);
  });

  it('rejects empty results and results with no source or fetch time', () => {
    assert.equal(storeCoversWindow(btc, bars({}), from, to, '1h'), false);
    const t = hourly(from, to);
    assert.equal(storeCoversWindow(btc, bars({ t, source: null }), from, to, '1h'), false);
    assert.equal(storeCoversWindow(btc, bars({ t, latestFetchedAtMs: null }), from, to, '1h'), false);
  });

  it('rejects bars that start late, end early, or were all fetched before the window ended', () => {
    const all = hourly(from, to);
    assert.equal(storeCoversWindow(btc, bars({ t: all.slice(10) }), from, to, '1h'), false);
    assert.equal(storeCoversWindow(btc, bars({ t: all.slice(0, -10) }), from, to, '1h'), false);
    assert.equal(storeCoversWindow(btc, bars({ t: all, latestFetchedAtMs: to - 1 }), from, to, '1h'), false);
  });

  it('rejects an internal hole larger than the gap tolerance but allows weekends for equities', () => {
    const all = hourly(from, to);
    const holed = [...all.slice(0, 40), ...all.slice(60)];
    assert.equal(storeCoversWindow(btc, bars({ t: holed }), from, to, '1h'), false);
    const daily = Array.from({ length: 6 }, (_, i) => from + i * D).filter((t) => ![0, 6].includes(new Date(t).getUTCDay()));
    assert.equal(storeCoversWindow(spy, bars({ t: daily }), from, from + 5 * D, '1d'), true);
    assert.equal(storeCoversWindow(spy, bars({ t: [daily[0]!, daily[0]! + 8 * D] }), from, daily[0]! + 8 * D, '1d'), false);
  });

  it('uses a tight gap tolerance for 24/7 tickers and a week-sized one for session markets', () => {
    assert.equal(storeGapToleranceMs(btc, '1h'), 3 * H);
    assert.equal(storeGapToleranceMs(spy, '1h'), 5 * D);
    assert.equal(storeGapToleranceMs(def('BZ=F'), '1h'), 5 * D);
    assert.equal(storeGapToleranceMs(def('xyz:CL'), '1h'), 3 * H);
  });
});

describe('MultiTickerPriceService with a durable bar store', () => {
  const from = NOW - 10 * D;
  const to = NOW - 5 * D;

  it('serves a closed historical window from the store after a restart without calling any provider', async () => {
    const store = await realStore();
    const coinbase = provider('coinbase', stepBars(H));
    const first = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: store });
    const a = await first.getSeries(def('BTC-USD'), from, to, '1h');
    await first.flushStoreWrites();
    assert.equal(coinbase.calls.length, 1);
    assert.ok((await store.getHealth()).barCount! > 100);

    const restarted = provider('coinbase', async () => {
      throw new Error('upstream must not be called on a warm store hit');
    });
    const second = new MultiTickerPriceService({ providers: { coinbase: restarted }, now: () => NOW + 3 * D, barStore: store });
    const b = await second.getSeries(def('BTC-USD'), from, to, '1h');
    assert.equal(restarted.calls.length, 0);
    assert.deepEqual(b.t, a.t);
    assert.deepEqual(b.c, a.c);
    assert.equal(b.source, a.source);
    assert.equal(b.fetchedAt, a.fetchedAt);
    assert.equal(b.stale, false);

    const again = await second.getSeries(def('BTC-USD'), from, to, '1h');
    assert.deepEqual(again.t, a.t);
    assert.equal(second.cacheSize, 1, 'store hit is cached in memory too');
    assert.equal(OFF_HOURS_TTL_MS > 0, true);
  });

  it('serves weekday-only equity bars from the store across weekends', async () => {
    const store = await realStore();
    const yahoo = provider('yahoo', stepBars(D, true));
    const svc = new MultiTickerPriceService({ providers: { yahoo }, now: () => NOW, barStore: store });
    const a = await svc.getSeries(def('SPY'), NOW - 60 * D, NOW - 30 * D, '1d');
    await svc.flushStoreWrites();
    svc.clearCache();
    const b = await svc.getSeries(def('SPY'), NOW - 60 * D, NOW - 30 * D, '1d');
    assert.equal(yahoo.calls.length, 1);
    assert.deepEqual(b.c, a.c);
  });

  it('treats MMT_PERSIST_PRICE_BARS=0 as persistBars false', async () => {
    const previous = process.env.MMT_PERSIST_PRICE_BARS;
    process.env.MMT_PERSIST_PRICE_BARS = '0';
    try {
      const store = await realStore();
      await store.upsertBars('BTC-USD', '1h', { t: [NOW - H], c: [42] }, 'fixture', NOW);
      const coinbase = provider('coinbase', stepBars(H));
      const svc = new MultiTickerPriceService({
        providers: { coinbase },
        now: () => NOW + 30 * 60_000,
        barStore: store,
      });
      await svc.getSeries(def('BTC-USD'), NOW - 2 * D, NOW + 30 * 60_000, '1h');
      await svc.flushStoreWrites();
      const stored = await store.getBars('BTC-USD', '1h', 0, NOW + D);
      assert.deepEqual(stored.t, [NOW - H]);
      assert.equal(coinbase.calls.length, 1);
    } finally {
      if (previous === undefined) delete process.env.MMT_PERSIST_PRICE_BARS;
      else process.env.MMT_PERSIST_PRICE_BARS = previous;
    }
  });

  it('skips persisting upstream bars when persistBars is false', async () => {
    const store = await realStore();
    await store.upsertBars('BTC-USD', '1h', { t: [NOW - H], c: [42] }, 'fixture', NOW);
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({
      providers: { coinbase },
      now: () => NOW + 30 * 60_000,
      barStore: store,
      persistBars: false,
    });
    await svc.getSeries(def('BTC-USD'), NOW - 2 * D, NOW + 30 * 60_000, '1h');
    await svc.flushStoreWrites();
    const stored = await store.getBars('BTC-USD', '1h', 0, NOW + D);
    assert.deepEqual(stored.t, [NOW - H]);
    assert.deepEqual(stored.c, [42]);
    assert.equal(coinbase.calls.length, 1);
  });

  it('always goes upstream for windows that include the current bar and never stores the open bar', async () => {
    const store = await realStore();
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW + 30 * 60_000, barStore: store });
    const live = await svc.getSeries(def('BTC-USD'), NOW - 2 * D, NOW + 30 * 60_000, '1h');
    await svc.flushStoreWrites();
    svc.clearCache();
    await svc.getSeries(def('BTC-USD'), NOW - 2 * D, NOW + 30 * 60_000, '1h');
    assert.equal(coinbase.calls.length, 2);
    const stored = await store.getBars('BTC-USD', '1h', 0, NOW + D);
    assert.ok(stored.t.length > 0);
    assert.ok(stored.t.every((t) => t + H <= NOW + 30 * 60_000), 'only closed bars are persisted');
    assert.equal(live.t.at(-1), NOW);
  });

  it('goes upstream when the stored bars leave a hole, then fills it', async () => {
    const store = await realStore();
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: store });
    const t = [] as number[];
    for (let ts = from - H; ts <= to; ts += H) if (ts < from + 2 * D || ts > from + 3 * D) t.push(ts);
    await store.upsertBars('BTC-USD', '1h', { t, c: t.map(() => 1) }, 'partial', NOW);
    const result = await svc.getSeries(def('BTC-USD'), from, to, '1h');
    assert.equal(coinbase.calls.length, 1);
    assert.equal(result.source.startsWith('mock coinbase'), true);
    await svc.flushStoreWrites();
    svc.clearCache();
    await svc.getSeries(def('BTC-USD'), from, to, '1h');
    assert.equal(coinbase.calls.length, 1, 'now covered by the store');
  });

  it('persists FRED fallback data under the daily interval it actually has', async () => {
    const store = await realStore();
    const yahoo = provider('yahoo', async () => {
      throw new PriceProviderError('yahoo', 'rate_limited', 'rate limited', 429);
    });
    const fred = provider('fred', stepBars(D, true));
    const svc = new MultiTickerPriceService({ providers: { yahoo, fred }, now: () => NOW, barStore: store });
    const series = await svc.getSeries(def('^TNX'), NOW - 40 * D, NOW - 20 * D, '1h');
    await svc.flushStoreWrites();
    assert.equal(series.interval, '1d');
    assert.ok((await store.getBars('^TNX', '1d', 0, NOW)).t.length > 5);
    assert.equal((await store.getBars('^TNX', '1h', 0, NOW)).t.length, 0);
  });

  it('keeps answering from upstream when the store errors on read or write, logging sanitized warnings', async () => {
    const warnings: string[] = [];
    const broken: PriceBarStore = {
      isConnected: () => true,
      getBars: async () => {
        throw new Error('read exploded');
      },
      upsertBars: async () => {
        throw new Error('write exploded');
      },
      getLatestBarTimestamp: async () => null,
    };
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({
      providers: { coinbase },
      now: () => NOW,
      barStore: broken,
      warn: (m) => warnings.push(m),
    });
    const series = await svc.getSeries(def('BTC-USD'), from, to, '1h');
    await svc.flushStoreWrites();
    assert.ok(series.t.length > 100);
    assert.equal(coinbase.calls.length, 1);
    assert.ok(warnings.some((w) => w.includes('read failed') && w.includes('read exploded')));
    assert.ok(warnings.some((w) => w.includes('write failed') && w.includes('write exploded')));
  });

  it('ignores a store that is not connected (cold start or failed MotherDuck login)', async () => {
    let touched = 0;
    const offline: PriceBarStore = {
      isConnected: () => false,
      getBars: async () => (touched++, bars({})),
      upsertBars: async () => (touched++, 0),
      getLatestBarTimestamp: async () => (touched++, null),
    };
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: offline });
    assert.ok((await svc.getSeries(def('BTC-USD'), from, to, '1h')).t.length > 100);
    assert.equal(touched, 0);
  });

  it('writes nothing when the only bar is still open', async () => {
    let writeCount = 0;
    const spy: PriceBarStore = {
      isConnected: () => true,
      getBars: async () => bars({}),
      upsertBars: async () => (writeCount++, 0),
      getLatestBarTimestamp: async () => null,
    };
    const coinbase = provider('coinbase', async () => ({ t: [NOW - 10 * 60_000], c: [1] }));
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: spy });
    await svc.getSeries(def('BTC-USD'), NOW - H, NOW, '1h');
    await svc.flushStoreWrites();
    assert.equal(writeCount, 0, 'no write because the only bar is still open');
    assert.equal(STALE_MAX_AGE_MS > 0, true);
  });

  it('delta-fetches for live windows using stored bars and only requests tail from upstream', async () => {
    const store = await realStore();
    const historicalBars: number[] = [];
    for (let ts = NOW - 10 * D; ts < NOW - 2 * H; ts += H) historicalBars.push(ts);
    await store.upsertBars('BTC-USD', '1h', { t: historicalBars, c: historicalBars.map(() => 100) }, 'stored', NOW - D);
    const coinbase = provider('coinbase', stepBars(H));
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: store });
    const result = await svc.getSeries(def('BTC-USD'), NOW - 10 * D, NOW, '1h');
    assert.equal(coinbase.calls.length, 1);
    const call = coinbase.calls[0]!;
    assert.ok(call.fromMs >= NOW - 3 * H, 'should only fetch from near the latest stored bar');
    assert.ok(result.t.length > historicalBars.length, 'should include both stored and fetched bars');
  });

  it('delta-fetches for live windows and refreshes the open bar correctly', async () => {
    const store = await realStore();
    const storedBars: number[] = [];
    for (let ts = NOW - 5 * D; ts < NOW - H; ts += H) storedBars.push(ts);
    await store.upsertBars('BTC-USD', '1h', { t: storedBars, c: storedBars.map(() => 100) }, 'stored', NOW - 2 * H);
    let callCount = 0;
    const coinbase = provider('coinbase', async (req) => {
      callCount++;
      const t: number[] = [];
      const c: number[] = [];
      for (let ts = req.fromMs; ts <= req.toMs; ts += H) {
        t.push(ts);
        c.push(200);
      }
      return { t, c };
    });
    const svc = new MultiTickerPriceService({ providers: { coinbase }, now: () => NOW, barStore: store });
    const result = await svc.getSeries(def('BTC-USD'), NOW - 5 * D, NOW, '1h');
    assert.equal(callCount, 1);
    assert.ok(result.t.length >= storedBars.length);
    const lastBar = result.c[result.c.length - 1];
    assert.equal(lastBar, 200, 'open bar should come from upstream (refreshed)');
  });
});
