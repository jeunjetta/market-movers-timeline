import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { MarketGraphDataset, MarketGraphMeta } from '../src/types/market-graph.js';

// Fresh Cloud Run containers have no data/ directory: the store must build from the seed sheet,
// create the directory itself and persist there. Point both runtime files at a directory that
// does not exist yet to prove it.
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-cold-'));
const emptyDataDir = path.join(tempRoot, 'data');
const graphFile = path.join(emptyDataDir, 'market_graph.json');
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = graphFile;
process.env.BTC_CANDLES_CACHE_FILE = path.join(emptyDataDir, 'btc_candles_cache.json');
assert.equal(fs.existsSync(emptyDataDir), false);

const { marketGraphStore, CURRENT_SCHEMA_VERSION } = await import('../server/market-graph-store.js');
const { createAskHttpServer } = await import('../server/index.js');

describe('cold start with an empty data directory', () => {
  let server: http.Server | undefined;

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('boots from the seed sheet and creates and persists data/market_graph.json', () => {
    const dataset = marketGraphStore.getDataset();
    assert.ok(dataset.events.length > 100);
    assert.equal(fs.existsSync(graphFile), true);
    const persisted = JSON.parse(fs.readFileSync(graphFile, 'utf8')) as MarketGraphDataset;
    assert.equal(persisted.events.length, dataset.events.length);
    assert.equal(persisted.meta, undefined, 'meta is computed per response, never persisted');
    assert.equal(marketGraphStore.getPricesFetchedAt(), null);
  });

  it('does not serve the JSON seed on the public read when v3 is unavailable', async () => {
    server = createAskHttpServer({
      config: { port: 0, host: '127.0.0.1', modelName: 'm', agentId: 'a', apiKey: null, hasApiKey: false },
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 503);
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      marketEventsCount: number | null;
      datasetSource: string;
      meta?: MarketGraphMeta;
    };
    assert.equal(health.ok, false);
    assert.equal(health.status, 'degraded');
    assert.equal(health.marketEventsCount, null);
    assert.equal(health.datasetSource, 'v3');
    assert.equal(health.meta, undefined);
    assert.notEqual(health.marketEventsCount, marketGraphStore.getDataset().events.length);

    const graphRes = await fetch(`${base}/api/market/graph`);
    assert.equal(graphRes.status, 503);
    const graph = (await graphRes.json()) as Partial<MarketGraphDataset> & { error?: string };
    assert.equal(graph.error, 'v3 dataset unavailable');
    assert.equal(graph.events, undefined);
    assert.equal(CURRENT_SCHEMA_VERSION > 0, true);
  });
});
