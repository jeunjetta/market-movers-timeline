import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PriceProviderError,
  cleanBars,
  createCoinbaseProvider,
  createDefaultProviders,
  createFredProvider,
  createHyperliquidProvider,
  createYahooProvider,
  downsampleToBuckets,
  parseFredCsv,
  type FetchLike,
  type PriceBars,
  type PriceFetchRequest,
  type PriceProvider,
} from '../server/price-providers.js';
import {
  CRYPTO_TTL_MS,
  EQUITY_MARKET_HOURS_TTL_MS,
  MultiTickerPriceService,
  OFF_HOURS_TTL_MS,
  PriceSeriesUnavailableError,
  STALE_MAX_AGE_MS,
  cacheKey,
  cacheTtlMs,
  getDefaultPriceService,
  isFuturesSessionOpen,
  isUsMarketHours,
  parsePricesQuery,
  exceedsYahooIntradayLookback,
  resolveInterval,
} from '../server/multi-ticker-price-service.js';
import {
  TICKER_REGISTRY,
  definitionForPublicEventTicker,
  getTickerDefinition,
  listTickers,
  parseTickerList,
} from '../server/ticker-registry.js';

const H = 3_600_000;
const D = 24 * H;
const def = (t: string) => {
  const d = getTickerDefinition(t);
  assert.ok(d, t);
  return d;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function yahooPayload(tsSec: (number | null)[], closes: unknown[]) {
  return {
    chart: {
      result: [{ timestamp: tsSec, indicators: { quote: [{ close: closes }] } }],
      error: null,
    },
  };
}

function recordingFetch(handler: (url: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const fetchImpl: FetchLike = async (url) => {
    const u = new URL(url);
    urls.push(u);
    return handler(u);
  };
  return { urls, fetchImpl };
}

class MockProvider implements PriceProvider {
  calls: PriceFetchRequest[] = [];
  constructor(
    readonly id: 'coinbase' | 'yahoo' | 'fred' | 'hyperliquid',
    public impl: (req: PriceFetchRequest) => Promise<PriceBars>
  ) {}
  describe(req: PriceFetchRequest) {
    return 'mock ' + this.id + ' ' + req.symbol;
  }
  fetchBars(req: PriceFetchRequest) {
    this.calls.push(req);
    return this.impl(req);
  }
}

const NOW = Date.parse('2026-12-12T18:00:00Z');

describe('ticker registry', () => {
  it('lists the curated starter tickers with expected metadata', () => {
    assert.equal(TICKER_REGISTRY.length, 18);
    const tickers = listTickers();
    assert.deepEqual(
      tickers.map((t) => t.ticker),
      [
        'BTC-USD',
        'ETH-USD',
        'SOL-USD',
        'SPY',
        'QQQ',
        'SOXX',
        'NVDA',
        'GOOGL',
        'MSFT',
        'TSLA',
        'NET',
        'GLD',
        '^TNX',
        'DXY',
        '^VIX',
        'BZ=F',
        'CL=F',
        'xyz:CL',
      ]
    );
    const tnx = tickers.find((t) => t.ticker === '^TNX')!;
    assert.equal(tnx.fallbackProvider, 'fred');
    assert.equal(tnx.normalize, 'delta');
    assert.equal(tnx.axis, 'secondary');
    assert.equal(tnx.unit, 'pct_yield');
    assert.equal(def('^VIX').normalize, 'delta');
    assert.equal(def('DXY').providerSymbol, 'DX-Y.NYB');
    assert.equal(def('DXY').session, 'fx-24x5');
    assert.equal(def('btc-usd').provider, 'coinbase');
    assert.ok(!('providerSymbol' in tickers[0]!));
    const brent = tickers.find((t) => t.ticker === 'BZ=F')!;
    assert.equal(brent.label, 'Brent crude futures');
    assert.equal(brent.provider, 'yahoo');
    assert.equal(brent.session, 'futures-24x5');
    assert.equal(brent.unit, 'usd');
    assert.equal(def('BZ=F').providerSymbol, 'BZ=F');
    assert.equal(def('bz=f').ticker, 'BZ=F');
    const wti = tickers.find((t) => t.ticker === 'CL=F')!;
    assert.equal(wti.label, 'WTI crude futures');
    assert.equal(wti.provider, 'yahoo');
    assert.equal(wti.session, 'futures-24x5');
    assert.equal(def('CL=F').providerSymbol, 'CL=F');
    const wtiPerp = tickers.find((t) => t.ticker === 'xyz:CL')!;
    assert.equal(wtiPerp.label, 'WTI perpetual (xyz:CL)');
    assert.equal(wtiPerp.provider, 'hyperliquid');
    assert.equal(wtiPerp.session, '24x7');
    assert.equal(wtiPerp.unit, 'usd');
    assert.equal(def('xyz:CL').providerSymbol, 'xyz:CL');
    assert.equal(def('XYZ:CL').ticker, 'xyz:CL');
    assert.equal(def(' xyz:cl ').ticker, 'xyz:CL');
  });

  it('parses ticker lists against the allowlist', () => {
    const r = parseTickerList(' spy, BTC-USD,SPY,,AAPL ');
    assert.deepEqual(
      r.tickers.map((t) => t.ticker),
      ['SPY', 'BTC-USD']
    );
    assert.deepEqual(r.unknown, ['AAPL']);
    assert.deepEqual(parseTickerList(null), { tickers: [], unknown: [] });
    const futures = parseTickerList(' bz=f, CL=F, BZ=F ');
    assert.deepEqual(
      futures.tickers.map((t) => t.ticker),
      ['BZ=F', 'CL=F']
    );
    assert.deepEqual(futures.unknown, []);
    const hip3 = parseTickerList(' xyz:CL, XYZ:CL, xyz:GOLD ');
    assert.deepEqual(
      hip3.tickers.map((t) => t.ticker),
      ['xyz:CL']
    );
    assert.deepEqual(hip3.unknown, ['xyz:GOLD']);
  });

  it('accepts Yahoo futures symbols on public events and rejects unsafe = tickers', () => {
    const gc = definitionForPublicEventTicker(' gc=f ');
    assert.ok(gc);
    assert.equal(gc.ticker, 'GC=F');
    assert.equal(gc.provider, 'yahoo');
    assert.equal(gc.providerSymbol, 'GC=F');
    assert.equal(gc.session, 'futures-24x5');
    assert.equal(definitionForPublicEventTicker('BZ=F')?.label, 'Brent crude futures');
    for (const bad of [
      'BZ=F;DROP',
      'BZ=FF',
      'BZ=',
      '=F',
      'BZ=F/../SPY',
      'BZ=F?x=1',
      'BZ==F',
      '../BZ=F',
      'BZ=F%00',
    ]) {
      assert.equal(definitionForPublicEventTicker(bad), undefined, bad);
    }
  });

  it('accepts HIP-3 dex:COIN symbols on public events and rejects unsafe colon tickers', () => {
    const gold = definitionForPublicEventTicker(' XYZ:GOLD ');
    assert.ok(gold);
    assert.equal(gold.ticker, 'xyz:GOLD');
    assert.equal(gold.provider, 'hyperliquid');
    assert.equal(gold.providerSymbol, 'xyz:GOLD');
    assert.equal(gold.session, '24x7');
    assert.equal(definitionForPublicEventTicker('xyz:CL')?.label, 'WTI perpetual (xyz:CL)');
    for (const bad of [
      'xyz:CL;DROP',
      'xyz:',
      ':CL',
      'xyz:CL/../SPY',
      'xyz:CL?x=1',
      'xyz::CL',
      '../xyz:CL',
      'xyz:CL%00',
      'xyz:CL:EXTRA',
    ]) {
      assert.equal(definitionForPublicEventTicker(bad), undefined, bad);
    }
  });
});

describe('price providers', () => {
  it('cleans bars: drops null/NaN/non-finite, sorts and dedupes', () => {
    const r = cleanBars([3, 1, null, 2, 4, 5, 1], [30, 10, 5, Number.NaN, 'x', Infinity, 11]);
    assert.deepEqual(r, { t: [1, 3], c: [11, 30] });
    assert.deepEqual(cleanBars([1, undefined], [undefined, 2]), { t: [], c: [] });
  });

  it('downsamples to buckets without inventing bars', () => {
    const r = downsampleToBuckets({ t: [0, H, 7 * H, 20 * H], c: [1, 2, 3, 4] }, 6 * H);
    assert.deepEqual(r, { t: [H, 7 * H, 20 * H], c: [2, 3, 4] });
  });

  it('keeps Coinbase and Yahoo volume aligned with cleaned closes', () => {
    const cleaned = cleanBars([2, 1], [20, 10], [200, 100]);
    assert.deepEqual(cleaned, { t: [1, 2], c: [10, 20], v: [100, 200] });
    const bucketed = downsampleToBuckets(
      { t: [0, H, 7 * H], c: [1, 2, 3], v: [10, 15, 7] },
      6 * H
    );
    assert.deepEqual(bucketed, { t: [H, 7 * H], c: [2, 3], v: [25, 7] });
  });

  it('Coinbase: chunks requests at 300 candles and filters bad bars', async () => {
    const { urls, fetchImpl } = recordingFetch((u) => {
      const start = Date.parse(u.searchParams.get('start')!) / 1000;
      return json([
        [start, 1, 2, 1, 100, 1],
        [start + 3600, 1, 2, 1, null, 1],
        [start + 7200, 1, 2, 1, 0, 1],
        'garbage',
      ]);
    });
    const p = createCoinbaseProvider({ fetchImpl });
    const from = Date.parse('2026-11-01T00:00:00Z');
    const bars = await p.fetchBars({
      symbol: 'ETH-USD',
      fromMs: from,
      toMs: from + 700 * H,
      interval: '1h',
    });
    assert.equal(urls.length, 3); // 700 hourly candles -> 3 chunks of <= 300
    assert.ok(
      urls.every(
        (u) =>
          u.pathname === '/products/ETH-USD/candles' && u.searchParams.get('granularity') === '3600'
      )
    );
    for (const u of urls) {
      const span =
        Date.parse(u.searchParams.get('end')!) - Date.parse(u.searchParams.get('start')!);
      assert.ok(span <= 299 * H);
    }
    assert.equal(bars.t.length, 3);
    assert.ok(bars.c.every((c) => c === 100));
    assert.ok(bars.v?.every((volume) => volume === 1));
    assert.match(
      p.describe({ symbol: 'ETH-USD', fromMs: 0, toMs: 1, interval: '6h' }),
      /Coinbase Exchange ETH-USD 6h/
    );
  });

  it('Coinbase: rejects non-array payloads', async () => {
    const p = createCoinbaseProvider({ fetchImpl: async () => json({ message: 'bad' }) });
    await assert.rejects(p.fetchBars({ symbol: 'BTC-USD', fromMs: 0, toMs: D, interval: '1d' }), {
      code: 'invalid_response',
    });
  });

  it('Yahoo: builds the chart URL with a User-Agent and filters null/NaN bars', async () => {
    let ua = '';
    const fetchImpl: FetchLike = async (url, init) => {
      ua = String((init?.headers as Record<string, string>)['User-Agent']);
      const u = new URL(url);
      assert.equal(u.hostname, 'query1.finance.yahoo.com');
      assert.equal(u.pathname, '/v8/finance/chart/DX-Y.NYB');
      assert.equal(u.searchParams.get('interval'), '1d');
      return json(yahooPayload([100, 200, null, 300, 400], [1, null, 3, 'NaN', 5]));
    };
    const bars = await createYahooProvider({ fetchImpl }).fetchBars({
      symbol: 'DX-Y.NYB',
      fromMs: 0,
      toMs: 500_000,
      interval: '1d',
    });
    assert.match(ua, /^Mozilla\/5\.0/);
    assert.deepEqual(bars, { t: [100_000, 400_000], c: [1, 5] });
  });

  it('Yahoo: percent-encodes futures symbols that contain =', async () => {
    const { urls, fetchImpl } = recordingFetch((u) => {
      assert.equal(u.pathname, '/v8/finance/chart/BZ%3DF');
      return json(yahooPayload([100, 200], [70, 71]));
    });
    const bars = await createYahooProvider({ fetchImpl }).fetchBars({
      symbol: 'BZ=F',
      fromMs: 0,
      toMs: 500_000,
      interval: '1d',
    });
    assert.equal(urls.length, 1);
    assert.deepEqual(bars, { t: [100_000, 200_000], c: [70, 71] });
  });

  it('Yahoo: 6h requests fetch 60m bars and bucket them', async () => {
    const { urls, fetchImpl } = recordingFetch(() =>
      json(yahooPayload([0, 3600, 7200, 21600], [1, 2, 3, 4]))
    );
    const bars = await createYahooProvider({ fetchImpl }).fetchBars({
      symbol: 'SPY',
      fromMs: 0,
      toMs: D,
      interval: '6h',
    });
    assert.equal(urls[0]!.searchParams.get('interval'), '60m');
    assert.deepEqual(bars, { t: [7_200_000, 21_600_000], c: [3, 4] });
  });

  it('Yahoo: maps 429, 5xx, HTML challenge, bad JSON, chart errors and network failures to typed errors', async () => {
    const req = { symbol: 'SPY', fromMs: 0, toMs: D, interval: '1h' as const };
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => new Response('slow down', { status: 429 }), 'rate_limited'],
      [() => new Response('oops', { status: 500 }), 'upstream_error'],
      [() => new Response('oops', { status: 503 }), 'upstream_error'],
      [() => new Response('nope', { status: 404 }), 'upstream_error'],
      [
        () =>
          new Response('<!doctype html><html>consent</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        'html_challenge',
      ],
      [
        () => new Response('  <html><body>challenge</body></html>', { status: 200 }),
        'html_challenge',
      ],
      [() => new Response('{not json', { status: 200 }), 'invalid_response'],
      [
        () =>
          json({
            chart: { result: null, error: { code: 'Not Found', description: 'No data found' } },
          }),
        'no_data',
      ],
      [() => json({ chart: { result: null, error: { code: 'Not Found' } } }), 'no_data'],
      [() => json({ chart: { result: [] } }), 'invalid_response'],
      [() => Promise.reject(new Error('ECONNRESET')), 'network_error'],
      [() => Promise.reject('boom'), 'network_error'],
    ];
    for (const [respond, code] of cases) {
      const p = createYahooProvider({ fetchImpl: async () => respond() });
      await assert.rejects(p.fetchBars(req), (err: unknown) => {
        assert.ok(err instanceof PriceProviderError);
        assert.equal(err.code, code);
        assert.equal(err.provider, 'yahoo');
        return true;
      });
    }
    const status = await createYahooProvider({
      fetchImpl: async () => new Response('x', { status: 429 }),
    })
      .fetchBars(req)
      .catch((e: PriceProviderError) => e.status);
    assert.equal(status, 429);
  });

  it('Yahoo: tolerates a result without timestamps', async () => {
    const p = createYahooProvider({
      fetchImpl: async () => json({ chart: { result: [{ indicators: {} }] } }),
    });
    assert.deepEqual(await p.fetchBars({ symbol: 'SPY', fromMs: 0, toMs: D, interval: '1h' }), {
      t: [],
      c: [],
    });
  });

  it('surfaces body read failures as network errors', async () => {
    const broken = {
      status: 200,
      ok: true,
      headers: new Headers(),
      text: () => Promise.reject(new Error('reset')),
    };
    const p = createYahooProvider({ fetchImpl: async () => broken as unknown as Response });
    await assert.rejects(p.fetchBars({ symbol: 'SPY', fromMs: 0, toMs: D, interval: '1h' }), {
      code: 'network_error',
    });
    const p2 = createYahooProvider({
      fetchImpl: async () =>
        ({ ...broken, text: () => Promise.reject('x') }) as unknown as Response,
    });
    await assert.rejects(p2.fetchBars({ symbol: 'SPY', fromMs: 0, toMs: D, interval: '1h' }), {
      code: 'network_error',
    });
  });

  it('FRED: parses DGS10 CSV, skipping "." and blank values, and filters to the range', async () => {
    const csv =
      'observation_date,DGS10\n2026-12-01,4.20\n2026-12-02,.\n2026-12-03,\n2026-12-04,4.31\nbad\n\n2026-12-09,4.40\n';
    assert.deepEqual(parseFredCsv(csv).c, [4.2, 4.31, 4.4]);
    const { urls, fetchImpl } = recordingFetch(
      () => new Response(csv, { status: 200, headers: { 'content-type': 'text/csv' } })
    );
    const p = createFredProvider({ fetchImpl });
    const bars = await p.fetchBars({
      symbol: 'DGS10',
      fromMs: Date.parse('2026-12-02T00:00:00Z'),
      toMs: Date.parse('2026-12-08T00:00:00Z'),
      interval: '1h',
    });
    assert.equal(urls[0]!.searchParams.get('id'), 'DGS10');
    assert.deepEqual(bars, { t: [Date.parse('2026-12-04T21:00:00Z')], c: [4.31] });
    assert.equal(
      p.describe({ symbol: 'DGS10', fromMs: 0, toMs: 1, interval: '1d' }),
      'FRED DGS10 (daily)'
    );
  });

  it('FRED: rejects unexpected bodies', async () => {
    const p = createFredProvider({ fetchImpl: async () => new Response('12345', { status: 200 }) });
    await assert.rejects(p.fetchBars({ symbol: 'DGS10', fromMs: 0, toMs: D, interval: '1d' }), {
      code: 'invalid_response',
    });
  });

  it('creates default providers for every provider id', () => {
    assert.deepEqual(Object.keys(createDefaultProviders()).sort(), [
      'coinbase',
      'fred',
      'hyperliquid',
      'yahoo',
    ]);
  });

  it('Hyperliquid: POSTs candleSnapshot for xyz:CL and maps close plus volume', async () => {
    const bodies: unknown[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      assert.equal(url, 'https://api.hyperliquid.xyz/info');
      assert.equal(init?.method, 'POST');
      assert.equal((init?.headers as Record<string, string>)['Content-Type'], 'application/json');
      bodies.push(JSON.parse(String(init?.body)));
      return json([
        {
          t: 200_000,
          T: 286_399_999,
          s: 'xyz:CL',
          i: '1d',
          o: '78.5',
          c: '77.3',
          h: '78.7',
          l: '76.2',
          v: '627568.39',
          n: 12,
        },
        {
          t: 100_000,
          T: 186_399_999,
          s: 'xyz:CL',
          i: '1d',
          o: '77.0',
          c: '78.5',
          h: '79.0',
          l: '76.8',
          v: '1000',
          n: 8,
        },
        { t: 150_000, c: null, v: '1' },
        { t: 160_000, c: 'NaN' },
        'garbage',
      ]);
    };
    const p = createHyperliquidProvider({ fetchImpl });
    const bars = await p.fetchBars({
      symbol: 'xyz:CL',
      fromMs: 50_000,
      toMs: 250_000,
      interval: '1d',
    });
    assert.deepEqual(bodies, [
      {
        type: 'candleSnapshot',
        req: { coin: 'xyz:CL', interval: '1d', startTime: 50_000, endTime: 250_000 },
      },
    ]);
    assert.deepEqual(bars, { t: [100_000, 200_000], c: [78.5, 77.3], v: [1000, 627568.39] });
    assert.equal(
      p.describe({ symbol: 'xyz:CL', fromMs: 0, toMs: 1, interval: '1h' }),
      'Hyperliquid xyz:CL 1h candles'
    );
  });

  it('Hyperliquid: uppercase XYZ:CL still posts the coin as xyz:CL', async () => {
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { req: { coin: string } };
      assert.equal(body.req.coin, 'xyz:CL');
      return json([{ t: 100_000, c: '80.1', v: '12' }]);
    };
    const bars = await createHyperliquidProvider({ fetchImpl }).fetchBars({
      symbol: 'XYZ:CL',
      fromMs: 0,
      toMs: 200_000,
      interval: '1d',
    });
    assert.deepEqual(bars, { t: [100_000], c: [80.1], v: [12] });
  });

  it('Hyperliquid: hourly requests use interval 1h and omit volume when absent', async () => {
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { req: { interval: string; coin: string } };
      assert.equal(body.req.interval, '1h');
      assert.equal(body.req.coin, 'xyz:CL');
      return json([{ t: 3_600_000, c: '80.1' }]);
    };
    const bars = await createHyperliquidProvider({ fetchImpl }).fetchBars({
      symbol: 'xyz:CL',
      fromMs: 0,
      toMs: 7_200_000,
      interval: '1h',
    });
    assert.deepEqual(bars, { t: [3_600_000], c: [80.1] });
  });

  it('Hyperliquid: 6h requests fetch 1h bars and bucket them', async () => {
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { req: { interval: string } };
      assert.equal(body.req.interval, '1h');
      return json([
        { t: 0, c: '1', v: '10' },
        { t: H, c: '2', v: '15' },
        { t: 7 * H, c: '3', v: '7' },
      ]);
    };
    const bars = await createHyperliquidProvider({ fetchImpl }).fetchBars({
      symbol: 'xyz:CL',
      fromMs: 0,
      toMs: D,
      interval: '6h',
    });
    assert.deepEqual(bars, { t: [H, 7 * H], c: [2, 3], v: [25, 7] });
  });

  it('Hyperliquid: maps 429, 5xx, HTML, bad JSON, null body and network failures to typed errors', async () => {
    const req = { symbol: 'xyz:CL', fromMs: 0, toMs: D, interval: '1h' as const };
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => new Response('slow down', { status: 429 }), 'rate_limited'],
      [() => new Response('null', { status: 500 }), 'upstream_error'],
      [() => new Response('oops', { status: 503 }), 'upstream_error'],
      [
        () =>
          new Response('<!doctype html><html>blocked</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        'html_challenge',
      ],
      [() => new Response('{not json', { status: 200 }), 'invalid_response'],
      [() => json(null), 'invalid_response'],
      [() => json({ error: 'bad' }), 'invalid_response'],
      [() => Promise.reject(new Error('ECONNRESET')), 'network_error'],
    ];
    for (const [respond, code] of cases) {
      const p = createHyperliquidProvider({ fetchImpl: async () => respond() });
      await assert.rejects(p.fetchBars(req), (err: unknown) => {
        assert.ok(err instanceof PriceProviderError);
        assert.equal(err.code, code);
        assert.equal(err.provider, 'hyperliquid');
        return true;
      });
    }
  });
});

