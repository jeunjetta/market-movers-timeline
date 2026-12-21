/**
 * T2: public v3 reads return only live rows (`staging IS NULL`) and hide a live
 * edge whose other end is not live. Uses an in-memory DuckDB with db/schema-v3.sql.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import { DuckDbStore, type DuckDbStoreConfig, type InstanceLike } from '../server/duckdb-store.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-public-'));
process.env.NODE_ENV = 'test';
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer } = await import('../server/index.js');

const SCHEMA_SQL = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema-v3.sql'),
  'utf8'
);

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const STAGING_VALUES = ['new', 'review', 'edit', 'delete', 'archive'] as const;
const CREATED_BY = 'act-system-import';

const stores: DuckDbStore[] = [];
const instances: DuckDBInstance[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const instance of instances.splice(0)) {
    try {
      instance.closeSync();
    } catch {
      /* store.close() may already have closed the shared instance */
    }
  }
});

async function openV3Instance(): Promise<DuckDBInstance> {
  const instance = await DuckDBInstance.create(':memory:');
  instances.push(instance);
  const setup = await instance.connect();
  await setup.run(SCHEMA_SQL);
  setup.closeSync();
  return instance;
}

function storeFor(instance: DuckDBInstance): DuckDbStore {
  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  stores.push(store);
  return store;
}

async function seedPublicFixture(instance: DuckDBInstance): Promise<void> {
  const conn = await instance.connect();
  try {
    await conn.run(`
      INSERT INTO actors (id, name, entity_type, tags, clerk_user_id, created_by, staging, staging_note)
      VALUES
        ('${CREATED_BY}', 'System import', 'system', ['system'], NULL, '${CREATED_BY}', NULL, NULL),
        ('act-live', 'Live desk', 'organisation', [], NULL, '${CREATED_BY}', NULL, 'internal live note'),
        ('act-user', 'Signed in', 'person', ['registered_user'], 'user_public_should_hide', '${CREATED_BY}', NULL, NULL)
    `);
    for (const staging of STAGING_VALUES) {
      await conn.run(
        `INSERT INTO actors (id, name, entity_type, tags, created_by, staging, staging_note)
         VALUES ($1, $2, 'organisation', [], $3, $4, $5)`,
        [`act-${staging}`, `Staged ${staging}`, CREATED_BY, staging, `note-${staging}`]
      );
    }

    await conn.run(`
      INSERT INTO movers (id, start_at, short_text, long_text, type, created_by, staging, staging_note)
      VALUES ('m-live', '2026-12-01T10:00:00Z', 'Live headline', 'Live body', 'announcement', '${CREATED_BY}', NULL, 'mover note')
    `);
    for (const [index, staging] of STAGING_VALUES.entries()) {
      await conn.run(
        `INSERT INTO movers (id, start_at, short_text, long_text, type, created_by, staging, staging_note)
         VALUES ($1, $2, $3, $4, 'announcement', $5, $6, $7)`,
        [
          `m-${staging}`,
          `2026-12-0${index + 2}T10:00:00Z`,
          `Staged ${staging}`,
          `Body ${staging}`,
          CREATED_BY,
          staging,
          `mover-${staging}`,
        ]
      );
    }

    await conn.run(`
      INSERT INTO event_groups (id, short_text, long_text, group_type, start_at, end_at, created_by, staging, staging_note)
      VALUES ('eg-live', 'Live group', 'Group body', 'theme', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', '${CREATED_BY}', NULL, 'group note')
    `);
    for (const staging of STAGING_VALUES) {
      await conn.run(
        `INSERT INTO event_groups (id, short_text, start_at, end_at, created_by, staging, staging_note)
         VALUES ($1, $2, '2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z', $3, $4, $5)`,
        [`eg-${staging}`, `Group ${staging}`, CREATED_BY, staging, `group-${staging}`]
      );
    }

    await conn.run(`
      INSERT INTO price_move (id, ticker, start_at, end_at, created_by, staging, staging_note)
      VALUES ('pm-live', 'BTC-USD', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', '${CREATED_BY}', NULL, 'move note')
    `);
    for (const staging of STAGING_VALUES) {
      await conn.run(
        `INSERT INTO price_move (id, ticker, start_at, created_by, staging, staging_note)
         VALUES ($1, 'BTC-USD', '2026-12-01T12:00:00Z', $2, $3, $4)`,
        [`pm-${staging}`, CREATED_BY, staging, `move-${staging}`]
      );
    }

    await conn.run(`
      INSERT INTO sources (id, url, publisher, source_type, title, created_by, staging, staging_note)
      VALUES ('src-live', 'https://example.com/live', 'example.com', 'article', 'Live source', '${CREATED_BY}', NULL, 'source note')
    `);
    for (const staging of STAGING_VALUES) {
      await conn.run(
        `INSERT INTO sources (id, url, publisher, created_by, staging, staging_note)
         VALUES ($1, $2, 'example.com', $3, $4, $5)`,
        [`src-${staging}`, `https://example.com/${staging}`, CREATED_BY, staging, `source-${staging}`]
      );
    }

    await conn.run(`
      INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by, verified_at, staging, staging_note)
      VALUES ('ver-live', 'm-live', 80, 'confirmed', 'Checked', 'Checked in full', '${CREATED_BY}', '${CREATED_BY}', '2026-12-02T00:00:00Z', NULL, 'verified note')
    `);
    for (const [index, staging] of STAGING_VALUES.entries()) {
      await conn.run(
        `INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by, verified_at, staging, staging_note)
         VALUES ($1, 'm-live', 40, 'pending', $2, $3, $4, $4, $5, $6, $7)`,
        [
          `ver-${staging}`,
          `Staged ${staging}`,
          `Staged body ${staging}`,
          CREATED_BY,
          `2026-12-0${index + 3}T00:00:00Z`,
          staging,
          `verified-${staging}`,
        ]
      );
    }

    await conn.run(`
      INSERT INTO edges (id, from_id, from_type, to_id, to_type, type, created_by, staging, staging_note)
      VALUES
        ('e-live', 'm-live', 'mover', 'act-live', 'actor', 'involves', '${CREATED_BY}', NULL, 'edge note'),
        ('e-staged-end', 'm-live', 'mover', 'act-review', 'actor', 'involves', '${CREATED_BY}', NULL, 'points at review'),
        ('e-staged-from', 'm-delete', 'mover', 'act-live', 'actor', 'involves', '${CREATED_BY}', NULL, 'from deleted mover')
    `);
    for (const staging of STAGING_VALUES) {
      await conn.run(
        `INSERT INTO edges (id, from_id, from_type, to_id, to_type, type, created_by, staging, staging_note)
         VALUES ($1, 'm-live', 'mover', $2, 'source', 'cites', $3, $4, $5)`,
        [`e-${staging}`, `src-${staging}`, CREATED_BY, staging, `edge-${staging}`]
      );
    }

    await conn.run(`
      INSERT INTO pending_submissions (
        id, submitter_id, status, short_text, long_text, type, start_at, submitter_email, created_by
      ) VALUES (
        'sub-secret', 'user_123', 'pending', 'Queued', 'Queued body', 'event',
        '2026-12-10T09:30:00Z', 'visitor@example.com', '${CREATED_BY}'
      )
    `);
    await conn.run(`
      INSERT INTO price_bars (ticker, "interval", ts_ms, close, source, fetched_at)
      VALUES ('BTC-USD', '1h', 3600000, 100000, 'coinbase', 3600000)
    `);
  } finally {
    conn.closeSync();
  }
}

