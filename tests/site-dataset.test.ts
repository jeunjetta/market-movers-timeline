/**
 * T6: MMT_READ_V3 selects the site dataset. Off keeps the JSON path.
 * On reads live v3 rows from in-memory DuckDB fixtures. Invalid values stay off.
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
const { readSiteDataset, readV3SiteDataset, SiteDatasetError } = await import('../server/site-dataset.js');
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
const previousFlag = process.env.MMT_READ_V3;

afterEach(async () => {
  if (previousFlag === undefined) delete process.env.MMT_READ_V3;
  else process.env.MMT_READ_V3 = previousFlag;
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

async function loadFixtureStore(): Promise<DuckDbStoreHandle> {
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
  await store.upsertBars(
    'BTC-USD',
    '1h',
    { t: [moverMs, moverMs + hour, moverMs + 24 * hour], c: [100_000, 101_000, 98_000] },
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

describe('site dataset read flag', () => {
  it('keeps the JSON dataset when the flag is off or invalid', async () => {
    const store = await loadFixtureStore();
    const json = marketGraphStore.getDataset();
    assert.ok(json.events.length > 100);

    delete process.env.MMT_READ_V3;
    const off = await readSiteDataset({ store });
    assert.equal(off.events.length, json.events.length);
    assert.equal(off.events[0]?.id, json.events[0]?.id);

    process.env.MMT_READ_V3 = 'yes';
    const invalid = await readSiteDataset({ store });
    assert.equal(invalid.events.length, json.events.length);

    const base = await listen(store);
    const graph = (await (await fetch(`${base}/api/market/graph`)).json()) as MarketGraphDataset;
    assert.equal(graph.events.length, json.events.length);
    assert.equal(graph.events.some((event) => event.id === 'm-move'), false);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      marketEventsCount: number;
      datasetSource?: string;
      datasetError?: string;
    };
    assert.equal(health.ok, true);
    assert.equal(health.status, 'ok');
    assert.equal(health.marketEventsCount, json.events.length);
    assert.equal(health.datasetSource, undefined);
    assert.equal(health.datasetError, undefined);

    const headed = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headed.status, 200);
    assert.equal(await headed.text(), '');
  });

  it('serves live v3 rows when the flag is true or 1', async () => {
    const store = await loadFixtureStore();
    assert.equal((await store.getAllPublicMovers()).some((mover) => mover.id === 'm-staged'), false);

    process.env.MMT_READ_V3 = 'true';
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

    process.env.MMT_READ_V3 = '1';
    const again = (await (await fetch(`${base}/api/market/graph`)).json()) as MarketGraphDataset;
    assert.equal(again.events[0]?.id, 'm-move');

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

  it('returns 503 when the flag is on and the v3 store cannot be read', async () => {
    process.env.MMT_READ_V3 = 'true';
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

  it('returns 503 when the flag is on and the injected store cannot read v3', async () => {
    process.env.MMT_READ_V3 = '1';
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