describe('MultiTickerPriceService', () => {
  function setup(
    yahooImpl: (req: PriceFetchRequest) => Promise<PriceBars>,
    fredImpl?: (req: PriceFetchRequest) => Promise<PriceBars>
  ) {
    let now = NOW;
    const yahoo = new MockProvider('yahoo', yahooImpl);
    const fred = new MockProvider('fred', fredImpl ?? (async () => ({ t: [], c: [] })));
    const coinbase = new MockProvider('coinbase', async (req) => ({
      t: [req.fromMs, req.toMs - H],
      c: [100, 110],
    }));
    const service = new MultiTickerPriceService({
      providers: { yahoo, fred, coinbase },
      now: () => now,
    });
    return { service, yahoo, fred, coinbase, advance: (ms: number) => (now += ms) };
  }
  const from = NOW - 3 * D;
  const bars = async (req: PriceFetchRequest) => ({
    t: [req.fromMs, from + H, NOW - H],
    c: [500, 501, 502],
  });

  it('serves fresh data, then the cache, then refetches after the TTL', async () => {
    const { service, yahoo, advance } = setup(bars);
    const a = await service.getSeries(def('SPY'), from, NOW, '1h');
    assert.equal(a.stale, false);
    assert.equal(a.source, 'mock yahoo SPY');
    assert.equal(a.fetchedAt, new Date(NOW).toISOString());
    assert.ok(a.t[0]! < from, 'includes a carry-forward lookback bar before from');
    await service.getSeries(def('SPY'), from + 1000, NOW, '1h');
    assert.equal(yahoo.calls.length, 1);
    assert.equal(service.cacheSize, 1);
    advance(OFF_HOURS_TTL_MS + 1); // Saturday: off-hours TTL
    await service.getSeries(def('SPY'), from, NOW, '1h');
    assert.equal(yahoo.calls.length, 2);
  });

  for (const [label, err] of [
    ['429', new PriceProviderError('yahoo', 'rate_limited', 'HTTP 429', 429)],
    ['500', new PriceProviderError('yahoo', 'upstream_error', 'HTTP 500', 500)],
    ['HTML challenge', new PriceProviderError('yahoo', 'html_challenge', '<!doctype html>')],
  ] as const) {
    it('falls back to the 24h stale cache on Yahoo ' + label, async () => {
      let fail = false;
      const { service, advance } = setup(async (req) => {
        if (fail) throw err;
        return bars(req);
      });
      const fresh = await service.getSeries(def('NVDA'), from, NOW, '1h');
      fail = true;
      advance(OFF_HOURS_TTL_MS + 1);
      const stale = await service.getSeries(def('NVDA'), from, NOW, '1h');
      assert.equal(stale.stale, true);
      assert.deepEqual(stale.c, fresh.c);
      assert.equal(stale.fetchedAt, fresh.fetchedAt);
      advance(STALE_MAX_AGE_MS); // now older than 24h -> evicted, error surfaces
      await assert.rejects(service.getSeries(def('NVDA'), from, NOW, '1h'), { code: err.code });
    });
  }

  it('uses the FRED CSV fallback for ^TNX when Yahoo fails', async () => {
    const { service, fred } = setup(
      async () => {
        throw new PriceProviderError('yahoo', 'rate_limited', 'HTTP 429', 429);
      },
      async () => ({ t: [NOW - 2 * D], c: [4.3] })
    );
    const s = await service.getSeries(def('^TNX'), from, NOW, '1h');
    assert.equal(fred.calls[0]!.symbol, 'DGS10');
    assert.equal(s.source, 'mock fred DGS10');
    assert.equal(s.interval, '1d'); // FRED DGS10 is daily, so the series reports 1d
    assert.deepEqual(s.c, [4.3]);
    assert.equal(s.normalize, 'delta');
    assert.equal(s.stale, false);
  });

  it('reports the primary error when Yahoo and FRED both fail with no cache', async () => {
    const { service } = setup(
      async () => {
        throw new PriceProviderError('yahoo', 'html_challenge', 'challenge');
      },
      async () => {
        throw new PriceProviderError('fred', 'upstream_error', 'HTTP 503', 503);
      }
    );
    await assert.rejects(service.getSeries(def('^TNX'), from, NOW, '1d'), {
      code: 'html_challenge',
    });
  });

  it('single-flights concurrent requests for the same key', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { service, yahoo } = setup(async (req) => {
      await gate;
      return bars(req);
    });
    const p = Promise.all([1, 2, 3].map(() => service.getSeries(def('QQQ'), from, NOW, '1h')));
    release();
    const results = await p;
    assert.equal(yahoo.calls.length, 1);
    assert.ok(results.every((r) => r.c.length === results[0]!.c.length));
  });

  it('getMany reports per-ticker errors and keeps successful series', async () => {
    const { service } = setup(async (req) => {
      if (req.symbol === 'TSLA') throw new Error('socket hang up');
      if (req.symbol === 'MSFT') throw new PriceSeriesUnavailableError('no_data', 'none');
      if (req.symbol === 'NET') throw 'weird';
      return bars(req);
    });
    const r = await service.getMany(
      [def('BTC-USD'), def('SPY'), def('TSLA'), def('MSFT'), def('NET')],
      from,
      NOW,
      'auto'
    );
    assert.equal(r.interval, 'auto');
    assert.equal(r.generatedAt, new Date(NOW).toISOString());
    assert.deepEqual(
      r.series.map((s) => [s.ticker, s.interval]),
      [
        ['BTC-USD', '1h'],
        ['SPY', '1h'],
      ]
    );
    assert.deepEqual(
      r.errors.map((e) => [e.ticker, e.code]),
      [
        ['TSLA', 'upstream_error'],
        ['MSFT', 'no_data'],
        ['NET', 'upstream_error'],
      ]
    );
    assert.equal(r.errors[2]!.message, 'weird');
  });

  it('returns an empty series for a window entirely in the future without calling upstream', async () => {
    const { service, yahoo } = setup(bars);
    const s = await service.getSeries(def('GLD'), NOW + 10 * D, NOW + 20 * D, '1d');
    assert.deepEqual(s.t, []);
    assert.equal(yahoo.calls.length, 0);
  });

  it('evicts the oldest entries beyond maxEntries', async () => {
    const yahoo = new MockProvider('yahoo', bars);
    const service = new MultiTickerPriceService({
      providers: { yahoo },
      now: () => NOW,
      maxEntries: 2,
    });
    for (const t of ['SPY', 'QQQ', 'GLD']) await service.getSeries(def(t), from, NOW, '1d');
    assert.equal(service.cacheSize, 2);
    service.clearCache();
    assert.equal(service.cacheSize, 0);
  });

  it('exposes a shared default service', () => {
    assert.equal(getDefaultPriceService(), getDefaultPriceService());
  });
});