function assertNoPrivateFields(value: unknown): void {
  const raw = JSON.stringify(value);
  assert.equal(raw.includes('staging_note'), false);
  assert.equal(raw.includes('submitter_email'), false);
  assert.equal(raw.includes('visitor@example.com'), false);
  assert.equal(raw.includes('user_public_should_hide'), false);
  assert.equal(raw.includes('internal live note'), false);
}

describe('public v3 live-row reads', () => {
  it('returns only live rows and hides a live edge whose other end is staged', async () => {
    const instance = await openV3Instance();
    const store = storeFor(instance);
    assert.equal(await store.ready(), true);
    await seedPublicFixture(instance);

    const movers = await store.getMovers(50);
    assert.deepEqual(
      movers.map((row) => row.id),
      ['m-live']
    );
    assert.deepEqual(
      (await store.getPublicVerified()).map((row) => row.id),
      ['ver-live']
    );
    assert.deepEqual(
      (await store.getPublicPriceMoves()).map((row) => row.id),
      ['pm-live']
    );
    assert.deepEqual(
      (await store.getPublicEventGroups()).map((row) => row.id),
      ['eg-live']
    );
    assert.deepEqual(
      (await store.getPublicActors()).map((row) => row.id).sort(),
      ['act-live', 'act-system-import', 'act-user']
    );
    assert.deepEqual(
      (await store.getPublicSources()).map((row) => row.id),
      ['src-live']
    );
    assert.deepEqual(
      (await store.getPublicEdges()).map((row) => row.id),
      ['e-live']
    );

    assert.equal(await store.getTableCount('movers'), 6);
    assert.equal(await store.getTableCount('edges'), 8);
    assert.deepEqual(await store.getV2TableCounts(), {
      movers: 1,
      verified: 1,
      price_move: 1,
      event_groups: 1,
      actors: 3,
      edges: 1,
      sources: 1,
    });

    const bars = await store.getBars('BTC-USD', '1h', 0, 10_000_000);
    assert.deepEqual(bars.t, [3_600_000]);
    assert.deepEqual(bars.c, [100_000]);

    assertNoPrivateFields(movers);
    assertNoPrivateFields(await store.getPublicVerified());
    assertNoPrivateFields(await store.getPublicPriceMoves());
    assertNoPrivateFields(await store.getPublicEventGroups());
    assertNoPrivateFields(await store.getPublicActors());
    assertNoPrivateFields(await store.getPublicSources());
    assertNoPrivateFields(await store.getPublicEdges());
  });

  it('keeps staged movers off the public v3 read and returns 404 for /api/v2/movers', async () => {
    const instance = await openV3Instance();
    const store = storeFor(instance);
    assert.equal(await store.ready(), true);
    await seedPublicFixture(instance);

    const server = createAskHttpServer({ dbStore: store });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    const retired = await fetch(`${base}/api/v2/movers`);
    assert.equal(retired.status, 404);
    const retiredBody = await retired.text();
    assert.equal(retiredBody.includes('m-live'), false);
    assert.equal(retiredBody.includes('staging_note'), false);
    assert.equal(retiredBody.includes('submitter_email'), false);
    assert.equal(retiredBody.includes('visitor@example.com'), false);

    const moversBody = await (await fetch(`${base}/api/v3/movers`)).text();
    const moversJson = JSON.parse(moversBody) as { movers: Array<{ id: string }>; count: number };
    assert.equal(moversJson.count, 1);
    assert.equal(moversJson.movers[0]?.id, 'm-live');
    assert.equal(moversBody.includes('Staged'), false);
    assert.equal(moversBody.includes('staging_note'), false);
    assert.equal(moversBody.includes('submitter_email'), false);
    assert.equal(moversBody.includes('visitor@example.com'), false);

    const healthBody = await (await fetch(`${base}/api/health`)).text();
    const health = JSON.parse(healthBody) as {
      db: { v2Counts?: { movers?: number; verified?: number; edges?: number; links?: number } };
    };
    assert.equal(health.db.v2Counts?.movers, 1);
    assert.equal(health.db.v2Counts?.verified, 1);
    assert.equal(health.db.v2Counts?.edges, 1);
    assert.equal(health.db.v2Counts?.links, undefined);
    assert.equal(healthBody.includes('staging_note'), false);
    assert.equal(healthBody.includes('submitter_email'), false);
    assert.equal(healthBody.includes('visitor@example.com'), false);
  });

  it('hides a live verification whose mover is staged or missing', async () => {
    const instance = await openV3Instance();
    const store = storeFor(instance);
    assert.equal(await store.ready(), true);
    await seedPublicFixture(instance);

    const conn = await instance.connect();
    try {
      await conn.run(`
        INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by, verified_at, staging)
        VALUES
          ('ver-m-del', 'm-delete', 90, 'confirmed', 'On deleted mover', 'Should stay hidden', '${CREATED_BY}', '${CREATED_BY}', '2026-12-08T00:00:00Z', NULL),
          ('ver-m-missing', 'm-missing', 70, 'pending', 'On missing mover', 'Should stay hidden', '${CREATED_BY}', '${CREATED_BY}', '2026-12-09T00:00:00Z', NULL)
      `);
    } finally {
      conn.closeSync();
    }

    assert.deepEqual(
      (await store.getPublicVerified()).map((row) => row.id),
      ['ver-live']
    );
    const counts = await store.getV2TableCounts();
    assert.equal(counts.verified, 1);
    assert.equal(counts.movers, 1);
  });

  it('rejects public v3 helpers on a v2 database', async () => {
    const store = new DuckDbStore(memoryConfig, { warn: () => undefined });
    stores.push(store);
    assert.equal(await store.ready(), true);
    await assert.rejects(() => store.getPublicActors(), /public v3 reads require a v3 database/);
  });
});
