/**
 * Applies db/schema-v3.sql (r5 rebuild DDL, issue #89) to a fresh in-memory DuckDB
 * and asserts the decided schema facts: zero foreign keys, staging CHECK, audit
 * columns named updated_* (not edited_*), and movers UPDATEs with indexes present.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

const SCHEMA_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema-v3.sql');
const SCHEMA_SQL = fs.readFileSync(SCHEMA_PATH, 'utf8');

const V3_TABLES = [
  'actors',
  'movers',
  'price_move',
  'event_groups',
  'sources',
  'verified',
  'edges',
  'pending_submissions',
] as const;

const AUDIT_COLUMNS = [
  'created_by',
  'updated_by',
  'verified_by',
  'created_at',
  'updated_at',
  'verified_at',
] as const;

const STAGING_VALUES = ['new', 'review', 'edit', 'delete', 'archive'] as const;

type MemoryDb = {
  instance: DuckDBInstance;
  conn: DuckDBConnection;
};

const openDbs: MemoryDb[] = [];

async function openMemoryDb(): Promise<MemoryDb> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  const db = { instance, conn };
  openDbs.push(db);
  return db;
}

async function applySchema(conn: DuckDBConnection): Promise<void> {
  await conn.run(SCHEMA_SQL);
}

async function rows(conn: DuckDBConnection, sql: string): Promise<Record<string, unknown>[]> {
  const result = await conn.runAndReadAll(sql);
  return result.getRowObjectsJS() as Record<string, unknown>[];
}

async function seedActorAndMover(conn: DuckDBConnection): Promise<void> {
  await conn.run(`
    INSERT INTO actors (id, name, entity_type, tags, created_by)
    VALUES ('act-system-import', 'System import', 'system', ['system'], 'act-system-import')
  `);
  await conn.run(`
    INSERT INTO movers (id, start_at, end_at, short_text, long_text, type, created_by)
    VALUES (
      'm1',
      '2026-12-01T10:00:00Z',
      '2026-12-01T11:00:00Z',
      'Headline',
      'Long text for the mover',
      'announcement',
      'act-system-import'
    )
  `);
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.conn.closeSync();
    db.instance.closeSync();
  }
});

describe('schema-v3 DDL', () => {
  it('applies cleanly on two fresh in-memory databases', async () => {
    for (let i = 0; i < 2; i++) {
      const { conn } = await openMemoryDb();
      await applySchema(conn);
      const tables = await rows(
        conn,
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'main' ORDER BY table_name`
      );
      assert.deepEqual(
        tables.map((r) => String(r.table_name)),
        [...V3_TABLES].sort()
      );
    }
  });

  it('declares zero FOREIGN KEY constraints', async () => {
    const { conn } = await openMemoryDb();
    await applySchema(conn);
    const fks = await rows(
      conn,
      `SELECT table_name, constraint_text FROM duckdb_constraints()
       WHERE constraint_type = 'FOREIGN KEY'`
    );
    assert.equal(fks.length, 0, `expected 0 FOREIGN KEY rows, got ${JSON.stringify(fks)}`);
  });

  it('rejects an invalid staging value and accepts NULL and each allowed value', async () => {
    const { conn } = await openMemoryDb();
    await applySchema(conn);
    await seedActorAndMover(conn);

    await conn.run(`UPDATE movers SET staging = NULL WHERE id = 'm1'`);
    const live = await rows(conn, `SELECT staging FROM movers WHERE id = 'm1'`);
    assert.equal(live[0]?.staging ?? null, null);

    for (const value of STAGING_VALUES) {
      await conn.run(`UPDATE movers SET staging = '${value}' WHERE id = 'm1'`);
      const got = await rows(conn, `SELECT staging FROM movers WHERE id = 'm1'`);
      assert.equal(got[0]?.staging, value);
    }

    await assert.rejects(
      () => conn.run(`UPDATE movers SET staging = 'live' WHERE id = 'm1'`),
      /CHECK constraint failed/
    );
    await assert.rejects(
      () => conn.run(`UPDATE movers SET staging = 'bogus' WHERE id = 'm1'`),
      /CHECK constraint failed/
    );
  });

  it('gives every table the six audit columns plus staging and staging_note', async () => {
    const { conn } = await openMemoryDb();
    await applySchema(conn);

    for (const table of V3_TABLES) {
      const cols = await rows(
        conn,
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'main' AND table_name = '${table}'
         ORDER BY ordinal_position`
      );
      const names = cols.map((r) => String(r.column_name));
      for (const required of [...AUDIT_COLUMNS, 'staging', 'staging_note']) {
        assert.ok(names.includes(required), `${table} is missing ${required}`);
      }
      assert.deepEqual(
        names.slice(-6),
        [...AUDIT_COLUMNS],
        `${table} must end with the six audit columns`
      );
      assert.deepEqual(
        names.slice(-8, -6),
        ['staging', 'staging_note'],
        `${table} must place staging and staging_note just before the audit block`
      );
    }
  });

  it('has no column whose name starts with edited', async () => {
    const { conn } = await openMemoryDb();
    await applySchema(conn);
    const edited = await rows(
      conn,
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'main' AND column_name LIKE 'edited%'`
    );
    assert.equal(edited.length, 0, `edited_* columns found: ${JSON.stringify(edited)}`);
  });

  it('updates movers.staging while a verified row references the mover and movers indexes exist', async () => {
    const { conn } = await openMemoryDb();
    await applySchema(conn);
    await seedActorAndMover(conn);
    await conn.run(`
      INSERT INTO verified (
        id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by
      ) VALUES (
        'ver-m1', 'm1', 80, 'confirmed', 'Confirmed', 'Evidence summary',
        'act-system-import', 'act-system-import'
      )
    `);

    const indexes = await rows(
      conn,
      `SELECT index_name FROM duckdb_indexes()
       WHERE table_name = 'movers' ORDER BY index_name`
    );
    const indexNames = indexes.map((r) => String(r.index_name));
    assert.ok(indexNames.includes('idx_movers_start_at'), 'idx_movers_start_at must exist');
    assert.ok(indexNames.includes('idx_movers_end_at'), 'idx_movers_end_at must exist');

    await conn.run(`UPDATE movers SET staging = 'review' WHERE id = 'm1'`);
    const updated = await rows(conn, `SELECT staging FROM movers WHERE id = 'm1'`);
    assert.equal(updated[0]?.staging, 'review');

    const stillThere = await rows(conn, `SELECT id_mover FROM verified WHERE id = 'ver-m1'`);
    assert.equal(stillThere[0]?.id_mover, 'm1');
  });
});