describe('interval, TTL and query helpers', () => {
  it('resolves auto intervals by span and session', () => {
    assert.equal(resolveInterval('6h', def('SPY'), D), '6h');
    assert.equal(resolveInterval('auto', def('SPY'), 30 * D), '1h');
    assert.equal(resolveInterval('auto', def('SPY'), 200 * D), '1d');
    assert.equal(resolveInterval('auto', def('BTC-USD'), 200 * D), '6h');
    assert.equal(resolveInterval('auto', def('BTC-USD'), 800 * D), '1d');
  });

  it('detects US market hours in New York time (EST and EDT)', () => {
    assert.equal(isUsMarketHours(Date.parse('2026-12-11T15:00:00Z')), true); // Fri 10:00 EST
    assert.equal(isUsMarketHours(Date.parse('2026-12-11T14:00:00Z')), false); // 09:00 EST
    assert.equal(isUsMarketHours(Date.parse('2026-12-11T21:30:00Z')), false); // 16:30 EST
    assert.equal(isUsMarketHours(Date.parse('2026-12-12T16:00:00Z')), false); // Saturday
    assert.equal(isUsMarketHours(Date.parse('2026-07-07T13:45:00Z')), true); // 09:45 EDT
  });

  it('detects CME Globex / ICE futures hours in New York time', () => {
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-13T22:00:00Z')), false); // Sun 17:00 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-13T23:00:00Z')), true); // Sun 18:00 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-11T21:30:00Z')), true); // Fri 16:30 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-11T22:00:00Z')), false); // Fri 17:00 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-12T16:00:00Z')), false); // Saturday
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-10T22:30:00Z')), false); // Thu 17:30 EST daily break
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-10T15:00:00Z')), true); // Thu 10:00 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-12-10T23:00:00Z')), true); // Thu 18:00 EST
    assert.equal(isFuturesSessionOpen(Date.parse('2026-07-07T21:30:00Z')), false); // Tue 17:30 EDT daily break
    assert.equal(isFuturesSessionOpen(Date.parse('2026-07-07T22:00:00Z')), true); // Tue 18:00 EDT
  });

  it('picks TTLs: 5 min crypto, 15 min equities in hours, 6 h otherwise', () => {
    const open = Date.parse('2026-12-11T15:00:00Z');
    assert.equal(cacheTtlMs(def('BTC-USD'), '1h', open), CRYPTO_TTL_MS);
    assert.equal(cacheTtlMs(def('BTC-USD'), '1h', open, open - 10 * D), OFF_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('SPY'), '1h', open), EQUITY_MARKET_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('SPY'), '1d', open), OFF_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('SPY'), '1h', NOW), OFF_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('SPY'), '1h', open, open - 3 * D), OFF_HOURS_TTL_MS);
    const overnight = Date.parse('2026-12-10T23:30:00Z'); // Thu 18:30 EST, futures open, cash closed
    assert.equal(cacheTtlMs(def('BZ=F'), '1h', overnight), EQUITY_MARKET_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('BZ=F'), '1h', Date.parse('2026-12-12T16:00:00Z')), OFF_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('CL=F'), '1d', overnight), OFF_HOURS_TTL_MS);
    assert.equal(cacheTtlMs(def('BZ=F'), '1h', overnight, overnight - 3 * D), OFF_HOURS_TTL_MS);
  });

  it('buckets cache keys by interval', () => {
    assert.equal(cacheKey('SPY', '1h', 0, H + 1), 'SPY|1h|0|2');
    assert.equal(cacheKey('SPY', '1h', 10, 20), cacheKey('SPY', '1h', 30, 40));
    assert.equal(cacheKey('BZ=F', '1h', 0, H + 1), 'BZ=F|1h|0|2');
    assert.equal(cacheKey('BZ=F', '1h', 10, 20), cacheKey('BZ=F', '1h', 30, 40));
  });

  it('validates /api/market/prices queries', () => {
    const q = (s: string) => parsePricesQuery(new URLSearchParams(s), NOW);
    const ok = q('tickers=btc-usd,SPY');
    assert.ok(ok.ok);
    assert.equal(ok.query.toMs, NOW);
    assert.equal(ok.query.fromMs, NOW - 30 * D);
    assert.equal(ok.query.interval, 'auto');
    const epoch = q('tickers=SPY&from=1000&to=2000&interval=1d');
    assert.ok(epoch.ok && epoch.query.fromMs === 1000 && epoch.query.interval === '1d');
    const hubg = parsePricesQuery(new URLSearchParams('tickers=HUBG'), NOW, new Set(['HUBG']));
    assert.ok(hubg.ok);
    assert.equal(hubg.query.tickers[0]?.ticker, 'HUBG');
    assert.equal(hubg.query.tickers[0]?.provider, 'yahoo');
    const brent = q('tickers=BZ=F');
    assert.ok(brent.ok);
    assert.equal(brent.query.tickers[0]?.ticker, 'BZ=F');
    const encoded = parsePricesQuery(new URLSearchParams('tickers=BZ%3DF'), NOW);
    assert.ok(encoded.ok);
    assert.equal(encoded.query.tickers[0]?.ticker, 'BZ=F');
    const wti = q('tickers=cl=f');
    assert.ok(wti.ok);
    assert.equal(wti.query.tickers[0]?.ticker, 'CL=F');
    const mixed = parsePricesQuery(
      new URLSearchParams('tickers=BTC-USD,XYZ:CL,DOGE-USD'),
      NOW,
      new Set(['xyz:CL'])
    );
    assert.ok(mixed.ok);
    assert.deepEqual(
      mixed.query.tickers.map((item) => item.ticker),
      ['BTC-USD', 'xyz:CL']
    );
    assert.deepEqual(mixed.query.skipped, ['DOGE-USD']);
    const mixedLower = parsePricesQuery(
      new URLSearchParams('tickers=BTC-USD,xyz:CL,doge-usd'),
      NOW,
      new Set(['XYZ:CL'])
    );
    assert.ok(mixedLower.ok);
    assert.deepEqual(
      mixedLower.query.tickers.map((item) => item.ticker),
      ['BTC-USD', 'xyz:CL']
    );
    assert.deepEqual(mixedLower.query.skipped, ['doge-usd']);
    const onlyUnknown = q('tickers=DOGE-USD');
    assert.equal(onlyUnknown.ok, false);
    const gold = parsePricesQuery(new URLSearchParams('tickers=GC=F'), NOW, new Set(['GC=F']));
    assert.ok(gold.ok);
    assert.equal(gold.query.tickers[0]?.session, 'futures-24x5');
    const wtiPerp = q('tickers=xyz:CL');
    assert.ok(wtiPerp.ok);
    assert.equal(wtiPerp.query.tickers[0]?.ticker, 'xyz:CL');
    assert.equal(wtiPerp.query.tickers[0]?.provider, 'hyperliquid');
    const encodedHip3 = parsePricesQuery(new URLSearchParams('tickers=xyz%3ACL'), NOW);
    assert.ok(encodedHip3.ok);
    assert.equal(encodedHip3.query.tickers[0]?.ticker, 'xyz:CL');
    const mixedHip3 = q('tickers=XYZ:CL');
    assert.ok(mixedHip3.ok);
    assert.equal(mixedHip3.query.tickers[0]?.ticker, 'xyz:CL');
    const eventGold = parsePricesQuery(
      new URLSearchParams('tickers=xyz:GOLD'),
      NOW,
      new Set(['xyz:GOLD'])
    );
    assert.ok(eventGold.ok);
    assert.equal(eventGold.query.tickers[0]?.provider, 'hyperliquid');
    for (const bad of [
      'tickers=AAPL',
      'tickers=BZ=FF',
      'tickers=BZ=F;DROP',
      'tickers=xyz:GOLD',
      'tickers=xyz:CL;DROP',
      'tickers=',
      '',
      'tickers=SPY&interval=5m',
      'tickers=SPY&from=nope',
      'tickers=SPY&to=nope',
      'tickers=SPY&from=2026-12-10&to=2026-12-01',
      'tickers=SPY&from=2026-12-10&to=2026-12-10',
      'tickers=SPY&from=2000-01-01&to=2026-12-01',
      'tickers=SPY&from=2023-01-01&to=2026-12-01&interval=1h',
    ]) {
      assert.equal(q(bad).ok, false, bad);
    }
    const many = Array.from({ length: 16 }, () => 'SPY').join(',');
    assert.ok(q('tickers=' + many).ok, 'duplicates collapse');
  });
});

