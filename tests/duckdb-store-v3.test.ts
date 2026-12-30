/**
 * T1: DuckDbStore must open a database that already has db/schema-v3.sql applied
 * without creating v2 tables (especially `links`) or running v2 migrations.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import {
  DuckDbStore,
  PENDING_SUBMISSION_CREATED_BY,
  type DuckDbStoreConfig,
  type InstanceLike,
} from '../server/duckdb-store.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-store-'));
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

async function v3MemoryStore(): Promise<{ store: DuckDbStore; instance: DuckDBInstance }> {
  const instance = await DuckDBInstance.create(':memory:');
  instances.push(instance);
  const setup = await instance.connect();
  await setup.run(SCHEMA_SQL);
  setup.closeSync();
  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  stores.push(store);
  assert.equal(await store.ready(), true);
  return { store, instance };
}

async function tableNames(instance: DuckDBInstance): Promise<string[]> {
  const conn = await instance.connect();
  try {
    const result = await conn.runAndReadAll(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'main' ORDER BY table_name`
    );
    return result.getRowObjectsJS().map((row) => String(row.table_name));
  } finally {
    conn.closeSync();
  }
}

async function columnNames(instance: DuckDBInstance, table: string): Promise<string[]> {
  const conn = await instance.connect();
  try {
    const result = await conn.runAndReadAll(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'main' AND table_name = $1
       ORDER BY ordinal_position`,
      [table]
    );
    return result.getRowObjectsJS().map((row) => String(row.column_name));
  } finally {
    conn.closeSync();
  }
}

describe('DuckDbStore on a v3 schema', () => {
  it('does not apply v2 DDL over existing v3 tables', async () => {
    const { instance } = await v3MemoryStore();
    const tables = await tableNames(instance);
    assert.equal(tables.includes('links'), false, 'v2 links table must not be created');
    assert.equal(tables.includes('edges'), true);
    assert.equal(tables.includes('price_bars'), true, 'price_bars is created when missing');
    const moverCols = await columnNames(instance, 'movers');
    assert.equal(moverCols.includes('staging'), true);
    const verifiedCols = await columnNames(instance, 'verified');
    assert.equal(verifiedCols.includes('id'), true);
    assert.equal(verifiedCols.includes('id_verifier'), false);
    const sourceCols = await columnNames(instance, 'sources');
    assert.equal(sourceCols.includes('publisher'), true);
    assert.equal(sourceCols.includes('target_id'), false);
  });

  it('counts v3 tables including edges and does not query links', async () => {
    const { store, instance } = await v3MemoryStore();
    const conn = await instance.connect();
    await conn.run(`
      INSERT INTO actors (id, name, entity_type, tags, created_by)
      VALUES ('act-system-import', 'System import', 'system', ['system'], 'act-system-import')
    `);
    await conn.run(`
      INSERT INTO movers (id, start_at, short_text, long_text, type, created_by)
      VALUES ('m1', '2026-12-01T10:00:00Z', 'Headline', 'Long text', 'announcement', 'act-system-import')
    `);
    await conn.run(`
      INSERT INTO edges (id, from_id, from_type, to_id, to_type, type, created_by)
      VALUES ('e1', 'm1', 'mover', 'act-system-import', 'actor', 'involves', 'act-system-import')
    `);
    conn.closeSync();

    assert.deepEqual(await store.getV2TableCounts(), {
      movers: 1,
      verified: 0,
      price_move: 0,
      event_groups: 0,
      actors: 1,
      edges: 1,
      sources: 0,
    });
    assert.equal(await store.getTableCount('edges'), 1);
  });

  it('inserts pending_submissions on the v3 table', async () => {
    const { store, instance } = await v3MemoryStore();
    await store.upsertPendingSubmissions([
      {
        id: 'sub-v3-1',
        submitter_id: 'user_123',
        status: 'pending',
        short_text: 'Proposed event',
        long_text: 'Visitor proposal for review',
        type: 'event',
        start_at: new Date('2026-12-10T09:30:00Z'),
        source_urls: ['https://example.com/chart'],
      },
    ]);
    assert.equal(await store.getTableCount('pending_submissions'), 1);
    const row = await store.getPendingSubmission('sub-v3-1');
    assert.equal(row?.short_text, 'Proposed event');

    const conn = await instance.connect();
    const created = await conn.runAndReadAll(
      `SELECT created_by FROM pending_submissions WHERE id = 'sub-v3-1'`
    );
    conn.closeSync();
    assert.equal(String(created.getRowObjectsJS()[0]?.created_by), PENDING_SUBMISSION_CREATED_BY);
  });

  it('reports v3 counts on GET /api/health?deep=1 without a links field', async () => {
    const { store } = await v3MemoryStore();
    const server = createAskHttpServer({ dbStore: store });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const body = (await (await fetch(`http://127.0.0.1:${port}/api/health?deep=1`)).json()) as {
      db: { connected: boolean; counts?: { links?: number; edges?: number; movers?: number } };
    };
    assert.equal(body.db.connected, true);
    assert.equal(body.db.counts?.edges, 0);
    assert.equal(body.db.counts?.movers, 0);
    assert.equal(body.db.counts?.links, undefined);
  });
});
