/**
 * Plain GET /api/health is cheap liveness. Dataset counts stay on ?deep=1 (#221).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, describe, it } from 'node:test';
import type { ApiDbStore } from '../server/index.js';
import { openMinimalV3Store } from './v3-memory-store.js';

process.env.NODE_ENV = 'test';

const { createAskHttpServer } = await import('../server/index.js');
const { resolveBuildVersion } = await import('../server/build-meta.js');

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

function explodingStore(): ApiDbStore {
  const boom = async () => {
    throw new Error('plain /api/health must not read the store');
  };
  return {
    getHealth: boom,
    getV2TableCounts: boom,
    getAllPublicMovers: boom,
    getPublicPriceMoves: boom,
    getPublicEdges: boom,
    getPublicActors: boom,
    getPublicSources: boom,
    getPublicVerified: boom,
    getPublicEventGroups: boom,
    getBars: boom,
    ready: boom,
  } as ApiDbStore;
}

describe('GET /api/health liveness and deep counts', () => {
  const servers: http.Server[] = [];
  after(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  it('returns cheap liveness without reading the store', async () => {
    const server = createAskHttpServer({ dbStore: explodingStore() });
    servers.push(server);
    const base = await listen(server);

    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['buildVersion', 'environment', 'ok', 'status']);
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ok');
    assert.equal(body.environment, 'test');
    assert.equal(body.buildVersion, resolveBuildVersion());
    assert.equal('db' in body, false);
    assert.equal('marketEventsCount' in body, false);
    assert.equal('datasetSource' in body, false);
    assert.equal('meta' in body, false);

    const headed = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headed.status, 200);
    assert.equal(await headed.text(), '');
  });

  it('keeps the previous dataset-count JSON on ?deep=1', async () => {
    const v3 = await openMinimalV3Store();
    const server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
      dbStore: v3.store,
    });
    servers.push(server);
    const base = await listen(server);
    try {
      const res = await fetch(`${base}/api/health?deep=1`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        ok: boolean;
        status: string;
        environment: string;
        model: string;
        hasApiKey: boolean;
        authConfigured: boolean;
        marketEventsCount: number;
        datasetSource: string;
        db: { connected: boolean; counts?: { movers?: number } };
        meta?: { buildVersion: string };
      };
      assert.equal(body.ok, true);
      assert.equal(body.status, 'ok');
      assert.equal(body.environment, 'test');
      assert.equal(body.model, 'gemini-4-neon');
      assert.equal(body.hasApiKey, false);
      assert.equal(typeof body.authConfigured, 'boolean');
      assert.equal(body.marketEventsCount, 2);
      assert.equal(body.datasetSource, 'v3');
      assert.equal(body.db.connected, true);
      assert.equal(typeof body.db.counts?.movers, 'number');
      assert.ok(body.meta?.buildVersion);

      const headed = await fetch(`${base}/api/health?deep=1`, { method: 'HEAD' });
      assert.equal(headed.status, 200);
      assert.equal(await headed.text(), '');
    } finally {
      await v3.store.close();
      try {
        v3.instance.closeSync();
      } catch {
        /* store.close() may already have closed the shared instance */
      }
    }
  });

  it('returns 503 on ?deep=1 when the v3 read fails, while plain health stays 200', async () => {
    const server = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: true, database: ':memory:' };
        },
      },
    });
    servers.push(server);
    const base = await listen(server);

    const plain = await fetch(`${base}/api/health`);
    assert.equal(plain.status, 200);
    assert.equal(((await plain.json()) as { ok: boolean }).ok, true);

    const deep = await fetch(`${base}/api/health?deep=1`);
    assert.equal(deep.status, 503);
    const body = (await deep.json()) as {
      ok: boolean;
      status: string;
      marketEventsCount: number | null;
      datasetSource: string;
      datasetError?: string;
      db?: { connected: boolean };
    };
    assert.equal(body.ok, false);
    assert.equal(body.status, 'degraded');
    assert.equal(body.marketEventsCount, null);
    assert.equal(body.datasetSource, 'v3');
    assert.equal(body.datasetError, 'v3 dataset unavailable');
    assert.equal(body.db?.connected, false);

    const headed = await fetch(`${base}/api/health?deep=1`, { method: 'HEAD' });
    assert.equal(headed.status, 503);
    assert.equal(await headed.text(), '');
  });
});
