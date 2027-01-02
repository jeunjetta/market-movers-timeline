import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { MarketPricesResponse, TickerInfo } from '../src/types/price-series.js';
import type { PriceBars, PriceFetchRequest, PriceProvider } from '../server/price-providers.js';
import { PriceProviderError } from '../server/price-providers.js';
import { openMinimalV3Store } from './v3-memory-store.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-prices-api-'));
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer, MARKET_PRICES_CACHE_CONTROL } = await import('../server/index.js');
const { clearPreparedJsonCache, preparedJsonCacheSize } = await import('../server/public-json-cache.js');
const { MultiTickerPriceService } = await import('../server/multi-ticker-price-service.js');

const H = 3_600_000;

function mockProvider(
  id: 'coinbase' | 'yahoo' | 'fred' | 'hyperliquid',
  impl: (req: PriceFetchRequest) => Promise<PriceBars>
): PriceProvider & { calls: PriceFetchRequest[] } {
  const calls: PriceFetchRequest[] = [];
  return {
    id,
    calls,
    describe: (req) => 'mock ' + id + ' ' + req.symbol,
    fetchBars: (req) => {
      calls.push(req);
      return impl(req);
    },
  };
}

describe('multi-ticker price API', () => {
  let server: http.Server;
  let base = '';
  let v3: Awaited<ReturnType<typeof openMinimalV3Store>> | undefined;
  let yahooFails = false;
  const hourly = async (req: PriceFetchRequest) => {
    const t: number[] = [];
    const c: number[] = [];
    for (let ts = Math.ceil(req.fromMs / H) * H; ts <= req.toMs; ts += H) {
      t.push(ts);
      c.push(100 + ((ts / H) % 7));
    }
    return { t, c };
  };
  const coinbase = mockProvider('coinbase', hourly);
  const yahoo = mockProvider('yahoo', async (req) => {
    if (yahooFails)
      throw new PriceProviderError('yahoo', 'rate_limited', 'yahoo rate limited (HTTP 429)', 429);
    return hourly(req);
  });
  const fred = mockProvider('fred', async () => {
    throw new PriceProviderError('fred', 'upstream_error', 'fred HTTP 503', 503);
  });
  const hyperliquid = mockProvider('hyperliquid', hourly);
  let eventReadFails = false;

  before(async () => {
    v3 = await openMinimalV3Store();
    const seed = await v3.instance.connect();
    try {
      await seed.run(
        `INSERT INTO price_move (id, ticker, start_at, price_delta_pct, bounce_back, created_by)
         VALUES ('pm-near', 'NEAR-USD', '2026-12-02T12:00:00Z', -1.5, 'no', 'Market Hound')`
      );
    } finally {
      seed.closeSync();
    }
    const store = new Proxy(v3.store, {
      get(target, prop, receiver) {
        if (prop === 'getPublicPriceMoves') {
          return async () => {
            if (eventReadFails) throw new Error('event ticker read failed');
            return target.getPublicPriceMoves();
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
      dbStore: store,
      priceService: new MultiTickerPriceService({
        providers: { coinbase, yahoo, fred, hyperliquid },
      }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    base = 'http://127.0.0.1:' + address.port;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await v3?.store.close();
    try {
      v3?.instance.closeSync();
    } catch {
      /* store.close() may already have closed the shared instance */
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('GET /api/market/tickers returns the curated registry', async () => {
    const res = await fetch(base + '/api/market/tickers');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /public/);
    const body = (await res.json()) as { tickers: TickerInfo[] };
    assert.equal(body.tickers.length, 18);
    const vix = body.tickers.find((t) => t.ticker === '^VIX');
    assert.equal(vix?.axis, 'secondary');
    const brent = body.tickers.find((t) => t.ticker === 'BZ=F');
    assert.equal(brent?.label, 'Brent crude futures');
    assert.equal(brent?.provider, 'yahoo');
    assert.equal(brent?.session, 'futures-24x5');
    const wtiPerp = body.tickers.find((t) => t.ticker === 'xyz:CL');
    assert.equal(wtiPerp?.label, 'WTI perpetual (xyz:CL)');
    assert.equal(wtiPerp?.provider, 'hyperliquid');
    assert.equal(wtiPerp?.session, '24x7');
  });

  it('GET /api/market/prices accepts BZ=F, including a percent-encoded query', async () => {
    const encoded = await fetch(base + '/api/market/prices?tickers=BZ%3DF&interval=1d');
    assert.equal(encoded.status, 200);
    const encodedBody = (await encoded.json()) as MarketPricesResponse;
    assert.deepEqual(encodedBody.errors, []);
    assert.deepEqual(
      encodedBody.series.map((s) => s.ticker),
      ['BZ=F']
    );
    assert.equal(encodedBody.series[0]!.session, 'futures-24x5');
    assert.equal(yahoo.calls.at(-1)?.symbol, 'BZ=F');

    const raw = await fetch(base + '/api/market/prices?tickers=BZ=F&interval=1d');
    assert.equal(raw.status, 200);
    const rawBody = (await raw.json()) as MarketPricesResponse;
    assert.deepEqual(
      rawBody.series.map((s) => s.ticker),
      ['BZ=F']
    );
  });

  it('GET /api/market/prices accepts xyz:CL, including a percent-encoded query', async () => {
    const encoded = await fetch(base + '/api/market/prices?tickers=xyz%3ACL&interval=1d');
    assert.equal(encoded.status, 200);
    const encodedBody = (await encoded.json()) as MarketPricesResponse;
    assert.deepEqual(encodedBody.errors, []);
    assert.deepEqual(
      encodedBody.series.map((s) => s.ticker),
      ['xyz:CL']
    );
    assert.equal(encodedBody.series[0]!.session, '24x7');
    assert.equal(hyperliquid.calls.at(-1)?.symbol, 'xyz:CL');

    const raw = await fetch(base + '/api/market/prices?tickers=xyz:CL&interval=1h');
    assert.equal(raw.status, 200);
    const rawBody = (await raw.json()) as MarketPricesResponse;
    assert.deepEqual(
      rawBody.series.map((s) => s.ticker),
      ['xyz:CL']
    );
    assert.equal(hyperliquid.calls.at(-1)?.interval, '1h');
  });

  it('GET /api/market/prices accepts prod uppercase XYZ:CL and fetches Hyperliquid as xyz:CL', async () => {
    const res = await fetch(base + '/api/market/prices?tickers=XYZ:CL&interval=1d');
    assert.equal(res.status, 200);
    const body = (await res.json()) as MarketPricesResponse;
    assert.deepEqual(body.errors, []);
    assert.deepEqual(
      body.series.map((s) => s.ticker),
      ['xyz:CL']
    );
    assert.equal(hyperliquid.calls.at(-1)?.symbol, 'xyz:CL');
  });

  it('GET /api/market/prices returns columnar series with cache headers', async () => {
    const to = new Date(Date.now() - 2 * H);
    const from = new Date(to.getTime() - 3 * 24 * H);
    const url =
      base +
      '/api/market/prices?tickers=BTC-USD,spy&from=' +
      from.toISOString() +
      '&to=' +
      to.toISOString() +
      '&interval=auto';
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), MARKET_PRICES_CACHE_CONTROL);
    assert.equal(
      MARKET_PRICES_CACHE_CONTROL,
      'public, max-age=60, s-maxage=120, stale-while-revalidate=600'
    );
    const body = (await res.json()) as MarketPricesResponse;
    assert.equal(body.interval, 'auto');
    assert.deepEqual(body.errors, []);
    assert.deepEqual(
      body.series.map((s) => s.ticker),
      ['BTC-USD', 'SPY']
    );
    for (const s of body.series) {
      assert.equal(s.interval, '1h');
      assert.equal(s.t.length, s.c.length);
      assert.ok(s.t.length > 0);
      assert.ok(s.t.every((ts) => ts <= to.getTime()));
      assert.equal(s.stale, false);
      assert.ok(Number.isFinite(Date.parse(s.fetchedAt)));
    }
    assert.equal(body.series[0]!.source, 'mock coinbase BTC-USD');
    assert.equal(body.series[1]!.normalize, 'percent');
  });

  it('skips tickers with no price source and still returns the rest', async () => {
    const res = await fetch(base + '/api/market/prices?tickers=BTC-USD,XYZ:CL,DOGE-USD&interval=1d');
    assert.equal(res.status, 200);
    const body = (await res.json()) as MarketPricesResponse & { skipped?: string[] };
    assert.deepEqual(
      body.series.map((series) => series.ticker),
      ['BTC-USD', 'xyz:CL']
    );
    assert.deepEqual(body.skipped, ['DOGE-USD']);
    assert.deepEqual(body.errors, []);
    assert.equal(hyperliquid.calls.at(-1)?.symbol, 'xyz:CL');
  });

  it('returns 503 and does not cache when the event ticker read fails', async () => {
    const url = base + '/api/market/prices?tickers=BTC-USD,NEAR-USD&interval=1d';
    clearPreparedJsonCache();
    const cacheBefore = preparedJsonCacheSize();
    eventReadFails = true;
    try {
      const failed = await fetch(url);
      assert.equal(failed.status, 503);
      assert.equal(failed.headers.get('cache-control'), 'no-store');
      assert.equal(preparedJsonCacheSize(), cacheBefore);
    } finally {
      eventReadFails = false;
    }
    const recovered = await fetch(url);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.headers.get('cache-control'), MARKET_PRICES_CACHE_CONTROL);
    const body = (await recovered.json()) as MarketPricesResponse & { skipped?: string[] };
    assert.deepEqual(
      body.series.map((series) => series.ticker),
      ['BTC-USD', 'NEAR-USD']
    );
    assert.deepEqual(body.skipped ?? [], []);
    const cached = await fetch(url);
    assert.equal(cached.status, 200);
    const cachedBody = (await cached.json()) as MarketPricesResponse & { skipped?: string[] };
    assert.deepEqual(
      cachedBody.series.map((series) => series.ticker),
      ['BTC-USD', 'NEAR-USD']
    );
  });

  it('rejects unknown tickers, empty lists and invalid ranges with HTTP 400', async () => {
    for (const q of [
      'tickers=AAPL',
      'tickers=xyz:GOLD',
      'tickers=DOGE-USD',
      'tickers=',
      'tickers=SPY&from=2026-12-10&to=2026-12-01',
      'tickers=SPY&from=not-a-date',
      'tickers=SPY&interval=1m',
    ]) {
      const res = await fetch(base + '/api/market/prices?' + q);
      assert.equal(res.status, 400, q);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = (await res.json()) as { error: string };
      assert.ok(body.error.length > 0);
    }
  });

  it('returns 503 and does not cache when a ticker read fails upstream', async () => {
    const mixedUrl = base + '/api/market/prices?tickers=ETH-USD,GLD&interval=1d';
    const allUrl = base + '/api/market/prices?tickers=^TNX&interval=1d';
    clearPreparedJsonCache();
    const cacheBefore = preparedJsonCacheSize();
    yahooFails = true;
    try {
      const mixed = await fetch(mixedUrl);
      assert.equal(mixed.status, 503);
      assert.equal(mixed.headers.get('cache-control'), 'no-store');
      const body = (await mixed.json()) as MarketPricesResponse;
      assert.deepEqual(
        body.series.map((s) => s.ticker),
        ['ETH-USD']
      );
      assert.deepEqual(
        body.errors.map((e) => [e.ticker, e.code]),
        [['GLD', 'rate_limited']]
      );

      const all = await fetch(allUrl);
      assert.equal(all.status, 503);
      assert.equal(all.headers.get('cache-control'), 'no-store');
      const failed = (await all.json()) as MarketPricesResponse;
      assert.equal(failed.errors[0]!.code, 'rate_limited');
      assert.equal(preparedJsonCacheSize(), cacheBefore);
    } finally {
      yahooFails = false;
    }
    const recovered = await fetch(mixedUrl);
    assert.equal(recovered.status, 200);
    const recoveredBody = (await recovered.json()) as MarketPricesResponse;
    assert.deepEqual(
      recoveredBody.series.map((s) => s.ticker),
      ['ETH-USD', 'GLD']
    );
    assert.deepEqual(recoveredBody.errors, []);
  });

  it('leaves /api/market/graph unchanged', async () => {
    const res = await fetch(base + '/api/market/graph');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /public/);
    assert.ok(res.headers.get('etag'));
    const body = (await res.json()) as { prices: unknown[]; events: unknown[] };
    assert.ok(Array.isArray(body.prices));
    assert.deepEqual(
      body.events.map((event) => (event as { id: string }).id),
      ['m-left', 'm-right']
    );
  });

  it('handles a historical 30-day window >2 years ago: auto uses 1d for Yahoo, explicit 1h is 400', async () => {
    const oldFrom = Date.now() - 900 * 24 * H;
    const range = '&from=' + oldFrom + '&to=' + (oldFrom + 30 * 24 * H);
    const res = await fetch(base + '/api/market/prices?tickers=SPY,BTC-USD' + range);
    assert.equal(res.status, 200);
    const body = (await res.json()) as MarketPricesResponse;
    assert.deepEqual(body.errors, []);
    assert.deepEqual(
      body.series.map((x) => [x.ticker, x.interval]),
      [
        ['SPY', '1d'],
        ['BTC-USD', '1h'],
      ]
    );
    const explicit = await fetch(base + '/api/market/prices?tickers=SPY' + range + '&interval=1h');
    assert.equal(explicit.status, 400);
    assert.match(((await explicit.json()) as { error: string }).error, /last 730 days/);
  });
});
