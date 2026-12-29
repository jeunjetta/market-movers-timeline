import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DbHealth, InstanceLike } from '../server/duckdb-store.js';
import { applyV3Schema } from '../server/v3-sheet-loader.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-db-health-'));
process.env.NODE_ENV = 'test';
// The shared default store must be the in-memory one, whatever the developer's shell exports.
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer } = await import('../server/index.js');
import type { ApiDbStore } from '../server/index.js';
const { DuckDbStore, closeDefaultDuckDbStore } = await import('../server/duckdb-store.js');
const memoryConfig = { backend: 'duckdb-memory', database: ':memory:', target: ':memory:' } as const;

const SECRET = 'eyJhbGciOiJIUzI1NiJ9.eyJzZWNyZXQiOiJ0b2tlbiJ9.c2lnbmF0dXJlc2lnbmF0dXJl';

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

describe('GET /api/health database status', () => {
  const servers: http.Server[] = [];
  const stores: InstanceType<typeof DuckDbStore>[] = [];
  after(async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    await Promise.all(stores.map((s) => s.close()));
    await closeDefaultDuckDbStore();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  let base = '';
  let store: InstanceType<typeof DuckDbStore>;
  before(async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const setup = await instance.connect();
    await applyV3Schema(setup);
    setup.closeSync();
    store = new DuckDbStore(memoryConfig, {
      createInstance: async () => instance as unknown as InstanceLike,
      warn: () => undefined,
    });
    stores.push(store);
    await store.ready();
    await store.upsertBars('BTC-USD', '1h', { t: [3_600_000, 7_200_000], c: [1, 2] }, 's', 1);
    const server = createAskHttpServer({ dbStore: store });
    servers.push(server);
    base = await listen(server);
  });

  it('adds db status with the bar count and active environment next to the existing fields', async () => {
    const body = (await (await fetch(base + '/api/health')).json()) as {
      ok: boolean;
      environment: string;
      db: DbHealth;
      meta: unknown;
      status: string;
    };
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ok');
    assert.equal(body.environment, 'test');
    assert.ok(body.meta);
    assert.deepEqual(body.db, {
      backend: 'duckdb-memory',
      connected: true,
      database: ':memory:',
      barCount: 2,
      counts: {
        movers: 0,
        verified: 0,
        price_move: 0,
        event_groups: 0,
        actors: 0,
        edges: 0,
        sources: 0,
      },
    });
  });

  it('defaults to the shared process-wide store', async () => {
    const server = createAskHttpServer();
    servers.push(server);
    const body = (await (await fetch((await listen(server)) + '/api/health')).json()) as { db: DbHealth };
    assert.equal(typeof body.db.connected, 'boolean');
    assert.equal(body.db.backend, 'duckdb-memory');
  });

  it('omits counts when the count query fails or the store cannot count', async () => {
    const throwing = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: true, database: ':memory:', barCount: 4 };
        },
        async getV2TableCounts() {
          throw new Error('counts unavailable');
        },
        async getAllPublicMovers() {
          return [];
        },
        async getPublicPriceMoves() {
          return [];
        },
        async getPublicEdges() {
          return [];
        },
        async getPublicActors() {
          return [];
        },
        async getPublicSources() {
          return [];
        },
        async getPublicVerified() {
          return [];
        },
        async getPublicEventGroups() {
          return [];
        },
        async getBars() {
          return { t: [] as number[], c: [] as number[] };
        },
        async ready() {
          return true;
        },
      } as ApiDbStore,
    });
    servers.push(throwing);
    const throwingBody = (await (await fetch((await listen(throwing)) + '/api/health')).json()) as {
      db: { connected: boolean; barCount?: number; counts?: unknown };
    };
    assert.equal(throwingBody.db.counts, undefined);

    const plain = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: true, database: ':memory:', barCount: 0 };
        },
      },
    });
    servers.push(plain);
    const plainBody = (await (await fetch((await listen(plain)) + '/api/health')).json()) as {
      db: { counts?: unknown };
    };
    assert.equal(plainBody.db.counts, undefined);
  });

  it('reports a failed MotherDuck login as connected:false without leaking the token', async () => {
    const warnings: string[] = [];
    const failing = new DuckDbStore(
      { backend: 'motherduck', database: 'market-movers-db', target: 'md:market-movers-db', token: SECRET },
      {
        createInstance: async () => {
          throw new Error('Authentication failed for md:market-movers-db?motherduck_token=' + SECRET + ' (' + SECRET + ')');
        },
        warn: (m) => warnings.push(m),
      }
    );
    stores.push(failing);
    const server = createAskHttpServer({ dbStore: failing });
    servers.push(server);
    const res = await fetch((await listen(server)) + '/api/health');
    const raw = await res.text();
    assert.equal(res.status, 503);
    assert.ok(!raw.includes(SECRET), 'token must not appear in /api/health');
    assert.ok(!raw.includes('eyJ'));
    assert.ok(!warnings.join('\n').includes(SECRET), 'token must not appear in logs');
    const body = JSON.parse(raw) as { ok: boolean; status: string; db: DbHealth };
    assert.equal(body.ok, false);
    assert.equal(body.status, 'degraded');
    assert.equal(body.db.connected, false);
    assert.equal(body.db.backend, 'motherduck');
    assert.equal(body.db.database, 'market-movers-db');
    assert.match(body.db.error ?? '', /Authentication failed/);
  });

  it('exposes POST /api/dev/clone only outside prod and never leaks the token', async () => {
    const savedEnv = process.env.ENVIRONMENT;
    const savedToken = process.env.MOTHERDUCK_TOKEN;
    try {
      const server = createAskHttpServer({
        dbStore: store,
        cloneDatabase: async (opts) => ({
          mode: 'motherduck',
          sourceDb: 'market-movers-db',
          target: `market-movers-db-20261227-160000-${opts.tag ?? 'dev'}`,
          dryRun: false,
        }),
      });
      servers.push(server);
      const url = (await listen(server)) + '/api/dev/clone';

      // Blocked in production
      process.env.ENVIRONMENT = 'prod';
      process.env.MOTHERDUCK_TOKEN = SECRET;
      const prodRes = await fetch(url, { method: 'POST', body: JSON.stringify({ tag: 'dev' }) });
      assert.equal(prodRes.status, 404);

      // Requires token in non-prod
      process.env.ENVIRONMENT = 'dev';
      delete process.env.MOTHERDUCK_TOKEN;
      const noTok = await fetch(url, { method: 'POST', body: '{}' });
      assert.equal(noTok.status, 400);

      // Succeeds in non-prod
      process.env.MOTHERDUCK_TOKEN = SECRET;
      const okRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: 'qa' }),
      });
      assert.equal(okRes.status, 201);
      const okJson = (await okRes.json()) as {
        ok: boolean;
        database: string;
        envSnippet: string;
      };
      assert.equal(okJson.ok, true);
      assert.equal(okJson.database, 'market-movers-db-20261227-160000-qa');
      assert.equal(okJson.envSnippet, 'MOTHERDUCK_DB=market-movers-db-20261227-160000-qa');

      // Bad JSON returns 400
      const badJson = await fetch(url, { method: 'POST', body: '{not-json' });
      assert.equal(badJson.status, 400);

      // Clone error is sanitized
      const errServer = createAskHttpServer({
        dbStore: store,
        cloneDatabase: async () => {
          throw new Error(`Invalid clone tag with ${SECRET}`);
        },
      });
      servers.push(errServer);
      const errRes = await fetch((await listen(errServer)) + '/api/dev/clone', {
        method: 'POST',
        body: '{}',
      });
      assert.equal(errRes.status, 400);
      const errText = await errRes.text();
      assert.equal(errText.includes(SECRET), false);
    } finally {
      if (savedEnv === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = savedEnv;
      if (savedToken === undefined) delete process.env.MOTHERDUCK_TOKEN;
      else process.env.MOTHERDUCK_TOKEN = savedToken;
    }
  });
});
