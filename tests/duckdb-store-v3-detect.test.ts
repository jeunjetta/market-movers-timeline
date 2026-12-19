/**
 * Follow-up to the T1 QC note: v3 detection must not key only on `edges`.
 * A partial v3 database fails closed and does not receive v2 DDL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import { DuckDbStore, type DuckDbStoreConfig, type InstanceLike } from '../server/duckdb-store.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-detect-'));
process.env.NODE_ENV = 'test';
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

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

afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const instance of instances.splice(0)) {
    try {
      instance.closeSync();
    } catch {
      /* already closed */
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

function storeFor(instance: DuckDBInstance, closeInstance = true): DuckDbStore {
  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () =>
      closeInstance
        ? (instance as unknown as InstanceLike)
        : ({
            connect: () => instance.connect(),
            closeSync: () => undefined,
          } as unknown as InstanceLike),
    warn: () => undefined,
  });
  stores.push(store);
  return store;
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

describe('v3 schema detection', () => {
  it('opens a complete v3 database without creating links', async () => {
    const instance = await openV3Instance();
    const store = storeFor(instance);
    assert.equal(await store.ready(), true);
    const tables = await tableNames(instance);
    assert.equal(tables.includes('links'), false);
    assert.equal(tables.includes('edges'), true);
  });

  it('fails closed when edges is missing but movers still has staging', async () => {
    const instance = await openV3Instance();
    const setup = await instance.connect();
    await setup.run('DROP TABLE edges');
    setup.closeSync();

    const store = storeFor(instance, false);
    assert.equal(await store.ready(), false);
    const tables = await tableNames(instance);
    assert.equal(tables.includes('links'), false, 'partial v3 database must not gain a links table');
    assert.equal(tables.includes('edges'), false);
    assert.equal(tables.includes('movers'), true);
  });

  it('fails closed when movers has staging but the edges table was never created', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    instances.push(instance);
    const setup = await instance.connect();
    await setup.run(`
      CREATE TABLE movers (
        id VARCHAR PRIMARY KEY,
        staging VARCHAR
      )
    `);
    setup.closeSync();

    const store = storeFor(instance, false);
    assert.equal(await store.ready(), false);
    const tables = await tableNames(instance);
    assert.equal(tables.includes('links'), false);
    assert.equal(tables.includes('edges'), false);
  });
});
