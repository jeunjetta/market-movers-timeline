import assert from 'node:assert/strict';
import http from 'node:http';
import { after, describe, it } from 'node:test';
import type { MarketGraphDataset, MarketGraphMeta } from '../src/types/market-graph.js';

process.env.NODE_ENV = 'test';

const { createAskHttpServer } = await import('../server/index.js');

describe('cold start without a v3 database', () => {
  let server: http.Server | undefined;

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  it('does not serve a JSON seed on the public read when v3 is unavailable', async () => {
    server = createAskHttpServer({
      config: { port: 0, host: '127.0.0.1', modelName: 'm', agentId: 'a', apiKey: null, hasApiKey: false },
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;

    const liveRes = await fetch(`${base}/api/health`);
    assert.equal(liveRes.status, 200);
    const live = (await liveRes.json()) as { ok: boolean; status: string; buildVersion: string };
    assert.equal(live.ok, true);
    assert.equal(live.status, 'ok');
    assert.match(live.buildVersion, /^v\d+\.\d+\.\d+/);

    const healthRes = await fetch(`${base}/api/health?deep=1`);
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

    const graphRes = await fetch(`${base}/api/market/graph`);
    assert.equal(graphRes.status, 503);
    const graph = (await graphRes.json()) as Partial<MarketGraphDataset> & { error?: string };
    assert.equal(graph.error, 'v3 dataset unavailable');
    assert.equal(graph.events, undefined);
  });
});
