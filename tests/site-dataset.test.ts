/**
 * The public dataset read is v3 only. Fixture CSVs load through the #96 loader
 * into in-memory DuckDB. A failed v3 read is 503 and does not fall back to JSON.
 * GET /api/v2/movers is gone.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDbStore as DuckDbStoreHandle, DuckDbStoreConfig, InstanceLike } from '../server/duckdb-store.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-site-dataset-'));
process.env.NODE_ENV = 'test';
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
delete process.env.MMT_READ_V3;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { DuckDbStore } = await import('../server/duckdb-store.js');
const { marketGraphStore } = await import('../server/market-graph-store.js');
const {
  applyBtcCurve,
  clearLiveBtcCurveCache,
  liveBtcCurvePoints,
  mergeBarsFinestFirst,
  readSiteDataset,
  readV3SiteDataset,
  SiteDatasetError,
} = await import('../server/site-dataset.js');
const { applyV3Schema, loadV3Sheet } = await import('../server/v3-sheet-loader.js');
const { createAskHttpServer } = await import('../server/index.js');

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const stores: DuckDbStoreHandle[] = [];
const instances: DuckDBInstance[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  delete process.env.MMT_READ_V3;
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(stores.splice(0).map((store) => store.close()));
  for (const instance of instances.splice(0)) {
    try {
      instance.closeSync();
    } catch {
      /* store.close() may already have closed the shared instance */
    }
  }
});

const FIXTURE_TABS = {
  actors: [
    'id,name,entity_type,created_by,staging,staging_note,ticker',
    'act-fed,Federal Reserve,regulator,Market Hound,,,',
    'act-staged,Hidden desk,organisation,Market Hound,review,hold actor,',
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,potential_impact,perceived_impact_pathway,who_benefits,is_commentary,created_by,staging,staging_note',
    'm-move,2026-12-01T10:00:00Z,Linked drop,A linked BTC drop,announcement,low,ETF desks sold,short sellers,false,Market Hound,,mover note',
    'm-staged,2026-12-06T10:00:00Z,Hidden mover,Staged body,announcement,high,,,false,Market Hound,review,hold mover',
  ].join('\n'),
  event_groups: [
    'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note',
    'g-live,December macro,Macro week,theme,2026-12-01T00:00:00Z,2026-12-07T00:00:00Z,Market Hound,,',
  ].join('\n'),
  price_move: [
    'id,ticker,start_at,end_at,price_delta_pct,bounce_back,created_by,staging,staging_note',
    'pm-live,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,-6.2,partial,Market Hound,,',
  ].join('\n'),
  verified: [
    'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note',
    'ver-new,m-move,90,confirmed,Latest check,Latest details,Market Hound,2026-12-02T12:00:00Z,Market Hound,,',
  ].join('\n'),
  links: [
    'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note',
    'e-move,pm-live,price_move,m-move,mover,triggered_by,,Market Hound,,',
    'e-fed,m-move,mover,act-fed,actor,involves,negative,Market Hound,,',
    'e-group,m-move,mover,g-live,event_group,member_of,,Market Hound,,',
  ].join('\n'),
  sources: [
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,staging,staging_note',
    'src-live,m-move,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,,',
  ].join('\n'),
};

async function loadFixtureStore(barInterval: '1h' | '1d' = '1h'): Promise<DuckDbStoreHandle> {
  const instance = await DuckDBInstance.create(':memory:');
  instances.push(instance);
  const setup = await instance.connect();
  await applyV3Schema(setup);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  setup.closeSync();
  assert.equal(loaded.success, true, loaded.errors.map((error) => error.message).join(' | '));

  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  stores.push(store);
  assert.equal(await store.ready(), true);

  const moverMs = Date.parse('2026-12-01T10:00:00.000Z');
  const hour = 3_600_000;
  const daily = barInterval === '1d';
  await store.upsertBars(
    'BTC-USD',
    barInterval,
    {
      t: daily ? [moverMs - 24 * hour, moverMs, moverMs + 24 * hour] : [moverMs, moverMs + hour, moverMs + 24 * hour],
      c: daily ? [99_000, 100_000, 98_000] : [100_000, 101_000, 98_000],
    },
    'fixture',
    moverMs
  );
  return store;
}

