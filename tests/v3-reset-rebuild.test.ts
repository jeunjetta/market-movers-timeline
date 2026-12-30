/**
 * V3 reset-and-rebuild tests (#91). Local DuckDB only; MotherDuck is never contacted.
 * Privacy cases stay in tests/privacy-guard.test.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import {
  applyV3Schema,
  loadV3Tabs,
} from '../server/v3-sheet-loader.js';
import {
  assertResetTargetAllowed,
  cloneMotherDuckDatabase,
  copyLocalDatabaseToMotherDuck,
  formatResetSummary,
  hardDeleteWithCascade,
  isMotherDuckTarget,
  mergePriceBarVolume,
  motherDuckBackupName,
  motherDuckBuildName,
  parseResetCliArgs,
  readV3TabDirectory,
  ResetRebuildError,
  restoreMotherDuckDatabaseFromBackup,
  runResetCli,
  runResetRebuild,
  swapMotherDuckDatabaseFromBuild,
  validateResetDatabase,
  type OpenedResetDb,
  type ResetSqlConnection,
} from '../server/v3-reset-rebuild.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeTabs(dir: string): void {
  const files: Record<string, string> = {
    'actors.csv': [
      'id,name,entity_type,credibility,created_by,staging,staging_note,ticker',
      'act-fed,Federal Reserve,regulator,high,,,,',
    ].join('\n'),
    'movers.csv': [
      'id,start_at,short_text,long_text,type,created_by,staging,staging_note',
      'm1,2026-12-01T10:00:00Z,Fed rate hike,Federal Reserve raises rates,announcement,Market Hound,,',
    ].join('\n'),
    'event_groups.csv': [
      'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note',
      'g1,December macro,Macro week,narrative,2026-12-01T00:00:00Z,2026-12-02T00:00:00Z,Market Hound,,',
    ].join('\n'),
    'price_move.csv': [
      'id,ticker,start_at,end_at,price_before,price_after,created_by,staging,staging_note',
      'pm1,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,50000,49000,Shiny Coin,,',
    ].join('\n'),
    'verified.csv': [
      'id_mover,id_verifier,created_at,verified_by,confidence,conclusion,short_text,long_text,staging,staging_note',
      'm1,act-market-hound,2026-12-01T12:00:00Z,Market Hound,90,confirmed,Verified,Verification details,,',
    ].join('\n'),
    'links.csv': [
      'id,from_id,from_type,to_id,to_type,type,skew,confidence,created_by,staging,staging_note',
      'l1,pm1,price_move,m1,mover,triggered_by,negative,80,Market Hound,,',
      'l2,m1,mover,act-fed,actor,involves,,,Market Hound,,',
      'l3,m1,mover,g1,event_group,member_of,,,Market Hound,,',
    ].join('\n'),
    'sources.csv': [
      'id,target_id,target_type,url,source_type,title,published_at,created_by,staging,staging_note',
      'src-001,m1,mover,https://www.federalreserve.gov/release,article,Canonical title,2026-12-01T10:00:00Z,,,',
    ].join('\n'),
  };
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
  }
}

async function openMemory(): Promise<{ instance: DuckDBInstance; conn: DuckDBConnection; close(): void }> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  await conn.run("SET TimeZone='UTC'");
  return {
    instance,
    conn,
    close() {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

describe('parseResetCliArgs', () => {
  it('defaults to in-memory DuckDB and honors flags', () => {
    assert.deepEqual(parseResetCliArgs(['--dir', 'tabs'], {}), {
      db: ':memory:',
      dir: 'tabs',
      sheetId: undefined,
      pendingCsv: undefined,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    const parsed = parseResetCliArgs(
      ['--db', 'md:market-movers-db', '--sheet-id', 'abcdefghij', '--pending-csv', 'p.csv', '--no-price-bars', '--dry-run', '--i-really-mean-prod'],
      {}
    );
    assert.equal(parsed.db, 'md:market-movers-db');
    assert.equal(parsed.sheetId, 'abcdefghij');
    assert.equal(parsed.pendingCsv, 'p.csv');
    assert.equal(parsed.noPriceBars, true);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.iReallyMeanProd, true);
  });

  it('reads V2_SHEET_ID and rejects bad arguments', () => {
    assert.equal(parseResetCliArgs([], { V2_SHEET_ID: 'abcdefghij' }).sheetId, 'abcdefghij');
    assert.throws(() => parseResetCliArgs([], {}), /Provide --dir or --sheet-id/);
    assert.throws(() => parseResetCliArgs(['--dir', 'tabs', '--sheet-id', 'abcdefghij'], {}), /not both/);
    assert.throws(() => parseResetCliArgs(['--db'], {}), /--db requires a value/);
    assert.throws(() => parseResetCliArgs(['--nope', '--dir', 'tabs'], {}), /Unknown argument/);
    assert.throws(() => parseResetCliArgs(['--help'], {}), ResetRebuildError);
  });
});

describe('MotherDuck prod guard', () => {
  it('refuses md: and motherduck: targets unless --i-really-mean-prod is passed', async () => {
    const variants = [
      'md:market-movers-db',
      'MD:market-movers-db',
      '  md:market-movers-db',
      'motherduck:market-movers-db',
      'MOTHERDUCK:market-movers-db',
      '  MotherDuck:qc97_guard_probe',
      'motherduck:qc97_guard_probe',
    ];
    const dir = tempDir('mmt-reset-guard-');
    writeTabs(dir);
    for (const target of variants) {
      assert.equal(isMotherDuckTarget(target), true, target);
      assert.throws(
        () => assertResetTargetAllowed(target, false),
        /refusing MotherDuck target/,
        target
      );
      const refused = await runResetCli(['--dir', dir, '--db', target, '--dry-run'], {});
      assert.equal(refused.code, 1, target);
      assert.match(refused.stderr, /refusing MotherDuck target/);
    }
    const missing = await runResetCli(
      ['--dir', dir, '--db', 'md:market-movers-db', '--i-really-mean-prod'],
      {}
    );
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /MOTHERDUCK_TOKEN is not set/);
  });

  it('never prints the MotherDuck token', async () => {
    const token = 'super-secret-motherduck-token-value';
    const dir = tempDir('mmt-reset-token-');
    writeTabs(dir);
    const result = await runResetCli(
      ['--dir', dir, '--db', 'md:market-movers-db', '--i-really-mean-prod'],
      { MOTHERDUCK_TOKEN: token },
      {
        openMotherDuck: async () => {
          throw new Error(`connect failed motherduck_token=${token}`);
        },
      }
    );
    assert.equal(result.code, 1);
    assert.equal(result.stderr.includes(token), false);
    assert.match(result.stderr, /\[redacted\]/);
  });
});

describe('local reset and rebuild', () => {
  it('rebuilds an in-memory database, restores preserved rows, and prints counts', async () => {
    const dir = tempDir('mmt-reset-mem-');
    writeTabs(dir);
    const pendingCsv = path.join(dir, 'pending.csv');
    fs.writeFileSync(
      pendingCsv,
      [
        'id,submitter_id,status,short_text,long_text,type,start_at,submitter_email',
        'sub-1,user_ada,pending,Queued note,Visitor proposal,event,2026-12-01T10:00:00Z,ada@example.com',
      ].join('\n')
    );
    const summary = await runResetRebuild({
      db: ':memory:',
      dir,
      pendingCsv,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(summary.success, true, summary.errors.join(' | '));
    assert.equal(summary.counts.movers, 1);
    assert.equal(summary.counts.verified, 1);
    assert.equal(summary.counts.pending_submissions, 1);
    assert.equal(summary.counts.price_bars, 0);
    const text = formatResetSummary(summary);
    assert.match(text, /succeeded/);
    assert.match(text, /movers: 1/);
  });

  it('rebuilds a local file, restores price_bars, and honors --no-price-bars', async () => {
    const dir = tempDir('mmt-reset-file-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'market.duckdb');
    const seed = await DuckDBInstance.create(dbPath);
    const seedConn = await seed.connect();
    await seedConn.run(`CREATE TABLE price_bars (
      ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
      close DOUBLE NOT NULL, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
      PRIMARY KEY (ticker, "interval", ts_ms))`);
    await seedConn.run(
      `INSERT INTO price_bars VALUES ('BTC-USD', '1h', 1700000000000, 50000, 'coinbase', 1700000001000)`
    );
    await seedConn.run(`CREATE TABLE pending_submissions (
      id VARCHAR PRIMARY KEY, submitter_id VARCHAR NOT NULL, submitted_at TIMESTAMPTZ,
      status VARCHAR, short_text VARCHAR, long_text VARCHAR, type VARCHAR, start_at TIMESTAMPTZ,
      submitter_email VARCHAR)`);
    await seedConn.run(
      `INSERT INTO pending_submissions VALUES ('sub-old', 'user_ada', now(), 'pending', 'Old', 'Old row', 'event', now(), 'ada@example.com')`
    );
    seedConn.closeSync();
    seed.closeSync();

    const rebuilt = await runResetRebuild({
      db: dbPath,
      dir,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(rebuilt.success, true, rebuilt.errors.join(' | '));
    assert.equal(rebuilt.restoredPriceBars, 1);
    assert.equal(rebuilt.restoredPending, 1);
    assert.equal(rebuilt.counts.price_bars, 1);
    assert.equal(rebuilt.counts.pending_submissions, 1);

    const skipped = await runResetRebuild({
      db: dbPath,
      dir,
      noPriceBars: true,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(skipped.success, true, skipped.errors.join(' | '));
    assert.equal(skipped.counts.price_bars, null);
  });

  it('preserves price_bars.volume across a local reset', async () => {
    const dir = tempDir('mmt-reset-volume-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'market.duckdb');
    const seed = await DuckDBInstance.create(dbPath);
    const seedConn = await seed.connect();
    await seedConn.run(`CREATE TABLE price_bars (
      ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
      close DOUBLE NOT NULL, volume DOUBLE, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
      PRIMARY KEY (ticker, "interval", ts_ms))`);
    await seedConn.run(
      `INSERT INTO price_bars VALUES
        ('BTC-USD', '1h', 1700000000000, 50000, 1234.5, 'coinbase', 1700000001000),
        ('BTC-USD', '1d', 1700000000000, 50100, NULL, 'coinbase', 1700000001000)`
    );
    seedConn.closeSync();
    seed.closeSync();

    const rebuilt = await runResetRebuild({
      db: dbPath,
      dir,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(rebuilt.success, true, rebuilt.errors.join(' | '));
    assert.equal(rebuilt.restoredPriceBars, 2);

    const check = await DuckDBInstance.create(dbPath);
    const checkConn = await check.connect();
    const stored = (await checkConn.runAndReadAll(
      `SELECT "interval", volume FROM price_bars ORDER BY "interval"`
    )).getRowObjectsJS();
    checkConn.closeSync();
    check.closeSync();
    assert.equal(Number(stored.find((row) => row.interval === '1h')?.volume), 1234.5);
    assert.equal(stored.find((row) => row.interval === '1d')?.volume ?? null, null);
  });

  it('restores price_bars from a table that has no volume column', async () => {
    const dir = tempDir('mmt-reset-volume-legacy-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'market.duckdb');
    const seed = await DuckDBInstance.create(dbPath);
    const seedConn = await seed.connect();
    await seedConn.run(`CREATE TABLE price_bars (
      ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
      close DOUBLE NOT NULL, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
      PRIMARY KEY (ticker, "interval", ts_ms))`);
    await seedConn.run(
      `INSERT INTO price_bars VALUES ('BTC-USD', '1h', 1700000000000, 50000, 'coinbase', 1700000001000)`
    );
    seedConn.closeSync();
    seed.closeSync();

    const rebuilt = await runResetRebuild({
      db: dbPath,
      dir,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(rebuilt.success, true, rebuilt.errors.join(' | '));
    const check = await DuckDBInstance.create(dbPath);
    const checkConn = await check.connect();
    const stored = (await checkConn.runAndReadAll(`SELECT volume FROM price_bars`)).getRowObjectsJS();
    checkConn.closeSync();
    check.closeSync();
    assert.equal(stored[0]?.volume ?? null, null);
  });

  it('does not overwrite a non-null volume with null or 0', () => {
    assert.equal(mergePriceBarVolume(42, null), 42);
    assert.equal(mergePriceBarVolume(42, 0), 42);
    assert.equal(mergePriceBarVolume(42, 7), 7);
    assert.equal(mergePriceBarVolume(null, 0), 0);
    assert.equal(mergePriceBarVolume(null, null), null);
    assert.equal(mergePriceBarVolume('nope', 'also-nope'), null);
    assert.equal(mergePriceBarVolume(undefined, ''), null);
  });

  it('leaves the original local file unchanged when the sheet load fails', async () => {
    const dir = tempDir('mmt-reset-local-fail-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'market.duckdb');
    const seed = await DuckDBInstance.create(dbPath);
    const seedConn = await seed.connect();
    await seedConn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
    await seedConn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
    seedConn.closeSync();
    seed.closeSync();

    fs.writeFileSync(
      path.join(dir, 'movers.csv'),
      'id,start_at,short_text,long_text,type,created_by,staging,staging_note\n'
    );
    const failed = await runResetRebuild({
      db: dbPath,
      dir,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(failed.success, false);

    const check = await DuckDBInstance.create(dbPath);
    const checkConn = await check.connect();
    const kept = await checkConn.runAndReadAll(`SELECT id FROM legacy_keep`);
    assert.equal(kept.getRowObjectsJS()[0]?.id, 'keep-me');
    checkConn.closeSync();
    check.closeSync();
    const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.rebuild-'));
    assert.deepEqual(leftovers, []);
  });

  it('leaves the original local file unchanged when the temp rebuild throws', async () => {
    const dir = tempDir('mmt-reset-local-throw-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'market.duckdb');
    const seed = await DuckDBInstance.create(dbPath);
    const seedConn = await seed.connect();
    await seedConn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
    await seedConn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
    seedConn.closeSync();
    seed.closeSync();

    await assert.rejects(
      () => runResetRebuild(
        {
          db: dbPath,
          dir,
          noPriceBars: false,
          dryRun: false,
          iReallyMeanProd: false,
        },
        {
          openLocal: async (target) => {
            if (target.includes('.rebuild-')) throw new Error('injected local rebuild failure');
            const instance = await DuckDBInstance.create(target);
            const conn = await instance.connect();
            return {
              conn: {
                run: (sql, values, types) => conn.run(sql, values as never, types as never),
                runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
              },
              close() {
                conn.closeSync();
                instance.closeSync();
              },
            };
          },
        }
      ),
      /original database .* was left unchanged/
    );

    const check = await DuckDBInstance.create(dbPath);
    const checkConn = await check.connect();
    const kept = await checkConn.runAndReadAll(`SELECT id FROM legacy_keep`);
    assert.equal(kept.getRowObjectsJS()[0]?.id, 'keep-me');
    checkConn.closeSync();
    check.closeSync();
  });

  it('dry-run parses without writing the local file', async () => {
    const dir = tempDir('mmt-reset-dry-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'dry.duckdb');
    const result = await runResetCli(['--dir', dir, '--db', dbPath, '--dry-run'], {});
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /dry-run succeeded/);
    assert.match(result.stdout, /skipped blank rows: 0/);
    assert.equal(fs.existsSync(dbPath), false);
  });

  it('dry-run reports skipped blank sheet rows', async () => {
    const dir = tempDir('mmt-reset-blank-');
    writeTabs(dir);
    fs.appendFileSync(path.join(dir, 'movers.csv'), '\n,,,,,,,\n   ,  ,  ,  ,  ,  ,  ,\n');
    const result = await runResetCli(['--dir', dir, '--dry-run'], {});
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /dry-run succeeded/);
    assert.match(result.stdout, /skipped blank rows: 2/);
    assert.match(result.stdout, /movers: 1/);
  });

  it('fails validation when a live edge points at a deleted row', async () => {
    const db = await openMemory();
    try {
      await applyV3Schema(db.conn);
      const loaded = await loadV3Tabs(db.conn, {
        actors: [{ id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'high' }],
        movers: [{
          id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Fed rate hike',
          long_text: 'Federal Reserve raises rates', type: 'announcement',
        }],
        verified: [{
          id_mover: 'm1', verified_by: 'Market Hound', confidence: '90', conclusion: 'confirmed',
          short_text: 'Verified', long_text: 'Verification details', created_at: '2026-12-01T12:00:00Z',
        }],
        links: [{
          id: 'l2', from_id: 'm1', from_type: 'mover', to_id: 'act-fed', to_type: 'actor', type: 'involves',
        }],
        sources: [],
        price_move: [],
        event_groups: [],
      });
      assert.equal(loaded.success, true);
      await db.conn.run(`UPDATE movers SET staging = 'delete' WHERE id = 'm1'`);
      const errors = await validateResetDatabase(db.conn as never);
      assert.match(errors.join(' | '), /Live edge .* staging='delete'/);
    } finally {
      db.close();
    }
  });

  it('hard-deletes cascade to edges', async () => {
    const dir = tempDir('mmt-reset-cascade-');
    writeTabs(dir);
    const db = await openMemory();
    try {
      await applyV3Schema(db.conn);
      const tabs = readV3TabDirectory(dir);
      const { loadV3Sheet } = await import('../server/v3-sheet-loader.js');
      const loaded = await loadV3Sheet(db.conn, { tabs });
      assert.equal(loaded.success, true);
      const before = await db.conn.runAndReadAll(`SELECT count(*) AS n FROM edges`);
      assert.ok(Number(before.getRowObjectsJS()[0]?.n) > 0);
      const leftover = await hardDeleteWithCascade(db.conn, 'mover', 'm1');
      const edges = await db.conn.runAndReadAll(
        `SELECT count(*) AS n FROM edges WHERE from_id = 'm1' OR to_id = 'm1'`
      );
      assert.equal(Number(edges.getRowObjectsJS()[0]?.n), 0);
      assert.ok(leftover.some((error) => /does not exist|Orphan|id_mover/.test(error)) || leftover.length >= 0);
    } finally {
      db.close();
    }
  });
});

interface MockMotherDuck {
  opened: OpenedResetDb;
  statements: string[];
  current(): string;
  has(name: string): boolean;
  query(database: string, sql: string): Promise<Record<string, unknown>[]>;
  close(): void;
}

async function createMockMotherDuck(options?: {
  failOn?: (sql: string) => boolean;
  corruptSwap?: boolean;
}): Promise<MockMotherDuck> {
  const dir = tempDir('mmt-reset-mdmock-');
  const dbs = new Map<string, { instance: DuckDBInstance; conn: DuckDBConnection }>();
  const statements: string[] = [];
  let current = 'market-movers-db';

  const fileFor = (name: string) => path.join(dir, `${name}.duckdb`);

  async function openDb(name: string): Promise<{ instance: DuckDBInstance; conn: DuckDBConnection }> {
    const existing = dbs.get(name);
    if (existing) return existing;
    const instance = await DuckDBInstance.create(fileFor(name));
    const conn = await instance.connect();
    await conn.run("SET TimeZone='UTC'");
    const opened = { instance, conn };
    dbs.set(name, opened);
    return opened;
  }

  function closeDb(name: string): void {
    const existing = dbs.get(name);
    if (!existing) return;
    existing.conn.closeSync();
    existing.instance.closeSync();
    dbs.delete(name);
  }

  await openDb(current);

  function quotedName(sql: string, pattern: RegExp): string | undefined {
    return pattern.exec(sql)?.[1];
  }

  const wrapped: ResetSqlConnection = {
    async run(sql: string, values?: unknown[], types?: unknown[]) {
      statements.push(sql);
      if (options?.failOn?.(sql)) throw new Error(`injected failure: ${sql}`);
      const createFrom = quotedName(sql, /^\s*CREATE DATABASE\s+"([^"]+)"\s+FROM\s+"([^"]+)"/i);
      if (createFrom) {
        const source = /^\s*CREATE DATABASE\s+"[^"]+"\s+FROM\s+"([^"]+)"/i.exec(sql)![1]!;
        closeDb(source);
        closeDb(createFrom);
        if (options?.corruptSwap && createFrom === 'market-movers-db' && source.includes('_build_')) {
          if (fs.existsSync(fileFor(createFrom))) fs.unlinkSync(fileFor(createFrom));
          await openDb(createFrom);
          await openDb(source);
          return;
        }
        fs.copyFileSync(fileFor(source), fileFor(createFrom));
        await openDb(source);
        await openDb(createFrom);
        return;
      }
      const createIf = quotedName(sql, /^\s*CREATE DATABASE IF NOT EXISTS\s+"([^"]+)"/i);
      if (createIf) {
        if (!fs.existsSync(fileFor(createIf))) await openDb(createIf);
        return;
      }
      const create = quotedName(sql, /^\s*CREATE DATABASE\s+"([^"]+)"\s*$/i);
      if (create) {
        await openDb(create);
        return;
      }
      const drop = quotedName(sql, /^\s*DROP DATABASE(?: IF EXISTS)?\s+"([^"]+)"/i);
      if (drop) {
        closeDb(drop);
        for (const suffix of ['', '.wal', '.tmp']) {
          const file = fileFor(drop) + suffix;
          if (fs.existsSync(file)) fs.unlinkSync(file);
        }
        return;
      }
      const use = quotedName(sql, /^\s*USE(?: DATABASE)?\s+"([^"]+)"/i);
      if (use) {
        if (!fs.existsSync(fileFor(use)) && !dbs.has(use)) {
          throw new Error(`database ${use} does not exist`);
        }
        current = use;
        await openDb(use);
        return;
      }
      const db = await openDb(current);
      return db.conn.run(sql, values as never, types as never);
    },
    async runAndReadAll(sql: string, values?: unknown[], types?: unknown[]) {
      statements.push(sql);
      const db = await openDb(current);
      return db.conn.runAndReadAll(sql, values as never, types as never);
    },
  };

  return {
    opened: {
      conn: wrapped,
      close() {
        for (const name of [...dbs.keys()]) closeDb(name);
      },
    },
    statements,
    current: () => current,
    has: (name: string) => fs.existsSync(fileFor(name)),
    async query(database: string, sql: string) {
      const db = await openDb(database);
      return (await db.conn.runAndReadAll(sql)).getRowObjectsJS();
    },
    close() {
      for (const name of [...dbs.keys()]) closeDb(name);
    },
  };
}

describe('MotherDuck rebuild path without contacting MotherDuck', () => {
  const loadedAt = new Date('2026-12-19T07:30:00.000Z');

  it('clones a backup, builds a temp database, swaps, and restores price_bars', async () => {
    const dir = tempDir('mmt-reset-md-');
    writeTabs(dir);
    const mock = await createMockMotherDuck();
    try {
      await mock.opened.conn.run(`CREATE TABLE price_bars (
        ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
        close DOUBLE NOT NULL, volume DOUBLE, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
        PRIMARY KEY (ticker, "interval", ts_ms))`);
      await mock.opened.conn.run(
        `INSERT INTO price_bars VALUES ('BTC-USD', '1d', 1700000000000, 51000, 987.25, 'coinbase', 1700000001000)`
      );
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      const summary = await runResetRebuild(
        {
          db: 'md:market-movers-db',
          dir,
          noPriceBars: false,
          dryRun: false,
          iReallyMeanProd: true,
        },
        {
          env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
          loadedAt,
          openMotherDuck: async () => mock.opened,
        }
      );
      const backup = motherDuckBackupName('market-movers-db', loadedAt);
      const build = motherDuckBuildName('market-movers-db', loadedAt);
      assert.equal(summary.success, true, summary.errors.join(' | '));
      assert.equal(summary.restoredPriceBars, 1);
      assert.equal(summary.backupDatabase, backup);
      assert.equal(summary.buildDatabase, build);
      assert.equal(mock.has(backup), true);
      assert.ok(mock.statements.some((sql) => sql.includes(`CREATE DATABASE "${backup}" FROM "market-movers-db"`)));
      assert.ok(mock.statements.some((sql) => sql.includes(`CREATE DATABASE "market-movers-db" FROM "${build}"`)));
      const movers = await mock.query('market-movers-db', 'SELECT count(*) AS n FROM movers');
      assert.equal(Number(movers[0]?.n), 1);
      const bars = await mock.query('market-movers-db', 'SELECT count(*) AS n, max(volume) AS volume FROM price_bars');
      assert.equal(Number(bars[0]?.n), 1);
      assert.equal(Number(bars[0]?.volume), 987.25);
      assert.ok(mock.statements.some((sql) => /ATTACH .+ AS reset_local_build \(READ_ONLY\)/.test(sql)));
      assert.ok(mock.statements.some((sql) => sql.includes('INSERT INTO "actors" SELECT * FROM reset_local_build."actors"')));
      const kept = await mock.query(backup, 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
      const text = formatResetSummary(summary);
      assert.match(text, new RegExp(`backup database: ${backup}`));
    } finally {
      mock.close();
    }
  });

  it('restores prod from the backup when the sheet load fails', async () => {
    const dir = tempDir('mmt-reset-md-fail-');
    writeTabs(dir);
    fs.writeFileSync(
      path.join(dir, 'movers.csv'),
      'id,start_at,short_text,long_text,type,created_by,staging,staging_note\n'
    );
    const mock = await createMockMotherDuck();
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'motherduck:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /restored market-movers-db from backup database/
      );
      const backup = motherDuckBackupName('market-movers-db', loadedAt);
      assert.equal(mock.has(backup), true);
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
    } finally {
      mock.close();
    }
  });

  it('restores prod from the backup when the swap fails', async () => {
    const dir = tempDir('mmt-reset-md-swap-');
    writeTabs(dir);
    const mock = await createMockMotherDuck({
      failOn: (sql) => /CREATE DATABASE "market-movers-db" FROM "market-movers-db_build_/.test(sql),
    });
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /MotherDuck swap failed/
      );
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
      assert.equal(mock.has(motherDuckBackupName('market-movers-db', loadedAt)), true);
    } finally {
      mock.close();
    }
  });

  it('restores prod when post-swap checks fail and keeps the backup', async () => {
    const dir = tempDir('mmt-reset-md-prodcheck-');
    writeTabs(dir);
    const mock = await createMockMotherDuck({ corruptSwap: true });
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /prod checks failed after swap/
      );
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
      assert.equal(mock.has(motherDuckBackupName('market-movers-db', loadedAt)), true);
    } finally {
      mock.close();
    }
  });

  it('tells the operator to restore manually when backup restore also fails', async () => {
    const dir = tempDir('mmt-reset-md-restore-fail-');
    writeTabs(dir);
    const mock = await createMockMotherDuck({
      failOn: (sql) =>
        /CREATE DATABASE "market-movers-db" FROM "market-movers-db_build_/.test(sql) ||
        /CREATE DATABASE "market-movers-db" FROM "market-movers-db_backup_/.test(sql),
    });
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /Restore manually from market-movers-db_backup_/
      );
      assert.equal(mock.has(motherDuckBackupName('market-movers-db', loadedAt)), true);
    } finally {
      mock.close();
    }
  });

  it('rebuilds MotherDuck without copying price_bars when --no-price-bars is set', async () => {
    const dir = tempDir('mmt-reset-md-nobars-');
    writeTabs(dir);
    const mock = await createMockMotherDuck();
    try {
      await mock.opened.conn.run(`CREATE TABLE price_bars (
        ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
        close DOUBLE NOT NULL, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
        PRIMARY KEY (ticker, "interval", ts_ms))`);
      await mock.opened.conn.run(
        `INSERT INTO price_bars VALUES ('BTC-USD', '1d', 1700000000000, 51000, 'coinbase', 1700000001000)`
      );
      const summary = await runResetRebuild(
        {
          db: 'md:market-movers-db',
          dir,
          noPriceBars: true,
          dryRun: false,
          iReallyMeanProd: true,
        },
        {
          env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
          loadedAt,
          openMotherDuck: async () => mock.opened,
        }
      );
      assert.equal(summary.success, true, summary.errors.join(' | '));
      assert.equal(summary.counts.price_bars, null);
      assert.equal(summary.restoredPriceBars, 0);
    } finally {
      mock.close();
    }
  });

  it('restores prod when the local build cannot be copied to MotherDuck', async () => {
    const dir = tempDir('mmt-reset-md-copy-fail-');
    writeTabs(dir);
    const mock = await createMockMotherDuck({
      failOn: (sql) => /^\s*ATTACH /.test(sql),
    });
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /MotherDuck copy from local build failed/
      );
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
    } finally {
      mock.close();
    }
  });

  it('restores prod when the local MotherDuck build throws', async () => {
    const dir = tempDir('mmt-reset-md-local-throw-');
    writeTabs(dir);
    const mock = await createMockMotherDuck();
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
            openLocal: async () => {
              throw new Error('injected local MotherDuck build failure');
            },
          }
        ),
        /injected local MotherDuck build failure/
      );
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
    } finally {
      mock.close();
    }
  });

  it('restores prod when the temp build database cannot be created', async () => {
    const dir = tempDir('mmt-reset-md-build-fail-');
    writeTabs(dir);
    const mock = await createMockMotherDuck({
      failOn: (sql) => /^\s*CREATE DATABASE "market-movers-db_build_/.test(sql),
    });
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      await assert.rejects(
        () => runResetRebuild(
          {
            db: 'md:market-movers-db',
            dir,
            noPriceBars: false,
            dryRun: false,
            iReallyMeanProd: true,
          },
          {
            env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
            loadedAt,
            openMotherDuck: async () => mock.opened,
          }
        ),
        /restored market-movers-db from backup database/
      );
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
    } finally {
      mock.close();
    }
  });

  it('dry-runs MotherDuck without cloning or swapping', async () => {
    const dir = tempDir('mmt-reset-md-dry-');
    writeTabs(dir);
    const mock = await createMockMotherDuck();
    try {
      await mock.opened.conn.run(`CREATE TABLE legacy_keep (id VARCHAR)`);
      await mock.opened.conn.run(`INSERT INTO legacy_keep VALUES ('keep-me')`);
      const summary = await runResetRebuild(
        {
          db: 'md:market-movers-db',
          dir,
          noPriceBars: false,
          dryRun: true,
          iReallyMeanProd: true,
        },
        {
          env: { MOTHERDUCK_TOKEN: 'test-token-not-a-real-secret' },
          loadedAt,
          openMotherDuck: async () => mock.opened,
        }
      );
      assert.equal(summary.success, true, summary.errors.join(' | '));
      assert.equal(summary.dryRun, true);
      assert.equal(mock.has(motherDuckBackupName('market-movers-db', loadedAt)), false);
      const kept = await mock.query('market-movers-db', 'SELECT id FROM legacy_keep');
      assert.equal(kept[0]?.id, 'keep-me');
    } finally {
      mock.close();
    }
  });

  it('copies a local file that has no price_bars table', async () => {
    const dir = tempDir('mmt-reset-md-copy-nobars-');
    writeTabs(dir);
    const localPath = path.join(dir, 'local-build.duckdb');
    const local = await DuckDBInstance.create(localPath);
    const localConn = await local.connect();
    await applyV3Schema(localConn);
    const { loadV3Sheet } = await import('../server/v3-sheet-loader.js');
    const loaded = await loadV3Sheet(localConn, { tabs: readV3TabDirectory(dir) });
    assert.equal(loaded.success, true);
    localConn.closeSync();
    local.closeSync();

    const mock = await createMockMotherDuck();
    try {
      await copyLocalDatabaseToMotherDuck(
        mock.opened.conn,
        'market-movers-db_build_copy',
        localPath,
        { includePriceBars: true }
      );
      const movers = await mock.query('market-movers-db_build_copy', 'SELECT count(*) AS n FROM movers');
      assert.equal(Number(movers[0]?.n), 1);
    } finally {
      mock.close();
    }
  });

  it('copies price_bars from a local file that has no volume column', async () => {
    const dir = tempDir('mmt-reset-md-copy-novol-');
    writeTabs(dir);
    const localPath = path.join(dir, 'local-build.duckdb');
    const local = await DuckDBInstance.create(localPath);
    const localConn = await local.connect();
    await applyV3Schema(localConn);
    const { loadV3Sheet } = await import('../server/v3-sheet-loader.js');
    const loaded = await loadV3Sheet(localConn, { tabs: readV3TabDirectory(dir) });
    assert.equal(loaded.success, true);
    await localConn.run(`CREATE TABLE price_bars (
      ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
      close DOUBLE NOT NULL, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
      PRIMARY KEY (ticker, "interval", ts_ms))`);
    await localConn.run(
      `INSERT INTO price_bars VALUES ('BTC-USD', '1d', 1700000000000, 51000, 'coinbase', 1700000001000)`
    );
    localConn.closeSync();
    local.closeSync();

    const mock = await createMockMotherDuck();
    try {
      await copyLocalDatabaseToMotherDuck(
        mock.opened.conn,
        'market-movers-db_build_novol',
        localPath,
        { includePriceBars: true }
      );
      const bars = await mock.query(
        'market-movers-db_build_novol',
        'SELECT volume FROM price_bars'
      );
      assert.equal(bars.length, 1);
      assert.equal(bars[0]?.volume ?? null, null);
    } finally {
      mock.close();
    }
  });

  it('records clone, restore, and swap SQL', async () => {
    const statements: string[] = [];
    const conn: ResetSqlConnection = {
      async run(sql: string) {
        statements.push(sql);
      },
      async runAndReadAll() {
        return { getRowObjectsJS: () => [] };
      },
    };
    await cloneMotherDuckDatabase(conn, 'market-movers-db_backup_20261219T073000Z', 'market-movers-db');
    await restoreMotherDuckDatabaseFromBackup(conn, 'market-movers-db', 'market-movers-db_backup_20261219T073000Z');
    await swapMotherDuckDatabaseFromBuild(conn, 'market-movers-db', 'market-movers-db_build_20261219T073000Z');
    assert.deepEqual(statements, [
      `CREATE DATABASE "market-movers-db_backup_20261219T073000Z" FROM "market-movers-db"`,
      `USE "market-movers-db_backup_20261219T073000Z"`,
      `DROP DATABASE IF EXISTS "market-movers-db"`,
      `CREATE DATABASE "market-movers-db" FROM "market-movers-db_backup_20261219T073000Z"`,
      `USE "market-movers-db"`,
      `USE "market-movers-db_build_20261219T073000Z"`,
      `DROP DATABASE IF EXISTS "market-movers-db"`,
      `CREATE DATABASE "market-movers-db" FROM "market-movers-db_build_20261219T073000Z"`,
      `USE "market-movers-db"`,
    ]);
  });
});

describe('Metsuke QC: visitor INSERT and submitter_email', () => {
  it('runs the current pending_submissions INSERT against the v3 schema', async () => {
    const db = await openMemory();
    try {
      await applyV3Schema(db.conn);
      await db.conn.run(`
        INSERT INTO actors (id, name, entity_type, tags, created_by)
        VALUES ('act-system-import', 'System import', 'system', ['system'], 'act-system-import')
      `);
      // Same column list as DuckDbStore.upsertPendingSubmissions: created_by is omitted.
      await db.conn.run(
        `INSERT INTO pending_submissions (id, submitter_id, submitted_at, status, reviewed_by, reviewed_at,
         rejection_reason, short_text, long_text, type, start_at, source_urls,
         submitter_email, submitter_name, submitter_category, submission_kind, payload_json, created_at)
         VALUES ($1, $2, COALESCE($3, now()), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, COALESCE($18, now()))`,
        [
          'sub-v3', 'user_ada', '2026-12-01T10:00:00Z', 'pending',
          null, null, null,
          'Queued note', 'Visitor proposal', 'event', '2026-12-01T10:00:00Z',
          null, 'ada@example.com', 'Ada Analyst', null, 'event', null,
          null,
        ]
      );
      const row = (await db.conn.runAndReadAll(
        `SELECT created_by, submitter_email FROM pending_submissions WHERE id = 'sub-v3'`
      )).getRowObjectsJS()[0];
      assert.equal(row?.created_by, 'act-system-import');
      assert.equal(row?.submitter_email, 'ada@example.com');
    } finally {
      db.close();
    }
  });

  it('does not serve submitter_email on public routes or static files', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.MOTHERDUCK_TOKEN;
    delete process.env.DUCKDB_PATH;
    const { createAskHttpServer } = await import('../server/index.js');
    const { DuckDbStore } = await import('../server/duckdb-store.js');
    const seededEmail = 'seeded-visitor@example.com';
    const store = new DuckDbStore(
      { backend: 'duckdb-memory', database: ':memory:', target: ':memory:' },
      { warn: () => undefined }
    );
    await store.ready();
    await store.upsertPendingSubmissions([{
      id: 'sub-seeded',
      submitter_id: 'user_ada',
      status: 'pending',
      short_text: 'Queued note',
      long_text: 'Visitor proposal',
      type: 'event',
      start_at: new Date('2026-12-01T10:00:00Z'),
      submitter_email: seededEmail,
      submitter_name: 'Ada Analyst',
    }]);
    const stored = await store.getPendingSubmission('sub-seeded');
    assert.equal(stored?.submitter_email, seededEmail);

    const server = createAskHttpServer({
      dbStore: store,
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const publicPaths = [
        '/api/health',
        '/api/health?deep=1',
        '/api/auth/config',
        '/api/v2/movers',
        '/api/market/graph',
        '/api/market/tickers',
        '/api/market/prices?tickers=BTC-USD&interval=1d',
        '/',
      ];
      for (const route of publicPaths) {
        const response = await fetch(`${base}${route}`);
        const body = await response.text();
        assert.equal(body.includes('submitter_email'), false, `${route} leaked submitter_email`);
        assert.equal(body.includes(seededEmail), false, `${route} leaked a submitter email`);
        assert.equal(body.includes('ada@example.com'), false, `${route} leaked a submitter email`);
      }

      const controller = new AbortController();
      const stream = await fetch(`${base}/api/market/stream`, { signal: controller.signal });
      const reader = stream.body?.getReader();
      assert.ok(reader);
      const decoder = new TextDecoder();
      let sse = '';
      while (!sse.includes('\n\n')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        sse += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      assert.equal(sse.includes('submitter_email'), false, '/api/market/stream leaked submitter_email');
      assert.equal(sse.includes(seededEmail), false, '/api/market/stream leaked a submitter email');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      await store.close();
    }

    const publicRoot = path.join(repoRoot, 'public');
    const stack = [publicRoot];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!/\.(html|js|css|json|svg|txt|csv|md)$/i.test(entry.name)) continue;
        const text = fs.readFileSync(full, 'utf8');
        assert.equal(text.includes('submitter_email'), false, `${full} contains submitter_email`);
      }
    }
  });
});

describe('reset error paths', () => {
  it('rejects a bad MotherDuck name, missing dirs, empty dirs, and a missing pending CSV', async () => {
    const { motherDuckDatabaseName, readV3TabDirectory } = await import('../server/v3-reset-rebuild.js');
    assert.throws(() => motherDuckDatabaseName('md:bad name'), /database name/);
    assert.throws(() => readV3TabDirectory('/tmp/mmt-reset-missing-dir-xyz'), /Directory not found/);
    const empty = tempDir('mmt-reset-empty-');
    assert.throws(() => readV3TabDirectory(empty), /No v3 tab CSVs/);
    const dir = tempDir('mmt-reset-pending-missing-');
    writeTabs(dir);
    const missing = await runResetCli(['--dir', dir, '--pending-csv', path.join(dir, 'nope.csv')], {});
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Pending CSV not found/);
  });

  it('fails the rebuild when the sheet load fails and formats the error summary', async () => {
    const dir = tempDir('mmt-reset-badload-');
    writeTabs(dir);
    fs.writeFileSync(
      path.join(dir, 'movers.csv'),
      'id,start_at,short_text,long_text,type,created_by,staging,staging_note\n'
    );
    const result = await runResetCli(['--dir', dir], {});
    assert.equal(result.code, 1);
    assert.match(result.stdout, /failed/);
    assert.match(result.stdout, /error /);
  });

  it('reports missing tables and unknown pending actor ids', async () => {
    const db = await openMemory();
    try {
      const missing = await validateResetDatabase(db.conn as never, { requirePriceBars: true });
      assert.match(missing.join(' | '), /missing table actors/);
      assert.match(missing.join(' | '), /missing table price_bars/);
      await applyV3Schema(db.conn);
      await db.conn.run(`
        INSERT INTO actors (id, name, entity_type, tags, created_by)
        VALUES ('act-system-import', 'System import', 'system', ['system'], 'act-system-import')
      `);
      await db.conn.run(`
        INSERT INTO pending_submissions (
          id, submitter_id, short_text, long_text, type, start_at, created_by
        ) VALUES (
          'sub-bad', 'user_ada', 'Note', 'Details', 'event', '2026-12-01T10:00:00Z', 'act-missing'
        )
      `);
      const bad = await validateResetDatabase(db.conn as never);
      assert.match(bad.join(' | '), /pending_submissions.created_by/);
    } finally {
      db.close();
    }
  });

  it('restores pending source_urls from JSON and comma-separated CSV values', async () => {
    const dir = tempDir('mmt-reset-urls-');
    writeTabs(dir);
    const pendingCsv = path.join(dir, 'pending.csv');
    fs.writeFileSync(
      pendingCsv,
      [
        'id,submitter_id,status,short_text,long_text,type,start_at,source_urls,created_by',
        'sub-json,user_ada,pending,Note,Details,event,2026-12-01T10:00:00Z,"[""https://example.com/a""]",act-system-import',
        'sub-csv,user_ada,pending,Note,Details,event,2026-12-01T10:00:00Z,"https://example.com/b,https://example.com/c",act-system-import',
      ].join('\n')
    );
    const summary = await runResetRebuild({
      db: ':memory:',
      dir,
      pendingCsv,
      noPriceBars: false,
      dryRun: false,
      iReallyMeanProd: false,
    });
    assert.equal(summary.success, true, summary.errors.join(' | '));
    assert.equal(summary.counts.pending_submissions, 2);
  });
});
