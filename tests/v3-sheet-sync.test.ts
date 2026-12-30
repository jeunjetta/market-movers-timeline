/**
 * V3 incremental sync tests (#204). In-memory DuckDB fixtures only.
 * MotherDuck is never contacted.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { PRICE_BARS_DDL } from '../server/duckdb-store.js';
import { applyV3Schema, loadV3Tabs, type V3TabData } from '../server/v3-sheet-loader.js';
import {
  formatSyncSummary,
  parseSyncCliArgs,
  runSyncCli,
  runV3Sync,
  syncV3Tabs,
  SyncError,
  type SyncSqlConnection,
} from '../server/v3-sheet-sync.js';
import {
  isMotherDuckTarget,
  resolveOperatorDbPath,
} from '../server/v3-sheet-source.js';

type MemoryDb = {
  instance: DuckDBInstance;
  conn: DuckDBConnection;
};

const openDbs: MemoryDb[] = [];
const temps: string[] = [];
const loadedAt = new Date('2026-12-30T00:00:00Z');

function asSyncConn(conn: DuckDBConnection): SyncSqlConnection {
  return {
    run: (sql, values, types) => conn.run(sql, values as never, types as never),
    runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
  };
}

async function openMemoryDb(): Promise<MemoryDb> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  await conn.run("SET TimeZone='UTC'");
  await applyV3Schema(conn);
  const db = { instance, conn };
  openDbs.push(db);
  return db;
}

async function rows(conn: DuckDBConnection | SyncSqlConnection, sql: string): Promise<Record<string, unknown>[]> {
  const result = await conn.runAndReadAll(sql);
  return result.getRowObjectsJS() as Record<string, unknown>[];
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.conn.closeSync();
    db.instance.closeSync();
  }
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function baseTabs(): V3TabData {
  return {
    actors: [
      { id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'high', created_by: '', staging: '', staging_note: '' },
    ],
    movers: [
      {
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Fed rate hike',
        long_text: 'Federal Reserve raises rates',
        type: 'announcement',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ],
    event_groups: [
      {
        id: 'g1',
        short_text: 'December macro',
        long_text: 'Macro week',
        group_type: 'narrative',
        start_at: '2026-12-01T00:00:00Z',
        end_at: '2026-12-02T00:00:00Z',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ],
    price_move: [
      {
        id: 'pm1',
        ticker: 'BTC-USD',
        start_at: '2026-12-01T10:00:00+00:00',
        end_at: '2026-12-01T11:00:00Z',
        price_before: '50000',
        price_after: '49000',
        created_by: 'Shiny Coin',
        staging: '',
        staging_note: '',
      },
    ],
    verified: [
      {
        id_mover: 'm1',
        id_verifier: 'act-market-hound',
        created_at: '2026-12-01T12:00:00Z',
        verified_by: 'Market Hound',
        confidence: '90',
        conclusion: 'confirmed',
        short_text: 'Verified',
        long_text: 'Verification details',
        staging: '',
        staging_note: '',
      },
    ],
    links: [
      {
        id: 'l1',
        from_id: 'pm1',
        from_type: 'price_move',
        to_id: 'm1',
        to_type: 'mover',
        type: 'triggered_by',
        skew: 'negative',
        confidence: '80',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
      {
        id: 'l2',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'act-fed',
        to_type: 'actor',
        type: 'involves',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
      {
        id: 'l3',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'g1',
        to_type: 'event_group',
        type: 'member_of',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ],
    sources: [
      {
        id: 'src-001',
        target_id: 'm1',
        target_type: 'mover',
        url: 'https://www.federalreserve.gov/release',
        source_type: 'article',
        title: 'Canonical title',
        published_at: '2026-12-01T10:00:00Z',
        created_by: '',
        staging: '',
        staging_note: '',
      },
    ],
  };
}

function writeTabs(dir: string, tabs: V3TabData = baseTabs()): void {
  const headers: Record<string, string[]> = {
    actors: ['id', 'name', 'entity_type', 'credibility', 'created_by', 'staging', 'staging_note'],
    movers: ['id', 'start_at', 'short_text', 'long_text', 'type', 'created_by', 'staging', 'staging_note'],
    event_groups: ['id', 'short_text', 'long_text', 'group_type', 'start_at', 'end_at', 'created_by', 'staging', 'staging_note'],
    price_move: ['id', 'ticker', 'start_at', 'end_at', 'price_before', 'price_after', 'created_by', 'staging', 'staging_note'],
    verified: ['id_mover', 'created_at', 'verified_by', 'confidence', 'conclusion', 'short_text', 'long_text', 'staging', 'staging_note'],
    links: ['id', 'from_id', 'from_type', 'to_id', 'to_type', 'type', 'skew', 'confidence', 'created_by', 'staging', 'staging_note'],
    sources: ['id', 'target_id', 'target_type', 'url', 'source_type', 'title', 'published_at', 'created_by', 'staging', 'staging_note'],
  };
  for (const [tab, cols] of Object.entries(headers)) {
    const lines = [cols.join(',')];
    for (const row of tabs[tab as keyof V3TabData] ?? []) {
      lines.push(cols.map((col) => String(row[col] ?? '')).join(','));
    }
    fs.writeFileSync(path.join(dir, `${tab}.csv`), lines.join('\n'));
  }
}

describe('v3 incremental sync', () => {
  it('inserts new rows into empty editorial tables', async () => {
    const { conn } = await openMemoryDb();
    const result = await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.movers.inserted, 1);
    assert.equal(result.counts.actors.inserted, 4);
    assert.equal(Number((await rows(conn, 'SELECT count(*) AS n FROM movers'))[0]?.n), 1);
    assert.equal(Number((await rows(conn, 'SELECT count(*) AS n FROM edges'))[0]?.n), 4);
  });

  it('updates a changed row and leaves matching rows untouched', async () => {
    const { conn } = await openMemoryDb();
    const first = await loadV3Tabs(conn, baseTabs(), { loadedAt });
    assert.equal(first.success, true, first.errors.map((error) => error.message).join(' | '));
    const before = await rows(conn, `SELECT short_text, created_at FROM movers WHERE id = 'm1'`);
    const tabs = baseTabs();
    tabs.movers![0]!.short_text = 'Fed rate hike revised';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt: new Date('2026-12-30T01:00:00Z') });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.movers.updated, 1);
    assert.equal(result.counts.movers.unchanged, 0);
    assert.equal(result.counts.actors.unchanged, 4);
    assert.equal(result.counts.edges.unchanged, 4);
    const after = await rows(conn, `SELECT short_text, created_at FROM movers WHERE id = 'm1'`);
    assert.equal(after[0]?.short_text, 'Fed rate hike revised');
    assert.equal(String(after[0]?.created_at), String(before[0]?.created_at));
  });

  it('reports unchanged rows on a second identical sync', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const snapshot = await rows(conn, `SELECT id, short_text, created_at, updated_at FROM movers`);
    const result = await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt: new Date('2026-12-30T02:00:00Z') });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.movers.unchanged, 1);
    assert.equal(result.counts.movers.inserted, 0);
    assert.equal(result.counts.movers.updated, 0);
    const again = await rows(conn, `SELECT id, short_text, created_at, updated_at FROM movers`);
    assert.deepEqual(again, snapshot);
  });

  it('retires staging=delete rows and hides touching edges', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    tabs.links = (tabs.links ?? []).map((edge) => ({ ...edge, staging: 'delete' }));
    tabs.sources![0]!.staging = 'delete';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.movers.retired, 1);
    const mover = await rows(conn, `SELECT staging FROM movers WHERE id = 'm1'`);
    assert.equal(mover[0]?.staging, 'delete');
    const liveEdges = await rows(conn, `SELECT id FROM edges WHERE staging IS NULL`);
    assert.equal(liveEdges.length, 0);
    const publicMover = await rows(conn, `SELECT id FROM movers WHERE staging IS NULL`);
    assert.equal(publicMover.length, 0);
  });

  it('leaves an already-retired node and its touching edges unchanged on a second identical sync', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    const first = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(first.success, true, first.errors.join(' | '));
    assert.equal(first.counts.movers.retired, 1);
    assert.ok(first.counts.edges.retired >= 1);
    const liveAfterFirst = await rows(conn, `SELECT id FROM edges WHERE staging IS NULL`);
    assert.equal(liveAfterFirst.length, 0);
    const edgeSnapshot = await rows(conn, `SELECT id, staging, created_at, updated_at FROM edges ORDER BY id`);
    const moverSnapshot = await rows(conn, `SELECT id, staging, short_text, created_at, updated_at FROM movers WHERE id = 'm1'`);
    const second = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt: new Date('2026-12-30T02:00:00Z') });
    assert.equal(second.success, true, second.errors.join(' | '));
    assert.equal(second.counts.movers.unchanged, 1);
    assert.equal(second.counts.movers.retired, 0);
    assert.equal(second.counts.movers.updated, 0);
    assert.equal(second.counts.edges.unchanged, 4);
    assert.equal(second.counts.edges.retired, 0);
    assert.equal(second.counts.edges.updated, 0);
    assert.equal(second.counts.edges.inserted, 0);
    assert.deepEqual(
      await rows(conn, `SELECT id, staging, created_at, updated_at FROM edges ORDER BY id`),
      edgeSnapshot
    );
    assert.deepEqual(
      await rows(conn, `SELECT id, staging, short_text, created_at, updated_at FROM movers WHERE id = 'm1'`),
      moverSnapshot
    );
  });

  it('dry-run and a real run count a new edge touching a retired node as retired', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const retired = baseTabs();
    retired.movers![0]!.staging = 'delete';
    const first = await syncV3Tabs(asSyncConn(conn), retired, { loadedAt });
    assert.equal(first.success, true, first.errors.join(' | '));
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    tabs.links!.push({
      id: 'l-new',
      from_id: 'pm1',
      from_type: 'price_move',
      to_id: 'm1',
      to_type: 'mover',
      type: 'other',
      created_by: 'Market Hound',
      staging: '',
      staging_note: '',
    });
    const dry = await syncV3Tabs(asSyncConn(conn), tabs, { dryRun: true, loadedAt });
    assert.equal(dry.success, true, dry.errors.join(' | '));
    assert.equal(dry.counts.edges.retired, 1);
    assert.equal(dry.counts.edges.inserted, 0);
    assert.equal((await rows(conn, `SELECT id FROM edges WHERE id = 'l-new'`)).length, 0);
    const real = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(real.success, true, real.errors.join(' | '));
    assert.equal(real.counts.edges.retired, dry.counts.edges.retired);
    assert.equal(real.counts.edges.inserted, dry.counts.edges.inserted);
    assert.equal((await rows(conn, `SELECT staging FROM edges WHERE id = 'l-new'`))[0]?.staging, 'delete');
  });

  it('dry-run reports changes without writing', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.movers![0]!.short_text = 'Dry-run headline';
    tabs.movers!.push({
      id: 'm2',
      start_at: '2026-12-03T10:00:00Z',
      short_text: 'New mover',
      long_text: 'A newly added mover',
      type: 'announcement',
      created_by: 'Market Hound',
      staging: '',
      staging_note: '',
    });
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { dryRun: true, loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.dryRun, true);
    assert.equal(result.counts.movers.updated, 1);
    assert.equal(result.counts.movers.inserted, 1);
    const stored = await rows(conn, `SELECT id, short_text FROM movers ORDER BY id`);
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.short_text, 'Fed rate hike');
  });

  it('blocks privacy-guard rows and writes nothing', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.movers![0]!.long_text = 'I bought 2 BTC yesterday';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, false);
    assert.match(result.errors.join(' | '), /personal portfolio\/trading data/);
    const stored = await rows(conn, `SELECT long_text FROM movers WHERE id = 'm1'`);
    assert.equal(stored[0]?.long_text, 'Federal Reserve raises rates');
  });

  it('rolls back when a write fails', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.movers![0]!.short_text = 'Should roll back';
    const wrapped: SyncSqlConnection = {
      run: async (sql, values, types) => {
        if (/UPDATE movers SET/i.test(sql)) throw new Error('forced write failure');
        return conn.run(sql, values as never, types as never);
      },
      runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
    };
    const result = await syncV3Tabs(wrapped, tabs, { loadedAt });
    assert.equal(result.success, false);
    assert.match(result.errors.join(' | '), /forced write failure/);
    const stored = await rows(conn, `SELECT short_text FROM movers WHERE id = 'm1'`);
    assert.equal(stored[0]?.short_text, 'Fed rate hike');
  });

  it('skips blank rows and never touches price_bars volume', async () => {
    const { conn } = await openMemoryDb();
    await conn.run(PRICE_BARS_DDL);
    await conn.run(
      `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
       VALUES ('BTC-USD', '1d', 1764547200000, 50000, 1234.5, 'coinbase', 1764547200000)`
    );
    const tabs = baseTabs();
    tabs.movers!.push({ id: '', start_at: '', short_text: '', long_text: '', type: '', created_by: '', staging: '', staging_note: '' });
    tabs.links!.push({ id: '', from_id: '', from_type: '', to_id: '', to_type: '', type: '', created_by: '', staging: '', staging_note: '' });
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.movers.skippedBlank, 1);
    assert.equal(result.counts.edges.skippedBlank, 1);
    const bars = await rows(conn, `SELECT volume, close FROM price_bars`);
    assert.equal(Number(bars[0]?.volume), 1234.5);
    assert.equal(Number(bars[0]?.close), 50000);
  });

  it('updates actor, group, price move, source, verified, and edge rows', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    const tabs = baseTabs();
    tabs.actors![0]!.name = 'Federal Reserve Board';
    tabs.event_groups![0]!.short_text = 'December macro revised';
    tabs.price_move![0]!.price_after = '48000';
    tabs.sources![0]!.title = 'Updated citation title';
    tabs.verified![0]!.short_text = 'Verified again';
    tabs.links![0]!.confidence = '70';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.actors.updated, 1);
    assert.equal(result.counts.event_groups.updated, 1);
    assert.equal(result.counts.price_move.updated, 1);
    assert.equal(result.counts.sources.updated, 1);
    assert.equal(result.counts.verified.updated, 1);
    assert.equal(result.counts.edges.updated, 2);
    assert.equal((await rows(conn, `SELECT name FROM actors WHERE id = 'act-fed'`))[0]?.name, 'Federal Reserve Board');
    assert.equal((await rows(conn, `SELECT context_title FROM edges WHERE id = 'cite-src-001'`))[0]?.context_title, 'Updated citation title');
  });

  it('cascades retire onto a live database edge omitted from the sheet', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    await conn.run(
      `INSERT INTO edges (
         id, from_id, from_type, to_id, to_type, type, staging, created_by, created_at
       ) VALUES ('l-extra', 'm1', 'mover', 'g1', 'event_group', 'other', NULL, 'act-system-import', '2026-12-01T10:00:00Z')`
    );
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    tabs.links = (tabs.links ?? []).map((edge) => ({ ...edge, staging: 'delete' }));
    tabs.sources![0]!.staging = 'delete';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    const extra = await rows(conn, `SELECT staging FROM edges WHERE id = 'l-extra'`);
    assert.equal(extra[0]?.staging, 'delete');
    assert.ok(result.counts.edges.retired >= 1);
  });

  it('rolls back when post-write validation fails', async () => {
    const { conn } = await openMemoryDb();
    await syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt });
    await conn.run(
      `INSERT INTO edges (
         id, from_id, from_type, to_id, to_type, type, staging, created_by, created_at
       ) VALUES ('l-orphan', 'missing-mover', 'mover', 'g1', 'event_group', 'other', NULL, 'act-system-import', '2026-12-01T10:00:00Z')`
    );
    const tabs = baseTabs();
    tabs.movers![0]!.short_text = 'Should not stick';
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, false);
    assert.match(result.errors.join(' | '), /Orphan edge/);
    assert.equal((await rows(conn, `SELECT short_text FROM movers WHERE id = 'm1'`))[0]?.short_text, 'Fed rate hike');
  });

  it('counts empty sheet objects as blank rows', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.actors!.push({});
    const result = await syncV3Tabs(asSyncConn(conn), tabs, { loadedAt });
    assert.equal(result.success, true, result.errors.join(' | '));
    assert.equal(result.counts.actors.skippedBlank, 1);
  });

  it('refuses to create missing tables', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const conn = await instance.connect();
    openDbs.push({ instance, conn });
    await assert.rejects(() => syncV3Tabs(asSyncConn(conn), baseTabs(), { loadedAt }), /never creates them/);
  });
});

describe('sync:v3 CLI guards', () => {
  it('parses sheet id, dry-run, and DUCKDB_PATH', () => {
    const parsed = parseSyncCliArgs(['--sheet-id', 'abcdefghij', '--dry-run'], {
      DUCKDB_PATH: './data/local.duckdb',
    });
    assert.equal(parsed.sheetId, 'abcdefghij');
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.db, './data/local.duckdb');
    assert.equal(resolveOperatorDbPath(undefined, { MOTHERDUCK_TOKEN: 'token-not-used' }), ':memory:');
    assert.throws(() => parseSyncCliArgs([], {}), SyncError);
    assert.throws(() => parseSyncCliArgs(['--help'], {}), /Usage: npm run sync:v3/);
    assert.throws(() => parseSyncCliArgs(['--dir', 'tabs', '--sheet-id', 'abcdefghij'], {}), /not both/);
    assert.throws(() => parseSyncCliArgs(['--nope', '--dir', 'tabs'], {}), /Unknown argument/);
    assert.throws(() => parseSyncCliArgs(['--db'], {}), /--db requires a value/);
    const inline = parseSyncCliArgs(['--dir=tabs', '--db=:memory:'], {});
    assert.equal(inline.dir, 'tabs');
    assert.equal(inline.db, ':memory:');
  });

  it('refuses MotherDuck unless --i-really-mean-prod is passed', async () => {
    const dir = tempDir('mmt-sync-guard-');
    writeTabs(dir);
    for (const target of ['md:market-movers-db', 'motherduck:market-movers-db']) {
      assert.equal(isMotherDuckTarget(target), true);
      const refused = await runSyncCli(['--dir', dir, '--db', target, '--dry-run'], {});
      assert.equal(refused.code, 1, target);
      assert.match(refused.stderr, /refusing MotherDuck target/);
    }
    const missing = await runSyncCli(
      ['--dir', dir, '--db', 'md:market-movers-db', '--i-really-mean-prod'],
      {}
    );
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /MOTHERDUCK_TOKEN is not set/);
  });

  it('does not open MotherDuck from a token when DUCKDB_PATH is unset', async () => {
    const dir = tempDir('mmt-sync-token-');
    writeTabs(dir);
    const result = await runSyncCli(['--dir', dir], { MOTHERDUCK_TOKEN: 'super-secret-motherduck-token-value' });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /never creates them|:memory:|missing/);
    assert.equal(result.stderr.includes('super-secret-motherduck-token-value'), false);
  });

  it('syncs a local file and prints per-table counts', async () => {
    const dir = tempDir('mmt-sync-cli-');
    writeTabs(dir);
    const dbPath = path.join(tempDir('mmt-sync-db-'), 'market.duckdb');
    const instance = await DuckDBInstance.create(dbPath);
    const conn = await instance.connect();
    await applyV3Schema(conn);
    conn.closeSync();
    instance.closeSync();

    const first = await runSyncCli(['--dir', dir, '--db', dbPath], {});
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /movers: inserted 1/);
    const dry = await runSyncCli(['--dir', dir, '--db', dbPath, '--dry-run'], {});
    assert.equal(dry.code, 0, dry.stderr || dry.stdout);
    assert.match(dry.stdout, /dry-run succeeded/);
    assert.match(dry.stdout, /movers: inserted 0 \/ updated 0 \/ unchanged 1/);
  });

  it('formats a failed summary', () => {
    const text = formatSyncSummary({
      success: false,
      dryRun: false,
      target: ':memory:',
      errors: ['movers row 2: boom'],
      counts: {
        actors: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        movers: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        event_groups: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        price_move: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        sources: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        verified: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
        edges: { inserted: 0, updated: 0, unchanged: 0, retired: 0, skippedBlank: 0 },
      },
    });
    assert.match(text, /failed/);
    assert.match(text, /boom/);
  });

  it('syncs a mocked MotherDuck target and redacts the token', async () => {
    const { conn } = await openMemoryDb();
    const dir = tempDir('mmt-sync-md-');
    writeTabs(dir);
    const token = 'super-secret-motherduck-token-value';
    const summary = await runV3Sync(
      { db: 'md:market-movers-db', dir, dryRun: false, iReallyMeanProd: true },
      {
        env: { MOTHERDUCK_TOKEN: token },
        loadedAt,
        openMotherDuck: async () => ({ conn: asSyncConn(conn), close() {} }),
      }
    );
    assert.equal(summary.success, true, summary.errors.join(' | '));
    const failed = await runSyncCli(
      ['--dir', dir, '--db', 'md:market-movers-db', '--i-really-mean-prod'],
      { MOTHERDUCK_TOKEN: token },
      {
        openMotherDuck: async () => {
          throw new Error(`connect failed motherduck_token=${token}`);
        },
      }
    );
    assert.equal(failed.code, 1);
    assert.equal(failed.stderr.includes(token), false);
    assert.match(failed.stderr, /\[redacted\]/);
  });

  it('fails when the local database file is missing', async () => {
    const dir = tempDir('mmt-sync-missing-db-');
    writeTabs(dir);
    const result = await runSyncCli(['--dir', dir, '--db', path.join(dir, 'missing.duckdb')], {});
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Database file not found/);
  });

  it('loads a sheet id through fetchImpl', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    const csv: Record<string, string> = {};
    const dir = tempDir('mmt-sync-sheet-');
    writeTabs(dir, tabs);
    for (const tab of ['actors', 'movers', 'verified', 'price_move', 'event_groups', 'links', 'sources']) {
      csv[tab] = fs.readFileSync(path.join(dir, `${tab}.csv`), 'utf8');
    }
    const summary = await runV3Sync(
      { db: ':memory:', sheetId: 'abcdefghij', dryRun: false, iReallyMeanProd: false },
      {
        loadedAt,
        openLocal: async () => ({ conn: asSyncConn(conn), close() {} }),
        fetchImpl: async (url) => {
          const tab = new URL(String(url)).searchParams.get('sheet') ?? '';
          return new Response(csv[tab] ?? '', { status: 200, headers: { 'content-type': 'text/csv' } });
        },
      }
    );
    assert.equal(summary.success, true, summary.errors.join(' | '));
    assert.equal(summary.counts.movers.inserted, 1);
  });
});