async function listen(store: DuckDbStoreHandle): Promise<string> {
  const server = createAskHttpServer({ dbStore: store });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

describe('BTC curve', () => {
  const candles = Array.from({ length: 21 }, (_, index) => ({
    date: '2026-12-01',
    timestampMs: Date.parse('2026-12-01T00:00:00.000Z') + index * 3_600_000,
    btc: 90_000 + index,
  }));

  afterEach(() => {
    clearLiveBtcCurveCache();
  });

  it('keeps an event quote and fills the curve from Coinbase candles', () => {
    const dataset = {
      version: 18,
      updatedAt: '2026-12-10T00:00:00.000Z',
      events: [],
      edges: [],
      entityProfiles: [],
      entityRelations: [],
      prices: [{ date: '2026-12-01', timestampMs: candles[0]!.timestampMs, btc: 100_000, eventId: 'm-move' }],
      sync: {
        sourceName: 'v3',
        feedUrl: null,
        autoRefreshMinutes: 0,
        lastSyncedAt: null,
        lastSyncStatus: 'idle' as const,
      },
    };
    const blended = applyBtcCurve(dataset, candles);
    assert.equal(blended.prices.length, 21);
    assert.equal(blended.prices[0]?.btc, 100_000);
    assert.equal(blended.prices[0]?.eventId, 'm-move');
    assert.equal(applyBtcCurve(dataset, candles.slice(0, 5)), dataset);

    const earlyMs = Date.parse('2026-11-01T12:00:00.000Z');
    const curve = Array.from({ length: 21 }, (_, index) => ({
      date: '2026-11-01',
      timestampMs: Date.parse('2026-11-01T00:00:00.000Z') + index * 6 * 3_600_000,
      btc: 80_000 + index,
    }));
    const priced = applyBtcCurve(
      {
        ...dataset,
        events: [
          {
            id: 'm-early',
            timestampMs: earlyMs,
            date: '2026-11-01',
            btcPriceAtTime: null,
          },
          {
            id: 'm-later',
            timestampMs: curve[20]!.timestampMs + 86_400_000,
            date: '2026-11-08',
            btcPriceAtTime: null,
          },
          {
            id: 'm-kept',
            timestampMs: curve[0]!.timestampMs,
            date: '2026-11-01',
            btcPriceAtTime: 100_000,
          },
        ],
        prices: [{ date: '2026-11-01', timestampMs: curve[0]!.timestampMs, btc: 100_000, eventId: 'm-kept' }],
      } as unknown as MarketGraphDataset,
      curve
    );
    assert.equal(priced.events.find((event) => event.id === 'm-early')?.btcPriceAtTime, 80_002);
    assert.equal(priced.events.find((event) => event.id === 'm-later')?.btcPriceAtTime, null);
    assert.equal(priced.events.find((event) => event.id === 'm-kept')?.btcPriceAtTime, 100_000);
    assert.equal(priced.prices.some((point) => point.eventId === 'm-later'), false);
    assert.equal(priced.prices.find((point) => point.eventId === 'm-early')?.btc, 80_002);
  });

  it('uses a fresh fetch, then the cache, and remembers the series for 30 minutes', async () => {
    let fetches = 0;
    const fetchCandles = async () => {
      fetches += 1;
      return candles;
    };
    const first = await liveBtcCurvePoints(1_000, fetchCandles, () => []);
    const second = await liveBtcCurvePoints(1_000 + 60_000, fetchCandles, () => []);
    assert.equal(fetches, 1);
    assert.equal(first.length, 21);
    assert.equal(second.length, 21);

    clearLiveBtcCurveCache();
    const cached = await liveBtcCurvePoints(
      2_000,
      async () => {
        throw new Error('coinbase down');
      },
      () => candles
    );
    assert.equal(cached.length, 21);

    clearLiveBtcCurveCache();
    const none = await liveBtcCurvePoints(
      3_000,
      async () => [],
      () => []
    );
    assert.equal(none.length, 0);
  });
});

describe('v3 site dataset', () => {
  it('serves live v3 rows and ignores the retired flag', async () => {
    const store = await loadFixtureStore();
    assert.equal((await store.getAllPublicMovers()).some((mover) => mover.id === 'm-staged'), false);

    delete process.env.MMT_READ_V3;
    const mapped = await readSiteDataset({ store, nowMs: Date.parse('2026-12-10T00:00:00.000Z') });
    assert.deepEqual(
      mapped.events.map((event) => event.id),
      ['m-move']
    );
    assert.equal(mapped.events[0]?.btcMove1hPct, 1);
    assert.equal(mapped.events[0]?.status, 'confirmed');
    assert.equal(mapped.events[0]?.createdByName, 'Market Hound');
    assert.equal(mapped.events[0]?.latestVerification?.verifierName, 'Market Hound');
    assert.equal(mapped.events[0]?.latestVerification?.conclusion, 'confirmed');
    assert.equal(mapped.events[0]?.latestVerification?.confidence, 90);
    assert.equal(JSON.stringify(mapped).includes('staging_note'), false);
    assert.equal(JSON.stringify(mapped).includes('hold mover'), false);
    assert.equal(JSON.stringify(mapped).includes('created_by'), false);

    const base = await listen(store);
    const graphRes = await fetch(`${base}/api/market/graph`);
    assert.equal(graphRes.status, 200);
    const graph = (await graphRes.json()) as MarketGraphDataset;
    assert.deepEqual(
      graph.events.map((event) => event.id),
      ['m-move']
    );
    assert.equal(graph.events.length < 100, true);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      marketEventsCount: number;
      datasetSource?: string;
      db?: { connected: boolean };
    };
    assert.equal(health.ok, true);
    assert.equal(health.status, 'ok');
    assert.equal(health.marketEventsCount, 1);
    assert.equal(health.datasetSource, 'v3');
    assert.equal(health.db?.connected, true);

    const headed = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headed.status, 200);
    assert.equal(await headed.text(), '');

    process.env.MMT_READ_V3 = 'false';
    const again = (await (await fetch(`${base}/api/market/graph`)).json()) as MarketGraphDataset;
    assert.equal(again.events[0]?.id, 'm-move');
    assert.equal(again.events.length < marketGraphStore.getDataset().events.length, true);

    const retired = await fetch(`${base}/api/v2/movers`);
    assert.equal(retired.status, 404);
    const retiredBody = await retired.text();
    assert.equal(retiredBody.includes('staging_note'), false);
    assert.equal(retiredBody.includes('m-staged'), false);
    assert.equal(retiredBody.includes('Hidden mover'), false);

    const stream = await fetch(`${base}/api/market/stream`);
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    assert.match(text, /"id":"m-move"/);
    assert.equal(text.includes('Hidden mover'), false);
    await reader.cancel();
  });

  it('keeps daily bars on days without hourly bars, and drops a future bar', async () => {
    const store = await loadFixtureStore('1h');
    const instance = instances[instances.length - 1];
    assert.ok(instance);
    const conn = await instance.connect();
    await conn.run(
      `INSERT INTO movers (id, start_at, short_text, long_text, type, potential_impact, is_commentary, created_by)
       VALUES
         ('m-early', '2026-11-01T10:00:00Z', 'Earlier close', 'Before the hourly bars', 'announcement', 'low', false, 'Market Hound'),
         ('m-later', '2028-01-01T00:00:00Z', 'Later close', 'After the read clock', 'announcement', 'low', false, 'Market Hound')`
    );
    conn.closeSync();
    const day = 24 * 3_600_000;
    const nov1 = Date.parse('2026-11-01T00:00:00.000Z');
    const nov2 = nov1 + day;
    const dec1 = Date.parse('2026-12-01T00:00:00.000Z');
    const future = Date.parse('2028-01-01T00:00:00.000Z');
    await store.upsertBars(
      'BTC-USD',
      '1d',
      { t: [nov1, nov2, dec1, future], c: [80_000, 81_000, 70_000, 99_000] },
      'fixture',
      nov1
    );

    const nowMs = Date.parse('2026-12-10T00:00:00.000Z');
    const mapped = await readSiteDataset({ store, nowMs });
    const byId = new Map(mapped.events.map((event) => [event.id, event]));
    assert.equal(byId.get('m-early')?.btcPriceAtTime, 80_000);
    assert.equal(byId.get('m-move')?.btcPriceAtTime, 100_000);
    assert.equal(byId.get('m-move')?.btcMove1hPct, 1);
    assert.equal(byId.get('m-later')?.btcPriceAtTime, null);
    assert.equal(mapped.prices.some((point) => point.eventId === 'm-later'), false);
    assert.equal(mapped.prices.some((point) => point.btc === 99_000), false);
    assert.equal(mapped.prices.some((point) => point.btc === 70_000), false);

    const hour = 3_600_000;
    const merged = mergeBarsFinestFirst(
      [
        [
          { tsMs: dec1 + hour, close: 3 },
          { tsMs: dec1 + 2 * hour, close: 4 },
        ],
        [{ tsMs: nov2 + 6 * hour, close: 5 }],
        [
          { tsMs: nov1, close: 1 },
          { tsMs: nov2, close: 2 },
          { tsMs: dec1, close: 9 },
          { tsMs: future, close: 8 },
        ],
      ],
      nowMs
    );
    assert.deepEqual(
      merged.map((bar) => bar.close),
      [1, 5, 3, 4]
    );
    assert.equal(merged.length, 4);
  });

  it('prices events from daily bars when hourly bars are absent', async () => {
    const store = await loadFixtureStore('1d');
    const mapped = await readSiteDataset({ store, nowMs: Date.parse('2026-12-10T00:00:00.000Z') });
    assert.equal(mapped.events[0]?.id, 'm-move');
    assert.equal(mapped.events[0]?.btcPriceAtTime, 100_000);
    assert.equal(mapped.events[0]?.btcMove1hPct, null);
    assert.equal(mapped.events[0]?.btcMove24hPct, -2);
    assert.equal(mapped.prices.length, 3);
    assert.deepEqual(
      mapped.prices.map((point) => point.btc),
      [99_000, 100_000, 98_000]
    );
    assert.equal(mapped.prices.find((point) => point.btc === 100_000)?.eventId, 'm-move');
  });

  it('returns 503 when the v3 store cannot be read', async () => {
    const store = new DuckDbStore(memoryConfig, { warn: () => undefined });
    stores.push(store);
    await assert.rejects(() => readV3SiteDataset(store), SiteDatasetError);
    assert.equal((await store.getHealth()).connected, true);

    const base = await listen(store);
    const graph = await fetch(`${base}/api/market/graph`);
    assert.equal(graph.status, 503);
    const body = (await graph.json()) as { error: string };
    assert.equal(body.error, 'v3 dataset unavailable');
    assert.equal(JSON.stringify(body).includes('MOTHERDUCK'), false);

    const stream = await fetch(`${base}/api/market/stream`);
    assert.equal(stream.status, 503);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 503);
    const healthRaw = await healthRes.text();
    assert.equal(healthRaw.includes('MOTHERDUCK'), false);
    const health = JSON.parse(healthRaw) as {
      ok: boolean;
      status: string;
      marketEventsCount: number | null;
      datasetSource?: string;
      datasetError?: string;
      meta?: unknown;
      db?: { connected: boolean };
    };
    assert.equal(health.ok, false);
    assert.equal(health.status, 'degraded');
    assert.equal(health.marketEventsCount, null);
    assert.equal(health.datasetSource, 'v3');
    assert.equal(health.datasetError, 'v3 dataset unavailable');
    assert.equal(health.meta, undefined);
    assert.equal(health.db?.connected, false);
    assert.notEqual(health.marketEventsCount, marketGraphStore.getDataset().events.length);

    const headed = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headed.status, 503);
    assert.equal(await headed.text(), '');
  });

  it('returns 503 when the injected store cannot read v3', async () => {
    const server = createAskHttpServer({
      dbStore: {
        getHealth: async () => ({
          backend: 'duckdb-memory',
          connected: true,
          database: ':memory:',
        }),
      },
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const graph = await fetch(`http://127.0.0.1:${address.port}/api/market/graph`);
    assert.equal(graph.status, 503);
    const healthRes = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(healthRes.status, 503);
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      marketEventsCount: number | null;
      datasetSource?: string;
      db?: { connected: boolean };
    };
    assert.equal(health.ok, false);
    assert.equal(health.status, 'degraded');
    assert.equal(health.marketEventsCount, null);
    assert.equal(health.datasetSource, 'v3');
    assert.equal(health.db?.connected, false);

    const headed = await fetch(`http://127.0.0.1:${address.port}/api/health`, { method: 'HEAD' });
    assert.equal(headed.status, 503);
    assert.equal(await headed.text(), '');
  });
});
