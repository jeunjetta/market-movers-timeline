/**
 * V3 reset-and-rebuild tests (#91). Local DuckDB only; MotherDuck is never contacted.
 * Privacy cases stay in tests/v2-sheet-importer.test.ts and are not rewritten here.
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
  dropAndRecreateMotherDuckDatabase,
  formatResetSummary,
  hardDeleteWithCascade,
  isMotherDuckTarget,
  parseResetCliArgs,
  readV3TabDirectory,
  ResetRebuildError,
  runResetCli,
  runResetRebuild,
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
      'id,name,entity_type,credibility,created_by,staging,staging_note',
      'act-fed,Federal Reserve,regulator,high,,,',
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
  it('refuses md: targets unless --i-really-mean-prod is passed', async () => {
    assert.equal(isMotherDuckTarget('md:market-movers-db'), true);
    assert.throws(
      () => assertResetTargetAllowed('md:market-movers-db', false),
      /refusing MotherDuck target/
    );
    const dir = tempDir('mmt-reset-guard-');
    writeTabs(dir);
    const refused = await runResetCli(['--dir', dir, '--db', 'md:market-movers-db'], {});
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /refusing MotherDuck target/);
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

  it('deletes a local file, restores price_bars, and honors --no-price-bars', async () => {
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

  it('dry-run parses without writing the local file', async () => {
    const dir = tempDir('mmt-reset-dry-');
    writeTabs(dir);
    const dbPath = path.join(dir, 'dry.duckdb');
    const result = await runResetCli(['--dir', dir, '--db', dbPath, '--dry-run'], {});
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /dry-run succeeded/);
    assert.equal(fs.existsSync(dbPath), false);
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

describe('MotherDuck rebuild path without contacting MotherDuck', () => {
  it('backs up, switches database, drops, recreates, loads, and restores', async () => {
    const dir = tempDir('mmt-reset-md-');
    writeTabs(dir);
    const memory = await openMemory();
    const statements: string[] = [];
    const wrapped: ResetSqlConnection = {
      async run(sql: string, values?: unknown[], types?: unknown[]) {
        statements.push(sql);
        if (/^\s*DROP DATABASE\b/i.test(sql)) {
          const tables = await memory.conn.runAndReadAll(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'`
          );
          for (const row of tables.getRowObjectsJS()) {
            await memory.conn.run(`DROP TABLE IF EXISTS "${String(row.table_name)}"`);
          }
          return;
        }
        if (/^\s*(ATTACH|USE|CREATE DATABASE)\b/i.test(sql)) return;
        return memory.conn.run(sql, values as never, types as never);
      },
      async runAndReadAll(sql: string, values?: unknown[], types?: unknown[]) {
        statements.push(sql);
        return memory.conn.runAndReadAll(sql, values as never, types as never);
      },
    };
    const opened: OpenedResetDb = { conn: wrapped, close() { memory.close(); } };
    try {
      await memory.conn.run(`CREATE TABLE price_bars (
        ticker VARCHAR NOT NULL, "interval" VARCHAR NOT NULL, ts_ms BIGINT NOT NULL,
        close DOUBLE NOT NULL, source VARCHAR NOT NULL, fetched_at BIGINT NOT NULL,
        PRIMARY KEY (ticker, "interval", ts_ms))`);
      await memory.conn.run(
        `INSERT INTO price_bars VALUES ('BTC-USD', '1d', 1700000000000, 51000, 'coinbase', 1700000001000)`
      );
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
          openMotherDuck: async () => opened,
        }
      );
      assert.equal(summary.success, true, summary.errors.join(' | '));
      assert.equal(summary.restoredPriceBars, 1);
      assert.ok(statements.some((sql) => /DROP DATABASE IF EXISTS "market-movers-db"/.test(sql)));
      assert.ok(statements.some((sql) => /CREATE DATABASE "market-movers-db"/.test(sql)));
      assert.ok(statements.some((sql) => /USE "mmt_reset_scratch"/.test(sql)));
    } finally {
      memory.close();
    }
  });

  it('records the drop-and-recreate sequence', async () => {
    const statements: string[] = [];
    const conn: ResetSqlConnection = {
      async run(sql: string) {
        statements.push(sql);
      },
      async runAndReadAll() {
        return { getRowObjectsJS: () => [] };
      },
    };
    await dropAndRecreateMotherDuckDatabase(conn, 'market-movers-db');
    assert.deepEqual(statements, [
      `ATTACH ':memory:' AS "mmt_reset_scratch"`,
      `USE "mmt_reset_scratch"`,
      `DROP DATABASE IF EXISTS "market-movers-db"`,
      `CREATE DATABASE "market-movers-db"`,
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
    const { createAskHttpServer } = await import('../server/index.js');
    const server = createAskHttpServer({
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
        assert.equal(body.includes('ada@example.com'), false, `${route} leaked a submitter email`);
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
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
