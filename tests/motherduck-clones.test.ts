import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  PROD_MOTHERDUCK_DB,
  buildCloneName,
  cloneMotherDuckDatabase,
  extractDatabaseNames,
  formatCloneTimestamp,
  listMotherDuckClones,
  listTimestampedClonesFromNames,
  parseTimestampedClone,
  pickLatestTimestampedClone,
  pruneMotherDuckClones,
  selectClonesToPrune,
  type OpenedMotherDuckAccount,
} from '../server/motherduck-clones.js';

function fakeAccount(
  dbNames: string[],
  executedSql: string[],
  onRun?: (sql: string) => void
): OpenedMotherDuckAccount {
  return {
    conn: {
      async run(sql: string) {
        executedSql.push(sql);
        onRun?.(sql);
      },
      async runAndReadAll() {
        return {
          getRowObjectsJS: () => dbNames.map((name) => ({ database_name: name })),
        };
      },
    },
    close() {
      // no-op
    },
  };
}

describe('motherduck timestamped clones (#193)', () => {
  it('formats UTC timestamps and builds clone names with optional tag', () => {
    const at = new Date(Date.UTC(2026, 11, 27, 15, 4, 9));
    assert.equal(formatCloneTimestamp(at), '20261227-150409');
    assert.equal(buildCloneName({ at }), 'market-movers-db-20261227-150409');
    assert.equal(buildCloneName({ at, tag: 'Dev' }), 'market-movers-db-20261227-150409-dev');
    assert.equal(
      buildCloneName({ at, tag: 'issue_193' }),
      'market-movers-db-20261227-150409-issue_193'
    );
    assert.throws(() => buildCloneName({ at, tag: '../bad' }), /Invalid clone tag/);
    assert.throws(() => buildCloneName({ at, sourceDb: 'bad name!' }), /Invalid source database/);
  });

  it('parses only timestamped clones and ignores prod, backups, and unrelated DBs', () => {
    assert.equal(parseTimestampedClone(PROD_MOTHERDUCK_DB), null);
    assert.equal(parseTimestampedClone('market-movers-db_backup_20261227T150000Z'), null);
    assert.equal(parseTimestampedClone('market-movers-db_build_20261227T150000Z'), null);
    assert.equal(parseTimestampedClone('sample_data'), null);
    assert.equal(parseTimestampedClone('market-movers-db-20269999-999999'), null);

    const plain = parseTimestampedClone('market-movers-db-20261227-150409');
    assert.ok(plain);
    assert.equal(plain.tag, null);
    assert.equal(plain.createdAtMs, Date.UTC(2026, 11, 27, 15, 4, 9));

    const tagged = parseTimestampedClone('market-movers-db-20261227-150409-Test');
    assert.ok(tagged);
    assert.equal(tagged.tag, 'test');
  });

  it('lists clones newest first and picks the latest clone', () => {
    const names = [
      'market-movers-db',
      'market-movers-db-20261225-090000',
      'market-movers-db_backup_20261227T180000Z',
      'market-movers-db-20261227-150409-dev',
      'market-movers-db-20261226-120000-test',
    ];
    const listed = listTimestampedClonesFromNames(names);
    assert.deepEqual(
      listed.map((c) => c.name),
      [
        'market-movers-db-20261227-150409-dev',
        'market-movers-db-20261226-120000-test',
        'market-movers-db-20261225-090000',
      ]
    );
    assert.equal(pickLatestTimestampedClone(names)?.name, 'market-movers-db-20261227-150409-dev');
    assert.equal(pickLatestTimestampedClone(['market-movers-db']), null);
  });

  it('requires an explicit --keep or --older-than rule when pruning', () => {
    const names = [
      'market-movers-db',
      'market-movers-db-20261227-120000',
      'market-movers-db-20261226-120000',
      'market-movers-db-20261215-120000',
    ];
    assert.throws(() => selectClonesToPrune(names, {}), /requires an explicit/);
    assert.throws(() => selectClonesToPrune(names, { keep: -1 }), /--keep/);
    assert.throws(() => selectClonesToPrune(names, { olderThanDays: 0 }), /--older-than/);

    const byKeep = selectClonesToPrune(names, { keep: 2 });
    assert.deepEqual(
      byKeep.kept.map((c) => c.name),
      ['market-movers-db-20261227-120000', 'market-movers-db-20261226-120000']
    );
    assert.deepEqual(
      byKeep.toDelete.map((c) => c.name),
      ['market-movers-db-20261215-120000']
    );

    const byAge = selectClonesToPrune(names, {
      olderThanDays: 7,
      nowMs: Date.UTC(2026, 11, 27, 15, 0, 0),
    });
    assert.deepEqual(
      byAge.toDelete.map((c) => c.name),
      ['market-movers-db-20261215-120000']
    );
  });

  it('clones prod to a timestamped MotherDuck database and blocks overwriting prod', async () => {
    const sql: string[] = [];
    const at = new Date(Date.UTC(2026, 11, 27, 15, 30, 0));

    await assert.rejects(
      () => cloneMotherDuckDatabase({ token: '', tag: 'dev' }),
      /MOTHERDUCK_TOKEN/
    );
    await assert.rejects(
      () => cloneMotherDuckDatabase({ token: 'tok', targetDb: PROD_MOTHERDUCK_DB }),
      /Refusing to overwrite production/
    );

    const dry = await cloneMotherDuckDatabase(
      { token: 'tok', tag: 'dev', dryRun: true },
      { now: () => at }
    );
    assert.equal(dry.dryRun, true);
    assert.equal(dry.target, 'market-movers-db-20261227-153000-dev');
    assert.equal(sql.length, 0);

    const live = await cloneMotherDuckDatabase(
      { token: 'tok', tag: 'test' },
      {
        now: () => at,
        openAccount: async () => fakeAccount([], sql),
      }
    );
    assert.equal(live.mode, 'motherduck');
    assert.equal(live.target, 'market-movers-db-20261227-153000-test');
    assert.deepEqual(sql, [
      'CREATE DATABASE "market-movers-db-20261227-153000-test" FROM "market-movers-db"',
    ]);
  });

  it('clones prod to a local .duckdb file via hybrid ATTACH + COPY FROM DATABASE', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-clone-local-'));
    try {
      const targetFile = path.join(tmpDir, 'dev.duckdb');
      const sql: string[] = [];
      const res = await cloneMotherDuckDatabase(
        { token: 'tok', localFile: targetFile },
        {
          openAccount: async () =>
            fakeAccount([], sql, (stmt) => {
              const attachMatch = stmt.match(/^ATTACH '([^']+)' AS local_snapshot$/);
              if (attachMatch) fs.writeFileSync(attachMatch[1]!, 'duckdb-snapshot');
            }),
        }
      );
      assert.equal(res.mode, 'local-file');
      assert.equal(res.target, path.resolve(targetFile));
      assert.equal(fs.existsSync(targetFile), true);
      assert.match(sql[0] ?? '', /^ATTACH '.+' AS local_snapshot$/);
      assert.equal(sql[1], 'COPY FROM DATABASE "market-movers-db" TO local_snapshot');
      assert.equal(sql[2], 'DETACH local_snapshot');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('lists and prunes clones with dry-run support without touching prod', async () => {
    const dbs = [
      'market-movers-db',
      'market-movers-db-20261227-150000-dev',
      'market-movers-db-20261226-150000-test',
      'market-movers-db-20261220-150000',
    ];
    const listed = await listMotherDuckClones(
      'tok',
      {},
      { openAccount: async () => fakeAccount(dbs, []) }
    );
    assert.equal(listed.length, 3);
    assert.deepEqual(extractDatabaseNames([{ name: 'a' }, { database_name: 'b' }, { x: 'c' }]), [
      'a',
      'b',
      'c',
    ]);

    const drySql: string[] = [];
    const dryRes = await pruneMotherDuckClones(
      { token: 'tok', keep: 1, dryRun: true },
      { openAccount: async () => fakeAccount(dbs, drySql) }
    );
    assert.equal(dryRes.deleted.length, 0);
    assert.equal(dryRes.toDelete.length, 2);
    assert.equal(drySql.length, 0);

    const liveSql: string[] = [];
    const liveRes = await pruneMotherDuckClones(
      { token: 'tok', keep: 1, dryRun: false },
      { openAccount: async () => fakeAccount(dbs, liveSql) }
    );
    assert.deepEqual(liveRes.deleted, [
      'market-movers-db-20261226-150000-test',
      'market-movers-db-20261220-150000',
    ]);
    assert.deepEqual(liveSql, [
      'DROP DATABASE "market-movers-db-20261226-150000-test"',
      'DROP DATABASE "market-movers-db-20261220-150000"',
    ]);
  });
});