describe('Yahoo 730-day intraday lookback (counted back from now)', () => {
  const oldFrom = NOW - 900 * D;
  const oldTo = oldFrom + 30 * D;

  it('resolves auto to 1d for Yahoo tickers when the window is >2 years before now, but not for crypto', () => {
    assert.equal(resolveInterval('auto', def('SPY'), 30 * D, oldFrom, NOW), '1d');
    assert.equal(resolveInterval('auto', def('^TNX'), 30 * D, oldFrom, NOW), '1d');
    assert.equal(resolveInterval('auto', def('BTC-USD'), 30 * D, oldFrom, NOW), '1h');
    assert.equal(resolveInterval('auto', def('SPY'), 30 * D, NOW - 30 * D, NOW), '1h');
    // Look-back counts: a window starting just inside 729 days can still fetch older hourly bars.
    assert.equal(exceedsYahooIntradayLookback(def('SPY'), NOW - 726 * D, '1h', NOW), true);
    assert.equal(exceedsYahooIntradayLookback(def('SPY'), NOW - 700 * D, '6h', NOW), false);
    assert.equal(exceedsYahooIntradayLookback(def('SPY'), oldFrom, '1d', NOW), false);
  });

  it('getMany serves a historical 30-day window with daily Yahoo bars and hourly crypto', async () => {
    const yahoo = new MockProvider('yahoo', async (req) => {
      assert.equal(req.interval, '1d');
      return { t: [oldFrom, oldFrom + D], c: [400, 404] };
    });
    const coinbase = new MockProvider('coinbase', async () => ({ t: [oldFrom], c: [20000] }));
    const service = new MultiTickerPriceService({ providers: { yahoo, coinbase }, now: () => NOW });
    const r = await service.getMany([def('SPY'), def('BTC-USD')], oldFrom, oldTo, 'auto');
    assert.deepEqual(r.errors, []);
    assert.deepEqual(
      r.series.map((x) => [x.ticker, x.interval]),
      [
        ['SPY', '1d'],
        ['BTC-USD', '1h'],
      ]
    );
  });

  it('rejects explicit 1h/6h for old Yahoo windows with a clear 400 message, including mixed requests', () => {
    const q = (x: string) => parsePricesQuery(new URLSearchParams(x), NOW);
    const range = '&from=' + oldFrom + '&to=' + oldTo;
    for (const iv of ['1h', '6h']) {
      const bad = q('tickers=SPY,^VIX' + range + '&interval=' + iv);
      assert.equal(bad.ok, false);
      assert.match(
        (bad as { error: string }).error,
        /Yahoo Finance only serves hourly bars for roughly the last 730 days/
      );
      assert.match((bad as { error: string }).error, /SPY, \^VIX/);
    }
    const mixed = q('tickers=BTC-USD,SPY' + range + '&interval=1h');
    assert.equal(mixed.ok, false);
    assert.match((mixed as { error: string }).error, /request the crypto tickers separately/);
    assert.ok(
      q('tickers=BTC-USD' + range + '&interval=1h').ok,
      'old crypto hourly windows are fine'
    );
    assert.ok(q('tickers=SPY' + range + '&interval=1d').ok);
    assert.ok(q('tickers=SPY' + range).ok, 'auto is allowed and falls back to 1d');
    assert.ok(q('tickers=SPY&interval=1h').ok, 'recent explicit 1h is fine');
  });

  it('caps explicit 1h ranges at 180 days to bound Coinbase chunk fetches', () => {
    const q = (x: string) => parsePricesQuery(new URLSearchParams(x), NOW);
    const long = q('tickers=BTC-USD&from=' + (NOW - 200 * D) + '&to=' + NOW + '&interval=1h');
    assert.equal(long.ok, false);
    assert.match((long as { error: string }).error, /up to 180 days/);
    assert.ok(q('tickers=BTC-USD&from=' + (NOW - 170 * D) + '&to=' + NOW + '&interval=1h').ok);
    assert.ok(q('tickers=BTC-USD&from=' + (NOW - 200 * D) + '&to=' + NOW + '&interval=6h').ok);
  });
});
