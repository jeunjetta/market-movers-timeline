import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dbCloneMain, parseDbCloneArgs } from '../scripts/db-clone.js';
import { dbClonesMain, parseDbClonesArgs } from '../scripts/db-clones.js';
import type { OpenedMotherDuckAccount } from '../server/motherduck-clones.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJ0ZXN0IjoxfQ.secret_signature_value_123456';

function fakeAccount(databases: string[], sqlLog: string[]): OpenedMotherDuckAccount {
  return {
    conn: {
      run: async (sql: string) => {
        sqlLog.push(sql);
      },
      runAndReadAll: async (sql: string) => {
        sqlLog.push(sql);
        return {
          getRowObjectsJS: () => databases.map((name) => ({ database_name: name })),
        };
      },
    },
    close() {
      /* noop */
    },
  };
}

describe('db:clone CLI (#193)', () => {
  it('parses flags for cloud clones, local files, explicit md: targets, and dry-run', () => {
    assert.deepEqual(parseDbCloneArgs(['--tag', 'test', '--dry-run']), {
      sourceDb: 'market-movers-db',
      tag: 'test',
      targetDb: undefined,
      localFile: undefined,
      dryRun: true,
      help: false,
    });
    assert.equal(parseDbCloneArgs(['--to=./data/dev.duckdb']).localFile, './data/dev.duckdb');
    assert.equal(parseDbCloneArgs(['--to', 'md:custom_clone']).targetDb, 'custom_clone');
    assert.equal(parseDbCloneArgs(['--help']).help, true);
    assert.throws(() => parseDbCloneArgs(['--bogus']), /Unknown argument/);
    assert.throws(() => parseDbCloneArgs(['--tag']), /Missing value/);
  });

  it('prints clone target and env snippet without leaking token', async () => {
    const sqlLog: string[] = [];
    const fixedNow = () => new Date(Date.UTC(2026, 11, 27, 16, 15, 0));
    const res = await dbCloneMain(
      ['--tag', 'dev'],
      { MOTHERDUCK_TOKEN: TOKEN },
      {
        now: fixedNow,
        openAccount: async () => fakeAccount([], sqlLog),
      }
    );
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /target: market-movers-db-20261227-161500-dev/);
    assert.match(res.stdout, /env:\s+MOTHERDUCK_DB=market-movers-db-20261227-161500-dev/);
    assert.equal(res.stdout.includes(TOKEN), false);
    assert.deepEqual(sqlLog, [
      'CREATE DATABASE "market-movers-db-20261227-161500-dev" FROM "market-movers-db"',
    ]);
  });

  it('refuses overwriting prod and supports --dry-run without opening MotherDuck', async () => {
    let opened = false;
    const dry = await dbCloneMain(
      ['--to', './data/local-dev.duckdb', '--dry-run'],
      { MOTHERDUCK_TOKEN: TOKEN },
      {
        openAccount: async () => {
          opened = true;
          return fakeAccount([], []);
        },
      }
    );
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(opened, false);
    assert.match(dry.stdout, /dry-run/);
    assert.match(dry.stdout, /DUCKDB_PATH=/);

    const refused = await dbCloneMain(['--to', 'md:market-movers-db'], { MOTHERDUCK_TOKEN: TOKEN });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Refusing to overwrite production/);
    assert.equal(refused.stderr.includes(TOKEN), false);
  });
});

describe('db:clones CLI (#193)', () => {
  it('parses list and prune flags and rejects invalid numbers', () => {
    assert.deepEqual(parseDbClonesArgs(['--prune', '--keep', '3', '--dry-run']), {
      sourceDb: 'market-movers-db',
      prune: true,
      keep: 3,
      olderThanDays: undefined,
      dryRun: true,
      help: false,
    });
    assert.equal(parseDbClonesArgs(['--prune', '--older-than=14']).olderThanDays, 14);
    assert.equal(parseDbClonesArgs(['-h']).help, true);
    assert.throws(() => parseDbClonesArgs(['--keep', 'abc']), /Invalid numeric/);
    assert.throws(() => parseDbClonesArgs(['--unknown']), /Unknown argument/);
  });

  it('lists clones newest first and requires explicit policy for --prune', async () => {
    const dbs = [
      'market-movers-db',
      'market-movers-db-20261220-100000-test',
      'market-movers-db-20261227-150000-dev',
      'market-movers-db_backup_20261227',
    ];
    const listed = await dbClonesMain(
      [],
      { MOTHERDUCK_TOKEN: TOKEN },
      { openAccount: async () => fakeAccount(dbs, []) }
    );
    assert.equal(listed.code, 0, listed.stderr);
    assert.match(listed.stdout, /\* market-movers-db-20261227-150000-dev/);
    assert.match(listed.stdout, /- market-movers-db-20261220-100000-test/);
    assert.equal(listed.stdout.includes('backup'), false);

    const missingRule = await dbClonesMain(
      ['--prune'],
      { MOTHERDUCK_TOKEN: TOKEN },
      { openAccount: async () => fakeAccount(dbs, []) }
    );
    assert.equal(missingRule.code, 1);
    assert.match(missingRule.stderr, /--keep <N> or --older-than <days>/);

    const sqlLog: string[] = [];
    const pruned = await dbClonesMain(
      ['--prune', '--keep', '1'],
      { MOTHERDUCK_TOKEN: TOKEN },
      { openAccount: async () => fakeAccount(dbs, sqlLog) }
    );
    assert.equal(pruned.code, 0, pruned.stderr);
    assert.match(pruned.stdout, /deleted: 1/);
    assert.deepEqual(sqlLog, [
      'SHOW DATABASES',
      'DROP DATABASE "market-movers-db-20261220-100000-test"',
    ]);
  });
});
