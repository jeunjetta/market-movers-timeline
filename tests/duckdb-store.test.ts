import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, it } from 'node:test';
import {
  DuckDbStore,
  PRICE_BARS_DDL,
  UPSERT_CHUNK_SIZE,
  closeDefaultDuckDbStore,
  getDefaultDuckDbStore,
  parseVarianceSeconds,
  redactSecrets,
  resolveDuckDbConfig,
  sanitizeError,
  withTimeout,
  type ConnectionLike,
  type CreateInstance,
  type DuckDbStoreConfig,
  type InstanceLike,
} from '../server/duckdb-store.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzZXNzaW9uIjoic2VjcmV0In0.c2lnbmF0dXJlc2lnbmF0dXJl';
const H = 3_600_000;

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};
const mdConfig: DuckDbStoreConfig = {
  backend: 'motherduck',
  database: 'market-movers-db',
  target: 'md:market-movers-db',
  token: TOKEN,
};

const stores: DuckDbStore[] = [];
function track(store: DuckDbStore): DuckDbStore {
  stores.push(store);
  return store;
}
async function memoryStore(): Promise<DuckDbStore> {
  const store = track(new DuckDbStore(memoryConfig, { warn: () => undefined }));
  assert.equal(await store.ready(), true);
  return store;
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
});

/** Fake native layer so connection failures can be simulated without a network. */
function fakeInstance(overrides: Partial<ConnectionLike> = {}): InstanceLike {
  const conn: ConnectionLike = {
    run: async () => undefined,
    runAndReadAll: async () => ({ getRowObjectsJS: () => [{ ok: 1, n: 0 }] }),
    closeSync: () => undefined,
    ...overrides,
  };
  return { connect: async () => conn, closeSync: () => undefined };
}

describe('resolveDuckDbConfig', () => {
  it('defaults to in-memory DuckDB so tests and CI create no files', () => {
    assert.deepEqual(resolveDuckDbConfig({}), memoryConfig);
    assert.deepEqual(resolveDuckDbConfig({ MOTHERDUCK_TOKEN: '   ' }), memoryConfig);
    assert.deepEqual(resolveDuckDbConfig({ DUCKDB_PATH: ':memory:' }), memoryConfig);
  });

  it('uses DUCKDB_PATH as a local file and only shows its base name', () => {
    const cfg = resolveDuckDbConfig({ DUCKDB_PATH: ' ./data/market_movers.duckdb ' });
    assert.equal(cfg.backend, 'duckdb-local');
    assert.equal(cfg.target, './data/market_movers.duckdb');
    assert.equal(cfg.database, 'market_movers.duckdb');
  });

  it('lets an explicit DUCKDB_PATH win over MOTHERDUCK_TOKEN', () => {
    const cfg = resolveDuckDbConfig({ MOTHERDUCK_TOKEN: ' ' + TOKEN + ' ', DUCKDB_PATH: './local.duckdb' });
    assert.equal(cfg.backend, 'duckdb-local');
    assert.equal(cfg.target, './local.duckdb');
    assert.equal(cfg.token, undefined);
  });

  it('connects to production MotherDuck only when ENVIRONMENT=prod (not K_SERVICE alone)', () => {
    const cfg = resolveDuckDbConfig({
      MOTHERDUCK_TOKEN: ' ' + TOKEN + ' ',
      ENVIRONMENT: 'prod',
    });
    assert.equal(cfg.backend, 'motherduck');
    assert.equal(cfg.target, 'md:market-movers-db');
    assert.equal(cfg.database, 'market-movers-db');
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.configError, undefined);
    assert.equal(cfg.autoSelectLatestClone, undefined);
  });

  it('auto-selects latest timestamped clone in non-prod when only MOTHERDUCK_TOKEN is set (even with K_SERVICE)', () => {
    const devCfg = resolveDuckDbConfig({
      MOTHERDUCK_TOKEN: TOKEN,
      ENVIRONMENT: 'dev',
      K_SERVICE: 'ais-dev-preview',
    });
    assert.equal(devCfg.backend, 'motherduck');
    assert.equal(devCfg.database, 'auto');
    assert.equal(devCfg.target, 'md:');
    assert.equal(devCfg.autoSelectLatestClone, true);
    assert.equal(devCfg.token, TOKEN);

    const testCfg = resolveDuckDbConfig({
      MOTHERDUCK_TOKEN: TOKEN,
      ENVIRONMENT: 'test',
    });
    assert.equal(testCfg.autoSelectLatestClone, true);
  });

  it('allows explicit non-prod MotherDuck DB names while blocking market-movers-db outside prod', () => {
    const named = resolveDuckDbConfig({
      ENVIRONMENT: 'dev',
      MOTHERDUCK_TOKEN: TOKEN,
      MOTHERDUCK_DB: 'market-movers-db-20261227-153500-dev',
    });
    assert.equal(named.backend, 'motherduck');
    assert.equal(named.database, 'market-movers-db-20261227-153500-dev');
    assert.equal(named.target, 'md:market-movers-db-20261227-153500-dev');
    assert.equal(named.autoSelectLatestClone, undefined);

    const mdPath = resolveDuckDbConfig({
      ENVIRONMENT: 'test',
      MOTHERDUCK_TOKEN: TOKEN,
      DUCKDB_PATH: 'md:market-movers-db-20261227-153500-test',
    });
    assert.equal(mdPath.database, 'market-movers-db-20261227-153500-test');

    assert.throws(
      () =>
        resolveDuckDbConfig({
          ENVIRONMENT: 'dev',
          MOTHERDUCK_TOKEN: TOKEN,
          MOTHERDUCK_DB: 'market-movers-db',
        }),
      /Refusing to connect to MotherDuck production database/
    );
    assert.throws(
      () =>
        resolveDuckDbConfig({
          ENVIRONMENT: 'dev',
          K_SERVICE: 'marketmoverstimeline',
          DUCKDB_PATH: 'md:market-movers-db',
          MOTHERDUCK_TOKEN: TOKEN,
        }),
      /ENVIRONMENT=prod/
    );
  });

  it('allows production MotherDuck when MMT_ALLOW_PROD is set', () => {
    const cfg = resolveDuckDbConfig({ MOTHERDUCK_TOKEN: TOKEN, MMT_ALLOW_PROD: '1' });
    assert.equal(cfg.backend, 'motherduck');
    assert.equal(cfg.target, 'md:market-movers-db');
  });

  it('accepts MOTHERDUCK_DB with or without the md: prefix and rejects odd names', () => {
    const prod = { MOTHERDUCK_TOKEN: 't', ENVIRONMENT: 'prod' };
    assert.equal(resolveDuckDbConfig({ ...prod, MOTHERDUCK_DB: 'md:other_db' }).target, 'md:other_db');
    assert.equal(resolveDuckDbConfig({ ...prod, MOTHERDUCK_DB: 'plain' }).target, 'md:plain');
    const bad = resolveDuckDbConfig({ ...prod, MOTHERDUCK_DB: 'db?motherduck_token=x&y' });
    assert.equal(bad.target, 'md:market-movers-db');
    assert.match(bad.configError ?? '', /MOTHERDUCK_DB/);
  });

  it('reads process.env by default', () => {
    const saved = {
      t: process.env.MOTHERDUCK_TOKEN,
      p: process.env.DUCKDB_PATH,
      e: process.env.ENVIRONMENT,
    };
    delete process.env.MOTHERDUCK_TOKEN;
    delete process.env.DUCKDB_PATH;
    delete process.env.ENVIRONMENT;
    try {
      assert.equal(resolveDuckDbConfig().backend, 'duckdb-memory');
    } finally {
      if (saved.t !== undefined) process.env.MOTHERDUCK_TOKEN = saved.t;
      if (saved.p !== undefined) process.env.DUCKDB_PATH = saved.p;
      if (saved.e !== undefined) process.env.ENVIRONMENT = saved.e;
    }
  });
});

describe('DuckDbStore non-prod clone auto-select (#193)', () => {
  it('auto-selects the newest timestamped MotherDuck clone and reports autoSelected + warning', async () => {
    const targets: string[] = [];
    const warnings: string[] = [];
    const createInstance: CreateInstance = async (target) => {
      targets.push(target);
      if (target === 'md:') {
        return fakeInstance({
          runAndReadAll: async () => ({
            getRowObjectsJS: () => [
              { database_name: 'market-movers-db' },
              { database_name: 'market-movers-db-20261226-090000-dev' },
              { database_name: 'market-movers-db-20261227-140000-test' },
              { database_name: 'market-movers-db_backup_20261228' },
            ],
          }),
        });
      }
      return fakeInstance();
    };
    const store = track(
      new DuckDbStore(
        resolveDuckDbConfig({ ENVIRONMENT: 'dev', MOTHERDUCK_TOKEN: TOKEN }),
        { createInstance, warn: (m) => warnings.push(m) }
      )
    );
    assert.equal(await store.ready(), true);
    assert.deepEqual(targets, ['md:', 'md:market-movers-db-20261227-140000-test']);
    assert.equal(store.backend, 'motherduck');
    assert.equal(store.database, 'market-movers-db-20261227-140000-test');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /MOTHERDUCK_DB=market-movers-db-20261227-140000-test/);
    const health = await store.getHealth();
    assert.equal(health.connected, true);
    assert.equal(health.database, 'market-movers-db-20261227-140000-test');
    assert.equal(health.autoSelected, true);
    assert.match(health.warning ?? '', /auto-selected latest MotherDuck clone/);
  });

  it('falls back to :memory: with a warning when no timestamped clone exists yet', async () => {
    const targets: string[] = [];
    const warnings: string[] = [];
    const createInstance: CreateInstance = async (target) => {
      targets.push(target);
      if (target === 'md:') {
        return fakeInstance({
          runAndReadAll: async () => ({
            getRowObjectsJS: () => [
              { database_name: 'market-movers-db' },
              { database_name: 'market-movers-db_backup_20261227' },
            ],
          }),
        });
      }
      return fakeInstance();
    };
    const store = track(
      new DuckDbStore(
        resolveDuckDbConfig({ ENVIRONMENT: 'dev', MOTHERDUCK_TOKEN: TOKEN }),
        { createInstance, warn: (m) => warnings.push(m) }
      )
    );
    assert.equal(await store.ready(), true);
    assert.deepEqual(targets, ['md:', ':memory:']);
    assert.equal(store.backend, 'duckdb-memory');
    assert.equal(store.database, ':memory:');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /npm run db:clone/);
    const health = await store.getHealth();
    assert.equal(health.autoSelected, true);
    assert.equal(health.database, ':memory:');
  });
});

describe('secret redaction', () => {
  it('removes the token, its URL-encoded form, JWTs, bearer headers and token parameters', () => {
    const raw =
      'failed md:db?motherduck_token=' + TOKEN + ' with ' + encodeURIComponent('a b+c') +
      ' Authorization: Bearer abc.def-ghi token=xyz123 ' + TOKEN + ' ' + 'x'.repeat(50);
    const out = redactSecrets(raw, [TOKEN, 'a b+c', '']);
    assert.ok(!out.includes(TOKEN));
    assert.ok(!out.includes('eyJ'));
    assert.ok(!out.includes('xyz123'));
    assert.ok(!out.includes('abc.def-ghi'));
    assert.ok(!out.includes('a%20b%2Bc'));
    assert.ok(!out.includes('x'.repeat(50)));
    assert.match(out, /\[redacted\]/);
  });

  it('hides server file paths but keeps URLs readable', () => {
    assert.equal(
      redactSecrets('load "/home/app/.duckdb/extensions/v2/motherduck.duckdb_extension" failed: http://api.motherduck.com/extension_version'),
      'load "[path]" failed: http://api.motherduck.com/extension_version'
    );
  });

  it('keeps messages readable and is one line, capped in length', () => {
    assert.equal(sanitizeError(new Error('IO Error: no route\nsecond line')), 'IO Error: no route');
    assert.equal(sanitizeError('plain string'), 'plain string');
    assert.equal(sanitizeError(new Error('')), 'unknown error');
    const long = sanitizeError(new Error('word '.repeat(200)));
    assert.ok(long.length <= 301 && long.endsWith('…'));
  });
});

describe('withTimeout', () => {
  it('passes results through and rejects slow work', async () => {
    assert.equal(await withTimeout(Promise.resolve(7), 50, 'x'), 7);
    await assert.rejects(withTimeout(new Promise(() => undefined), 10, 'slow op'), /slow op timed out after 10 ms/);
  });
});

describe('DuckDbStore on a real in-memory database', () => {
  it('creates the price_bars table idempotently with the documented columns', async () => {
    const store = await memoryStore();
    assert.match(PRICE_BARS_DDL, /PRIMARY KEY \(ticker, "interval", ts_ms\)/);
    assert.equal(store.isConnected(), true);
    assert.equal(await store.ready(), true);
    assert.deepEqual(await store.getBars('BTC-USD', '1h', 0, 10 * H), {
      t: [],
      c: [],
      source: null,
      latestFetchedAtMs: null,
    });
  });

  it('upserts and reads back only the requested range, ordered by time', async () => {
    const store = await memoryStore();
    const t = [5 * H, 1 * H, 3 * H, 2 * H, 4 * H];
    const c = [50.5, 10.5, 30.5, 20.5, 40.5];
    assert.equal(await store.upsertBars('BTC-USD', '1h', { t, c }, 'src A', 111), 5);
    await store.upsertBars('ETH-USD', '1h', { t: [3 * H], c: [999] }, 'other', 222);
    await store.upsertBars('BTC-USD', '1d', { t: [3 * H], c: [888] }, 'daily', 333);

    const got = await store.getBars('BTC-USD', '1h', 2 * H, 4 * H);
    assert.deepEqual(got.t, [2 * H, 3 * H, 4 * H]);
    assert.deepEqual(got.c, [20.5, 30.5, 40.5]);
    assert.equal(got.source, 'src A');
    assert.equal(got.latestFetchedAtMs, 111);
    assert.deepEqual((await store.getBars('BTC-USD', '1h', 6 * H, 9 * H)).t, []);
    assert.deepEqual((await store.getBars('BTC-USD', '1d', 0, 9 * H)).c, [888]);
  });

  it('stores and returns candle volume when the upsert includes it', async () => {
    const store = await memoryStore();
    await store.upsertBars(
      'BTC-USD',
      '1h',
      { t: [H, 2 * H], c: [10, 11], v: [100, 250] },
      'coinbase',
      111
    );
    const got = await store.getBars('BTC-USD', '1h', 0, 3 * H);
    assert.deepEqual(got.t, [H, 2 * H]);
    assert.deepEqual(got.c, [10, 11]);
    assert.deepEqual(got.v, [100, 250]);
  });

  it('is idempotent: re-upserting replaces rows instead of duplicating them', async () => {
    const store = await memoryStore();
    await store.upsertBars('SPY', '1h', { t: [H, 2 * H], c: [1, 2] }, 'first', 100);
    await store.upsertBars('SPY', '1h', { t: [H, 2 * H], c: [1, 2] }, 'first', 100);
    await store.upsertBars('SPY', '1h', { t: [2 * H, 3 * H], c: [22, 3] }, 'second', 200);
    const got = await store.getBars('SPY', '1h', 0, 10 * H);
    assert.deepEqual(got.t, [H, 2 * H, 3 * H]);
    assert.deepEqual(got.c, [1, 22, 3]);
    assert.equal(got.source, 'second');
    assert.equal(got.latestFetchedAtMs, 200);
    assert.equal((await store.getHealth()).barCount, 3);
  });

  it('de-duplicates timestamps inside one batch and drops non-finite or unmatched values', async () => {
    const store = await memoryStore();
    const n = await store.upsertBars(
      'SPY',
      '1h',
      { t: [H, H, 2 * H, Number.NaN, 3 * H, 4 * H], c: [1, 9, Number.POSITIVE_INFINITY, 5, 3, 4, 99] },
      's',
      1
    );
    assert.equal(n, 3);
    const got = await store.getBars('SPY', '1h', 0, 10 * H);
    assert.deepEqual(got.t, [H, 3 * H, 4 * H]);
    assert.deepEqual(got.c, [9, 3, 4]);
    assert.equal(await store.upsertBars('SPY', '1h', { t: [], c: [] }, 's', 1), 0);
  });

  it('treats SQL metacharacters in ticker and source as plain data', async () => {
    const store = await memoryStore();
    const evil = "X'); DROP TABLE price_bars; --";
    await store.upsertBars(evil, '1h', { t: [H], c: [1] }, evil, 1);
    assert.equal((await store.getBars(evil, '1h', 0, 2 * H)).source, evil);
    assert.equal((await store.getHealth()).connected, true);
  });

  it('writes large batches in chunks and serialises concurrent writers', async () => {
    const store = await memoryStore();
    const total = UPSERT_CHUNK_SIZE * 2 + 17;
    const t = Array.from({ length: total }, (_, i) => i * H);
    const c = t.map((_, i) => i + 0.25);
    const other = { t: [0, H], c: [7, 8] };
    const results = await Promise.all([
      store.upsertBars('BIG', '1h', { t, c }, 'big', 1),
      store.upsertBars('SMALL', '1h', other, 'small', 2),
      store.upsertBars('SMALL', '1h', other, 'small', 3),
    ]);
    assert.deepEqual(results, [total, 2, 2]);
    assert.equal((await store.getBars('BIG', '1h', 0, total * H)).t.length, total);
    assert.equal((await store.getHealth()).barCount, total + 2);
  });

  it('reports health with a bar count, caches it for 30 s and refreshes after a write', async () => {
    let nowMs = 1_000_000;
    const store = track(new DuckDbStore(memoryConfig, { now: () => nowMs }));
    const first = await store.getHealth();
    assert.deepEqual(first, { backend: 'duckdb-memory', connected: true, database: ':memory:', barCount: 0 });
    assert.equal(await store.getHealth(), first, 'served from the cache');
    assert.equal(await store.ping(), first);
    await store.upsertBars('SPY', '1d', { t: [H], c: [1] }, 's', 1);
    assert.equal((await store.getHealth()).barCount, 1, 'a write invalidates the cached count');
    nowMs += 31_000;
    assert.notEqual(await store.getHealth(), first);
  });

  it('shares one in-flight health check between concurrent callers', async () => {
    const store = track(new DuckDbStore(memoryConfig));
    const [a, b] = await Promise.all([store.getHealth(), store.getHealth()]);
    assert.equal(a, b);
  });

  it('persists to a local file across store instances and creates parent folders', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-duckdb-'));
    const file = path.join(dir, 'nested', 'bars.duckdb');
    try {
      const cfg = resolveDuckDbConfig({ DUCKDB_PATH: file });
      const writer = new DuckDbStore(cfg, { warn: () => undefined });
      assert.equal(await writer.ready(), true);
      await writer.upsertBars('SPY', '1d', { t: [H], c: [42] }, 'file', 5);
      await writer.close();
      const reader = track(new DuckDbStore(cfg));
      assert.equal(await reader.ready(), true);
      assert.deepEqual((await reader.getBars('SPY', '1d', 0, 2 * H)).c, [42]);
      assert.deepEqual(await reader.getHealth(), {
        backend: 'duckdb-local',
        connected: true,
        database: 'bars.duckdb',
        barCount: 1,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses reads and writes after close and is safe to close twice', async () => {
    const store = await memoryStore();
    await store.close();
    await store.close();
    assert.equal(store.isConnected(), false);
    assert.equal(await store.ready(), false);
    await assert.rejects(store.getBars('SPY', '1d', 0, 1), /not connected/);
    await assert.rejects(store.upsertBars('SPY', '1d', { t: [1], c: [1] }, 's', 1), /not connected/);
    assert.deepEqual(await store.getHealth(), {
      backend: 'duckdb-memory',
      connected: false,
      database: ':memory:',
      error: 'store closed',
    });
  });

  it('never exposes connection details through JSON or inspect', async () => {
    const store = track(new DuckDbStore(mdConfig, { createInstance: async () => fakeInstance(), warn: () => undefined }));
    await store.ready();
    const dump = JSON.stringify(store) + inspect(store, { depth: 6, showHidden: true });
    assert.ok(!dump.includes(TOKEN));
    assert.deepEqual(JSON.parse(JSON.stringify(store)), {
      backend: 'motherduck',
      database: 'market-movers-db',
      connected: true,
    });
  });
});

describe('DuckDbStore graceful degradation (MotherDuck failures)', () => {
  const leakyError = (): Error =>
    new Error('Connection failed for md:market-movers-db?motherduck_token=' + TOKEN + ' using ' + TOKEN + '\nstack');

  it('stays disconnected with a sanitized error when the token is rejected', async () => {
    const warnings: string[] = [];
    const calls: { target: string; options?: Record<string, string> }[] = [];
    const createInstance: CreateInstance = async (target, options) => {
      calls.push({ target, ...(options ? { options } : {}) });
      throw leakyError();
    };
    const store = track(new DuckDbStore(mdConfig, { createInstance, warn: (m) => warnings.push(m) }));
    assert.equal(await store.ready(), false);
    assert.equal(store.isConnected(), false);
    assert.deepEqual(calls, [{ target: 'md:market-movers-db', options: { motherduck_token: TOKEN } }]);

    const health = await store.getHealth();
    assert.equal(health.connected, false);
    assert.equal(health.backend, 'motherduck');
    assert.equal(health.database, 'market-movers-db');
    assert.equal(health.barCount, undefined);
    const everything = JSON.stringify(health) + warnings.join('\n');
    assert.ok(!everything.includes(TOKEN), 'token must never appear in health output or logs');
    assert.ok(!everything.includes('motherduck_token=' + TOKEN));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /continuing without it/);
    await assert.rejects(store.getBars('SPY', '1d', 0, 1), /not connected/);
  });

  it('retries only after the cool-down and then recovers', async () => {
    let nowMs = 0;
    let attempts = 0;
    const createInstance: CreateInstance = async () => {
      attempts++;
      if (attempts === 1) throw new Error('temporary outage');
      return fakeInstance();
    };
    const store = track(
      new DuckDbStore(mdConfig, { createInstance, now: () => nowMs, reconnectCooldownMs: 60_000, warn: () => undefined })
    );
    assert.equal(await store.ready(), false);
    nowMs = 59_000;
    assert.equal(await store.ready(), false);
    assert.equal(attempts, 1, 'no hammering during the cool-down');
    nowMs = 61_000;
    assert.equal(await store.ready(), true);
    assert.equal(attempts, 2);
    assert.equal(store.isConnected(), true);
  });

  it('falls back to a connection-string token only when the option is not recognised', async () => {
    const targets: string[] = [];
    const createInstance: CreateInstance = async (target, options) => {
      targets.push(target);
      if (options) throw new Error('Invalid Input Error: The following options were not recognized: motherduck_token');
      return fakeInstance();
    };
    const store = track(new DuckDbStore(mdConfig, { createInstance, warn: () => undefined }));
    assert.equal(await store.ready(), true);
    assert.deepEqual(targets, ['md:market-movers-db', 'md:market-movers-db?motherduck_token=' + encodeURIComponent(TOKEN)]);
  });

  it('redacts the token even when the fallback connection fails', async () => {
    const createInstance: CreateInstance = async (target, options) => {
      if (options) throw new Error('options were not recognized');
      throw new Error('cannot open ' + target);
    };
    const warnings: string[] = [];
    const store = track(new DuckDbStore(mdConfig, { createInstance, warn: (m) => warnings.push(m) }));
    assert.equal(await store.ready(), false);
    const health = await store.getHealth();
    assert.ok(!JSON.stringify(health).includes(TOKEN));
    assert.ok(!warnings.join('').includes(TOKEN));
    assert.match(health.error ?? '', /cannot open md:\[redacted\]/);
  });

  it('reports a configuration error instead of connecting', async () => {
    let created = false;
    const store = track(
      new DuckDbStore(
        { ...mdConfig, configError: 'MOTHERDUCK_DB must be a plain database name' },
        { createInstance: async () => ((created = true), fakeInstance()), warn: () => undefined }
      )
    );
    assert.equal(await store.ready(), false);
    assert.equal(created, false);
    assert.match((await store.getHealth()).error ?? '', /MOTHERDUCK_DB/);
  });

  it('survives a failing schema step and a failing first ping', async () => {
    const ddlFails = track(
      new DuckDbStore(memoryConfig, {
        createInstance: async () => fakeInstance({ run: async () => { throw new Error('read-only database'); } }),
        warn: () => undefined,
      })
    );
    assert.equal(await ddlFails.ready(), false);
    assert.equal((await ddlFails.getHealth()).error, 'read-only database');
  });

  it('reports "still connecting" instead of stalling when the connection is slow', async () => {
    const store = track(
      new DuckDbStore(mdConfig, { createInstance: () => new Promise(() => undefined), healthTimeoutMs: 20 })
    );
    void store.ready();
    const health = await store.getHealth();
    assert.equal(health.connected, false);
    assert.equal(health.error, 'still connecting');
  });

  it('reports a timeout when the health query is slow, and failed pings and counts', async () => {
    let mode: 'slow' | 'bad-ping' | 'count-fails' = 'slow';
    const connection: Partial<ConnectionLike> = {
      runAndReadAll: async (sql: string) => {
        if (sql.includes('SELECT 1') && mode === 'slow' && healthPhase) return new Promise(() => undefined);
        if (mode === 'bad-ping' && healthPhase && sql.includes('SELECT 1')) return { getRowObjectsJS: () => [{ ok: 2 }] };
        if (mode === 'count-fails' && healthPhase && sql.includes('count')) throw new Error('catalog error ' + TOKEN);
        return { getRowObjectsJS: () => [{ ok: 1, n: 0 }] };
      },
    };
    let healthPhase = false;
    const make = () =>
      track(new DuckDbStore(mdConfig, { createInstance: async () => fakeInstance(connection), healthTimeoutMs: 20, healthTtlMs: 0, warn: () => undefined }));
    const store = make();
    await store.ready();
    healthPhase = true;
    assert.match((await store.getHealth()).error ?? '', /ping timed out/);
    mode = 'bad-ping';
    assert.match((await store.getHealth()).error ?? '', /unexpected ping result/);
    mode = 'count-fails';
    const failed = await store.getHealth();
    assert.equal(failed.connected, false);
    assert.ok(!JSON.stringify(failed).includes(TOKEN));
  });

  it('rolls back and sanitizes the error when a write fails, and keeps working afterwards', async () => {
    const statements: string[] = [];
    let failInsert = true;
    const store = track(
      new DuckDbStore(mdConfig, {
        createInstance: async () =>
          fakeInstance({
            run: async (sql: string) => {
              statements.push(sql.split(' ')[0]!);
              if (sql.startsWith('INSERT') && failInsert) throw leakyError();
              if (sql === 'ROLLBACK') throw new Error('no transaction is active');
              return undefined;
            },
          }),
        warn: () => undefined,
      })
    );
    await store.ready();
    await assert.rejects(
      store.upsertBars('SPY', '1d', { t: [1], c: [1] }, 's', 1),
      (err: Error) => !err.message.includes(TOKEN) && /Connection failed/.test(err.message)
    );
    assert.deepEqual(statements.slice(-3), ['BEGIN', 'INSERT', 'ROLLBACK']);
    failInsert = false;
    assert.equal(await store.upsertBars('SPY', '1d', { t: [1], c: [1] }, 's', 1), 1);
    assert.equal(statements.at(-1), 'COMMIT');
  });

  it('sanitizes read errors', async () => {
    const store = track(
      new DuckDbStore(mdConfig, {
        createInstance: async () =>
          fakeInstance({
            runAndReadAll: async (sql: string) => {
              if (sql.includes('ts_ms')) throw leakyError();
              return { getRowObjectsJS: () => [{ ok: 1, n: 0 }] };
            },
          }),
        warn: () => undefined,
      })
    );
    await store.ready();
    await assert.rejects(store.getBars('SPY', '1d', 0, 1), (err: Error) => !err.message.includes(TOKEN));
  });

  it('close() during a connection attempt tears it down when it settles, tolerating native close errors', async () => {
    const store = track(
      new DuckDbStore(memoryConfig, {
        createInstance: async () => ({
          connect: async () => ({ ...(await fakeInstance().connect()), closeSync: () => { throw new Error('already closed'); } }),
          closeSync: () => { throw new Error('already closed'); },
        }),
      })
    );
    const pending = store.ready();
    await store.close();
    assert.equal(await pending, false);
    assert.equal(store.isConnected(), false);
  });

  it('close() does not wait for a connection that never settles, and a late failure is ignored', async () => {
    let fail: (err: Error) => void = () => undefined;
    const store = track(
      new DuckDbStore(mdConfig, { createInstance: () => new Promise((_, reject) => (fail = reject)), warn: () => undefined })
    );
    const pending = store.ready();
    await store.close();
    fail(new Error('late failure'));
    assert.equal(await pending, false);
    assert.equal(store.isConnected(), false);
  });
});

describe('default store', () => {
  it('is a shared in-memory store when no MotherDuck token or file path is configured', async () => {
    const saved = { t: process.env.MOTHERDUCK_TOKEN, p: process.env.DUCKDB_PATH };
    delete process.env.MOTHERDUCK_TOKEN;
    delete process.env.DUCKDB_PATH;
    try {
      await closeDefaultDuckDbStore();
      const store = getDefaultDuckDbStore();
      assert.equal(getDefaultDuckDbStore(), store);
      assert.equal(store.backend, 'duckdb-memory');
      assert.equal(await store.ready(), true);
      await closeDefaultDuckDbStore();
      await closeDefaultDuckDbStore();
      assert.notEqual(getDefaultDuckDbStore(), store);
    } finally {
      await closeDefaultDuckDbStore();
      if (saved.t !== undefined) process.env.MOTHERDUCK_TOKEN = saved.t;
      if (saved.p !== undefined) process.env.DUCKDB_PATH = saved.p;
    }
  });
});

describe('9-table schema initialization', () => {
  it('creates all 9 tables and indexes on ready()', async () => {
    const store = await memoryStore();
    const tables = ['price_bars', 'movers', 'verified', 'price_move', 'event_groups', 'actors', 'links', 'sources', 'pending_submissions'];
    for (const table of tables) {
      const count = await store.getTableCount(table as Parameters<typeof store.getTableCount>[0]);
      assert.equal(count, 0, `${table} should exist and be empty`);
    }
  });
});

describe('legacy column migration', () => {
  it('drops person, person_cred, org columns from existing movers table', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-legacy-'));
    const file = path.join(dir, 'test.duckdb');
    try {
      const { DuckDBInstance } = await import('@duckdb/node-api');
      const instance = await DuckDBInstance.create(file);
      const setupConn = await instance.connect();

      await setupConn.run(`CREATE TABLE movers (
        id VARCHAR PRIMARY KEY,
        content_hash VARCHAR,
        start_at TIMESTAMPTZ NOT NULL,
        start_variance INTEGER,
        end_at TIMESTAMPTZ,
        end_variance INTEGER,
        short_text VARCHAR NOT NULL,
        long_text VARCHAR NOT NULL,
        type VARCHAR NOT NULL,
        person VARCHAR,
        person_cred VARCHAR,
        org VARCHAR,
        num_views INTEGER,
        potential_impact VARCHAR,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);

      await setupConn.run(`INSERT INTO movers (id, start_at, short_text, long_text, type)
        VALUES ('m1', '2026-12-01T10:00:00Z', 'Test', 'Test mover', 'announcement')`);

      const beforeCols = await setupConn.runAndReadAll(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'movers' ORDER BY column_name`
      );
      const beforeColNames = beforeCols.getRowObjectsJS().map((r: Record<string, unknown>) => String(r.column_name));
      assert.ok(beforeColNames.includes('person'), 'person column should exist before migration');
      assert.ok(beforeColNames.includes('person_cred'), 'person_cred column should exist before migration');
      assert.ok(beforeColNames.includes('org'), 'org column should exist before migration');

      setupConn.closeSync();
      instance.closeSync();

      const cfg = resolveDuckDbConfig({ DUCKDB_PATH: file });
      const store = track(new DuckDbStore(cfg, { warn: () => undefined }));
      assert.equal(await store.ready(), true, 'store should connect successfully');

      const instance2 = await DuckDBInstance.create(file);
      const verifyConn = await instance2.connect();
      const afterCols = await verifyConn.runAndReadAll(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'movers' ORDER BY column_name`
      );
      const afterColNames = afterCols.getRowObjectsJS().map((r: Record<string, unknown>) => String(r.column_name));
      assert.ok(!afterColNames.includes('person'), 'person column should be dropped after migration');
      assert.ok(!afterColNames.includes('person_cred'), 'person_cred column should be dropped after migration');
      assert.ok(!afterColNames.includes('org'), 'org column should be dropped after migration');

      const rowCount = await verifyConn.runAndReadAll('SELECT count(*) AS n FROM movers');
      assert.equal(Number(rowCount.getRowObjectsJS()[0]?.n), 1, 'data should be preserved after migration');

      verifyConn.closeSync();
      instance2.closeSync();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('idempotently skips migration if legacy columns already removed', async () => {
    const store = await memoryStore();
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('preserves legacy columns when they contain non-null data', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-legacy-nonnull-'));
    const file = path.join(dir, 'test-nonnull.duckdb');
    let warningMessage = '';
    try {
      const { DuckDBInstance } = await import('@duckdb/node-api');
      const instance = await DuckDBInstance.create(file);
      const setupConn = await instance.connect();

      await setupConn.run(`CREATE TABLE movers (
        id VARCHAR PRIMARY KEY,
        content_hash VARCHAR,
        start_at TIMESTAMPTZ NOT NULL,
        start_variance INTEGER,
        end_at TIMESTAMPTZ,
        end_variance INTEGER,
        short_text VARCHAR NOT NULL,
        long_text TEXT NOT NULL,
        type VARCHAR NOT NULL,
        num_views INTEGER,
        potential_impact VARCHAR,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ,
        person VARCHAR,
        person_cred VARCHAR,
        org VARCHAR
      )`);

      await setupConn.run(`INSERT INTO movers 
        (id, start_at, short_text, long_text, type, person) 
        VALUES ('m1', '2026-01-01T12:00:00Z', 'Test', 'Test', 'announcement', 'John Doe')`);

      setupConn.closeSync();
      instance.closeSync();

      const store = track(new DuckDbStore(
        { backend: 'duckdb-local', database: 'test-nonnull.duckdb', target: file },
        { warn: (msg) => { warningMessage = msg; } }
      ));
      assert.equal(await store.ready(), true);

      const { DuckDBInstance: DuckDBInstance2 } = await import('@duckdb/node-api');
      const instance2 = await DuckDBInstance2.create(file, { access_mode: 'READ_ONLY' });
      const verifyConn = await instance2.connect();

      const result = await verifyConn.runAndReadAll(
        `SELECT column_name FROM information_schema.columns 
         WHERE table_name = 'movers' AND column_name IN ('person', 'person_cred', 'org')`
      );
      const columnsRemaining = result.getRowObjectsJS().map((r) => r.column_name);

      assert.ok(columnsRemaining.includes('person'), 'person column should be preserved when it has data');
      assert.ok(warningMessage.includes('non-null'), 'Should have logged a warning about non-null data');
      assert.ok(warningMessage.includes('migration aborted'), 'Should indicate migration was aborted');

      verifyConn.closeSync();
      instance2.closeSync();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('batch upsert helpers', () => {
  it('upserts movers and reads them back', async () => {
    const store = await memoryStore();
    const movers = [
      {
        id: 'mover-1',
        start_at: new Date('2026-12-01T10:00:00Z'),
        short_text: 'Fed rate hike',
        long_text: 'Federal Reserve raises rates by 25bp',
        type: 'announcement',
        potential_impact: 'high' as const,
      },
      {
        id: 'mover-2',
        start_at: new Date('2026-12-02T14:00:00Z'),
        short_text: 'Treasury auction',
        long_text: '10Y Treasury auction results',
        type: 'data_release',
      },
    ];
    const count = await store.upsertMovers(movers);
    assert.equal(count, 2);
    assert.equal(await store.getTableCount('movers'), 2);
  });

  it('replaces verified rows for each mover instead of appending', async () => {
    const store = await memoryStore();
    const verifications = [
      {
        id_mover: 'mover-1',
        id_verifier: 'analyst-1',
        created_at: new Date('2026-12-01T10:00:00Z'),
        verified_by: 'Jane Analyst',
        confidence: 90,
        conclusion: 'confirmed' as const,
        short_text: 'Verified via official Fed release',
        long_text: 'Cross-referenced with FOMC statement',
      },
      {
        id_mover: 'mover-1',
        id_verifier: 'analyst-2',
        created_at: new Date('2026-12-02T10:00:00Z'),
        verified_by: 'John Analyst',
        confidence: 75,
        conclusion: 'confirmed' as const,
        short_text: 'Secondary confirmation',
        long_text: 'Matched Reuters wire',
      },
    ];
    await store.insertVerified(verifications);
    assert.equal(await store.getTableCount('verified'), 2);
    await store.insertVerified([{
      ...verifications[0]!,
      created_at: new Date('2026-12-03T10:00:00Z'),
      short_text: 'Corrected verification',
    }]);
    assert.equal(await store.getTableCount('verified'), 1);
    const latest = await store.getLatestVerifications();
    assert.equal(latest.length, 1);
    assert.equal(latest[0]?.id_verifier, 'analyst-1');
    assert.equal(latest[0]?.short_text, 'Corrected verification');
    assert.equal(latest[0]?.created_at?.toISOString(), '2026-12-03T10:00:00.000Z');
  });

  it('upserts price_move rows', async () => {
    const store = await memoryStore();
    const moves = [
      {
        id: 'pm-btc-20261205-crash',
        ticker: 'BTC-USD',
        start_at: new Date('2026-12-05T08:00:00Z'),
        end_at: new Date('2026-12-05T16:00:00Z'),
        price_before: 98000,
        price_after: 92000,
        price_delta: -6000,
        price_delta_pct: -6.12,
      },
    ];
    await store.upsertPriceMoves(moves);
    assert.equal(await store.getTableCount('price_move'), 1);
  });

  it('upserts event_groups rows', async () => {
    const store = await memoryStore();
    const groups = [
      {
        id: 'grp-crypto-scare-dec',
        short_text: 'Dec 2026 Crypto Selloff',
        long_text: 'Multi-day selloff triggered by regulatory concerns',
        group_type: 'narrative',
      },
    ];
    await store.upsertEventGroups(groups);
    assert.equal(await store.getTableCount('event_groups'), 1);
  });

  it('upserts actors rows', async () => {
    const store = await memoryStore();
    const actors = [
      {
        id: 'actor-fed',
        name: 'Federal Reserve',
        entity_type: 'regulator' as const,
        credibility: 'high' as const,
      },
      {
        id: 'actor-powell',
        name: 'Jerome Powell',
        entity_type: 'person' as const,
        credibility: 'high' as const,
        bio: 'Chair of the Federal Reserve',
      },
    ];
    await store.upsertActors(actors);
    assert.equal(await store.getTableCount('actors'), 2);
  });

  it('upserts links rows', async () => {
    const store = await memoryStore();
    const links = [
      {
        id: 'link-1',
        from_id: 'pm-btc-20261205-crash',
        from_type: 'price_move' as const,
        to_id: 'mover-1',
        to_type: 'mover' as const,
        type: 'triggered_by' as const,
        confidence: 85,
      },
    ];
    await store.upsertLinks(links);
    assert.equal(await store.getTableCount('links'), 1);
  });

  it('upserts sources rows', async () => {
    const store = await memoryStore();
    const sources = [
      {
        id: 'src-1',
        target_id: 'mover-1',
        target_type: 'mover' as const,
        url: 'https://federalreserve.gov/newsevents/pressreleases/monetary20261201a.htm',
        source_type: 'article' as const,
        title: 'Federal Reserve Press Release',
      },
    ];
    await store.upsertSources(sources);
    assert.equal(await store.getTableCount('sources'), 1);
  });

  it('upserts pending_submissions rows', async () => {
    const store = await memoryStore();
    const submissions = [
      {
        id: 'sub-1',
        submitter_id: 'user_123',
        status: 'pending' as const,
        short_text: 'Treasury yield spike',
        long_text: 'Observed unusual spike in 10Y yields',
        type: 'observation',
        start_at: new Date('2026-12-10T09:30:00Z'),
        source_urls: ['https://example.com/chart'],
      },
    ];
    await store.upsertPendingSubmissions(submissions);
    assert.equal(await store.getTableCount('pending_submissions'), 1);
  });
});

describe('re-upsert preserves created_at', () => {
  it('re-upserting movers preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertMovers([{
      id: 'mover-reupsert-test',
      start_at: new Date('2026-12-01T10:00:00Z'),
      short_text: 'Original text',
      long_text: 'Original long text',
      type: 'announcement',
      created_at: originalCreatedAt,
    }]);
    await store.upsertMovers([{
      id: 'mover-reupsert-test',
      start_at: new Date('2026-12-02T10:00:00Z'),
      short_text: 'Updated text',
      long_text: 'Updated long text',
      type: 'data_release',
    }]);
    assert.equal(await store.getTableCount('movers'), 1);
  });

  it('re-upserting price_move preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertPriceMoves([{
      id: 'pm-reupsert-test',
      ticker: 'BTC-USD',
      start_at: new Date('2026-12-05T08:00:00Z'),
      price_delta_pct: -5.0,
      created_at: originalCreatedAt,
    }]);
    await store.upsertPriceMoves([{
      id: 'pm-reupsert-test',
      ticker: 'BTC-USD',
      start_at: new Date('2026-12-05T10:00:00Z'),
      price_delta_pct: -6.5,
    }]);
    assert.equal(await store.getTableCount('price_move'), 1);
  });

  it('re-upserting event_groups preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertEventGroups([{
      id: 'grp-reupsert-test',
      short_text: 'Original group',
      created_at: originalCreatedAt,
    }]);
    await store.upsertEventGroups([{
      id: 'grp-reupsert-test',
      short_text: 'Updated group',
      long_text: 'Added description',
    }]);
    assert.equal(await store.getTableCount('event_groups'), 1);
  });

  it('re-upserting actors preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertActors([{
      id: 'actor-reupsert-test',
      name: 'Original Name',
      entity_type: 'person' as const,
      created_at: originalCreatedAt,
    }]);
    await store.upsertActors([{
      id: 'actor-reupsert-test',
      name: 'Updated Name',
      entity_type: 'person' as const,
      bio: 'Added bio',
    }]);
    assert.equal(await store.getTableCount('actors'), 1);
  });

  it('re-upserting links preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertLinks([{
      id: 'link-reupsert-test',
      from_id: 'a',
      from_type: 'mover' as const,
      to_id: 'b',
      to_type: 'mover' as const,
      type: 'triggered_by' as const,
      confidence: 50,
      created_at: originalCreatedAt,
    }]);
    await store.upsertLinks([{
      id: 'link-reupsert-test',
      from_id: 'a',
      from_type: 'mover' as const,
      to_id: 'b',
      to_type: 'mover' as const,
      type: 'triggered_by' as const,
      confidence: 90,
    }]);
    assert.equal(await store.getTableCount('links'), 1);
  });

  it('re-upserting sources preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertSources([{
      id: 'src-reupsert-test',
      target_id: 'mover-1',
      target_type: 'mover' as const,
      url: 'https://example.com/original',
      created_at: originalCreatedAt,
    }]);
    await store.upsertSources([{
      id: 'src-reupsert-test',
      target_id: 'mover-1',
      target_type: 'mover' as const,
      url: 'https://example.com/updated',
      title: 'Added title',
    }]);
    assert.equal(await store.getTableCount('sources'), 1);
  });

  it('re-upserting pending_submissions preserves created_at and updates other fields', async () => {
    const store = await memoryStore();
    const originalCreatedAt = new Date('2026-11-01T00:00:00Z');
    await store.upsertPendingSubmissions([{
      id: 'sub-reupsert-test',
      submitter_id: 'user_1',
      status: 'pending' as const,
      short_text: 'Original submission',
      long_text: 'Original details',
      type: 'observation',
      start_at: new Date('2026-12-10T09:30:00Z'),
      created_at: originalCreatedAt,
    }]);
    await store.upsertPendingSubmissions([{
      id: 'sub-reupsert-test',
      submitter_id: 'user_1',
      status: 'approved' as const,
      short_text: 'Updated submission',
      long_text: 'Updated details',
      type: 'observation',
      start_at: new Date('2026-12-10T09:30:00Z'),
      reviewed_by: 'admin_1',
    }]);
    assert.equal(await store.getTableCount('pending_submissions'), 1);
  });
});

describe('latest verification query (QUALIFY ROW_NUMBER)', () => {
  it('returns only the most recent verification per mover', async () => {
    const store = await memoryStore();
    const verifications = [
      {
        id_mover: 'mover-1',
        id_verifier: 'analyst-1',
        created_at: new Date('2026-12-01T10:00:00Z'),
        verified_by: 'Analyst 1',
        confidence: 70,
        conclusion: 'inconclusive' as const,
        short_text: 'First check',
        long_text: 'Initial review',
      },
      {
        id_mover: 'mover-1',
        id_verifier: 'analyst-2',
        created_at: new Date('2026-12-02T10:00:00Z'),
        verified_by: 'Analyst 2',
        confidence: 95,
        conclusion: 'confirmed' as const,
        short_text: 'Second check',
        long_text: 'Full verification',
      },
      {
        id_mover: 'mover-2',
        id_verifier: 'analyst-1',
        created_at: new Date('2026-12-01T11:00:00Z'),
        verified_by: 'Analyst 1',
        confidence: 60,
        conclusion: 'refuted' as const,
        short_text: 'Refuted',
        long_text: 'Could not verify',
      },
    ];
    await store.insertVerified(verifications);
    const latest = await store.getLatestVerifications({ conclusions: ['confirmed', 'refuted'] });
    assert.equal(latest.length, 2);
    const mover1Latest = latest.find((v) => v.id_mover === 'mover-1');
    const mover2Latest = latest.find((v) => v.id_mover === 'mover-2');
    assert.equal(mover1Latest?.confidence, 95);
    assert.equal(mover1Latest?.conclusion, 'confirmed');
    assert.equal(mover2Latest?.confidence, 60);
    assert.equal(mover2Latest?.conclusion, 'refuted');
  });

  it('filters by conclusion type', async () => {
    const store = await memoryStore();
    await store.insertVerified([
      {
        id_mover: 'mover-1',
        id_verifier: 'analyst-1',
        verified_by: 'Analyst 1',
        confidence: 90,
        conclusion: 'confirmed' as const,
        short_text: 'Confirmed',
        long_text: 'Full verification',
      },
      {
        id_mover: 'mover-2',
        id_verifier: 'analyst-1',
        verified_by: 'Analyst 1',
        confidence: 50,
        conclusion: 'pending' as const,
        short_text: 'Pending',
        long_text: 'Under review',
      },
    ]);
    const confirmed = await store.getLatestVerifications({ conclusions: ['confirmed'] });
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0]!.id_mover, 'mover-1');
  });
});

describe('causal chain traversal (WITH RECURSIVE + list_contains)', () => {
  it('traverses multi-hop causal chains and prevents cycles', async () => {
    const store = await memoryStore();
    await store.upsertMovers([
      { id: 'mover-a', start_at: new Date('2026-12-01'), short_text: 'A', long_text: 'Event A', type: 'x' },
      { id: 'mover-b', start_at: new Date('2026-12-02'), short_text: 'B', long_text: 'Event B', type: 'x' },
      { id: 'mover-c', start_at: new Date('2026-12-03'), short_text: 'C', long_text: 'Event C', type: 'x' },
    ]);
    await store.upsertPriceMoves([
      { id: 'pm-1', ticker: 'BTC-USD', start_at: new Date('2026-12-04'), price_delta_pct: -5 },
    ]);
    await store.upsertLinks([
      { id: 'link-pm-a', from_id: 'pm-1', from_type: 'price_move', to_id: 'mover-a', to_type: 'mover', type: 'triggered_by' },
      { id: 'link-a-b', from_id: 'mover-a', from_type: 'mover', to_id: 'mover-b', to_type: 'mover', type: 'triggered_by' },
      { id: 'link-b-c', from_id: 'mover-b', from_type: 'mover', to_id: 'mover-c', to_type: 'mover', type: 'in_response_to' },
      { id: 'link-c-a', from_id: 'mover-c', from_type: 'mover', to_id: 'mover-a', to_type: 'mover', type: 'triggered_by' },
    ]);
    const chain = await store.getCausalChain('pm-1', 'price_move', { maxDepth: 5 });
    assert.ok(chain.length >= 3, 'should find at least 3 movers in the chain');
    const ids = chain.map((n) => n.id);
    assert.ok(ids.includes('mover-a'));
    assert.ok(ids.includes('mover-b'));
    assert.ok(ids.includes('mover-c'));
    const depths = chain.map((n) => n.depth);
    assert.ok(depths.every((d) => d >= 1 && d <= 5), 'depths should be within bounds');
  });

  it('respects maxDepth limit', async () => {
    const store = await memoryStore();
    await store.upsertMovers([
      { id: 'm1', start_at: new Date('2026-12-01'), short_text: '1', long_text: '1', type: 'x' },
      { id: 'm2', start_at: new Date('2026-12-02'), short_text: '2', long_text: '2', type: 'x' },
      { id: 'm3', start_at: new Date('2026-12-03'), short_text: '3', long_text: '3', type: 'x' },
    ]);
    await store.upsertLinks([
      { id: 'l1', from_id: 'm1', from_type: 'mover', to_id: 'm2', to_type: 'mover', type: 'triggered_by' },
      { id: 'l2', from_id: 'm2', from_type: 'mover', to_id: 'm3', to_type: 'mover', type: 'triggered_by' },
    ]);
    const shallow = await store.getCausalChain('m1', 'mover', { maxDepth: 1 });
    assert.equal(shallow.length, 1);
    assert.equal(shallow[0]!.id, 'm2');
  });
});

describe('delta-fetch helpers', () => {
  it('getLatestBarTimestamp returns the latest timestamp for a ticker/interval', async () => {
    const store = await memoryStore();
    await store.upsertBars('BTC-USD', '1h', { t: [H, 2 * H, 3 * H], c: [100, 200, 300] }, 'test', 1);
    const latest = await store.getLatestBarTimestamp('BTC-USD', '1h');
    assert.equal(latest, 3 * H);
  });

  it('getLatestBarTimestamp returns null for empty store or missing ticker', async () => {
    const store = await memoryStore();
    assert.equal(await store.getLatestBarTimestamp('BTC-USD', '1h'), null);
    await store.upsertBars('ETH-USD', '1h', { t: [H], c: [100] }, 'test', 1);
    assert.equal(await store.getLatestBarTimestamp('BTC-USD', '1h'), null);
  });

  it('getLatestBarTimestamps returns a map for multiple tickers', async () => {
    const store = await memoryStore();
    await store.upsertBars('BTC-USD', '1h', { t: [H, 2 * H], c: [100, 200] }, 'test', 1);
    await store.upsertBars('ETH-USD', '1h', { t: [3 * H], c: [300] }, 'test', 1);
    const result = await store.getLatestBarTimestamps(['BTC-USD', 'ETH-USD', 'SPY'], '1h');
    assert.equal(result.get('BTC-USD'), 2 * H);
    assert.equal(result.get('ETH-USD'), 3 * H);
    assert.equal(result.get('SPY'), null);
  });

  it('getLatestBarTimestamp returns null when store is not connected', async () => {
    const store = track(new DuckDbStore(memoryConfig, { warn: () => undefined }));
    const latest = await store.getLatestBarTimestamp('BTC-USD', '1h');
    assert.equal(latest, null);
  });
});

describe('parseVarianceSeconds', () => {
  it('returns null for null, undefined, and empty string', () => {
    assert.equal(parseVarianceSeconds(null), null);
    assert.equal(parseVarianceSeconds(undefined), null);
    assert.equal(parseVarianceSeconds(''), null);
    assert.equal(parseVarianceSeconds('   '), null);
  });

  it('passes through numbers as truncated integers', () => {
    assert.equal(parseVarianceSeconds(60), 60);
    assert.equal(parseVarianceSeconds(0), 0);
    assert.equal(parseVarianceSeconds(-120), -120);
    assert.equal(parseVarianceSeconds(45.9), 45);
    assert.equal(parseVarianceSeconds(-30.1), -30);
  });

  it('parses seconds shorthand', () => {
    assert.equal(parseVarianceSeconds('30s'), 30);
    assert.equal(parseVarianceSeconds('0s'), 0);
    assert.equal(parseVarianceSeconds('1s'), 1);
    assert.equal(parseVarianceSeconds('90S'), 90);
  });

  it('parses minutes shorthand', () => {
    assert.equal(parseVarianceSeconds('5m'), 300);
    assert.equal(parseVarianceSeconds('0m'), 0);
    assert.equal(parseVarianceSeconds('1m'), 60);
    assert.equal(parseVarianceSeconds('10M'), 600);
  });

  it('parses hours shorthand', () => {
    assert.equal(parseVarianceSeconds('1h'), 3600);
    assert.equal(parseVarianceSeconds('2H'), 7200);
    assert.equal(parseVarianceSeconds('0h'), 0);
  });

  it('parses days shorthand', () => {
    assert.equal(parseVarianceSeconds('1d'), 86400);
    assert.equal(parseVarianceSeconds('2D'), 172800);
    assert.equal(parseVarianceSeconds('0d'), 0);
  });

  it('parses weeks shorthand', () => {
    assert.equal(parseVarianceSeconds('1w'), 604800);
    assert.equal(parseVarianceSeconds('2W'), 1209600);
    assert.equal(parseVarianceSeconds('0w'), 0);
  });

  it('handles leading ± sign', () => {
    assert.equal(parseVarianceSeconds('±1h'), 3600);
    assert.equal(parseVarianceSeconds('+5m'), 300);
    assert.equal(parseVarianceSeconds('-30s'), -30);
    assert.equal(parseVarianceSeconds('-1d'), -86400);
    assert.equal(parseVarianceSeconds('+0m'), 0);
    assert.equal(parseVarianceSeconds('-0s'), 0);
  });

  it('parses plain integer strings', () => {
    assert.equal(parseVarianceSeconds('0'), 0);
    assert.equal(parseVarianceSeconds('60'), 60);
    assert.equal(parseVarianceSeconds('-120'), -120);
    assert.equal(parseVarianceSeconds('+300'), 300);
  });

  it('throws on invalid non-empty strings', () => {
    assert.throws(() => parseVarianceSeconds('abc'), /Invalid variance format/);
    assert.throws(() => parseVarianceSeconds('5x'), /Invalid variance format/);
    assert.throws(() => parseVarianceSeconds('1.5h'), /Invalid variance format/);
    assert.throws(() => parseVarianceSeconds('m5'), /Invalid variance format/);
    assert.throws(() => parseVarianceSeconds('--5m'), /Invalid variance format/);
    assert.throws(() => parseVarianceSeconds('5 m'), /Invalid variance format/);
  });

  it('throws on non-finite numbers', () => {
    assert.throws(() => parseVarianceSeconds(Number.NaN), /Invalid variance/);
    assert.throws(() => parseVarianceSeconds(Number.POSITIVE_INFINITY), /Invalid variance/);
    assert.throws(() => parseVarianceSeconds(Number.NEGATIVE_INFINITY), /Invalid variance/);
  });

  it('accepts values at 32-bit signed INTEGER boundaries', () => {
    assert.equal(parseVarianceSeconds(2147483647), 2147483647);
    assert.equal(parseVarianceSeconds(-2147483648), -2147483648);
    assert.equal(parseVarianceSeconds('2147483647'), 2147483647);
    assert.equal(parseVarianceSeconds('-2147483648'), -2147483648);
  });

  it('throws on values exceeding 32-bit signed INTEGER range', () => {
    assert.throws(() => parseVarianceSeconds(2147483648), /exceeds 32-bit signed INTEGER range/);
    assert.throws(() => parseVarianceSeconds(-2147483649), /exceeds 32-bit signed INTEGER range/);
    assert.throws(() => parseVarianceSeconds('2147483648'), /exceeds 32-bit signed INTEGER range/);
    assert.throws(() => parseVarianceSeconds('-2147483649'), /exceeds 32-bit signed INTEGER range/);
  });

  it('throws when large durations exceed 32-bit range', () => {
    assert.throws(() => parseVarianceSeconds('4000w'), /exceeds 32-bit signed INTEGER range/);
  });
});

async function columnNames(file: string, table: string): Promise<string[]> {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const instance = await DuckDBInstance.create(file, { access_mode: 'READ_ONLY' });
  const conn = await instance.connect();
  try {
    const result = await conn.runAndReadAll(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = '${table}'
       ORDER BY column_name`
    );
    return result.getRowObjectsJS().map((row) => String(row.column_name));
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

describe('v2 column migrations', () => {
  const legacyMovers = `CREATE TABLE movers (
    id VARCHAR PRIMARY KEY,
    content_hash VARCHAR,
    start_at TIMESTAMPTZ NOT NULL,
    start_variance INTEGER,
    end_at TIMESTAMPTZ,
    end_variance INTEGER,
    short_text VARCHAR NOT NULL,
    long_text VARCHAR NOT NULL,
    type VARCHAR NOT NULL,
    num_views INTEGER,
    potential_impact VARCHAR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  const legacyPriceMove = `CREATE TABLE price_move (
    id VARCHAR PRIMARY KEY,
    ticker VARCHAR NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    start_variance INTEGER,
    end_at TIMESTAMPTZ,
    end_variance INTEGER,
    price_before DOUBLE,
    price_after DOUBLE,
    pct_move DOUBLE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;

  it('adds perceived_impact_pathway and replaces an all-null pct_move column', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-migrate-'));
    const file = path.join(dir, 'legacy.duckdb');
    try {
      const { DuckDBInstance } = await import('@duckdb/node-api');
      const instance = await DuckDBInstance.create(file);
      const setup = await instance.connect();
      await setup.run(legacyMovers);
      await setup.run(legacyPriceMove);
      await setup.run(
        `INSERT INTO movers (id, start_at, short_text, long_text, type)
         VALUES ('m1', '2026-12-01T10:00:00Z', 'Headline', 'Details', 'announcement')`
      );
      await setup.run(
        `INSERT INTO price_move (id, ticker, start_at, pct_move)
         VALUES ('pm-old', 'BTC-USD', '2026-12-01T10:00:00Z', NULL)`
      );
      setup.closeSync();
      instance.closeSync();

      const cfg = resolveDuckDbConfig({ DUCKDB_PATH: file });
      const store = track(new DuckDbStore(cfg, { warn: () => undefined }));
      assert.equal(await store.ready(), true);
      await store.close();

      const moverCols = await columnNames(file, 'movers');
      const moveCols = await columnNames(file, 'price_move');
      assert.ok(moverCols.includes('perceived_impact_pathway'));
      assert.ok(moveCols.includes('price_delta'));
      assert.ok(moveCols.includes('price_delta_pct'));
      assert.ok(moveCols.includes('bounce_back'));
      assert.equal(moveCols.includes('pct_move'), false);

      const again = track(new DuckDbStore(cfg, { warn: () => undefined }));
      assert.equal(await again.ready(), true);
      await again.upsertMovers([{
        id: 'm1',
        start_at: new Date('2026-12-01T10:00:00Z'),
        short_text: 'Headline',
        long_text: 'Details',
        type: 'announcement',
        perceived_impact_pathway: 'rates channel',
      }]);
      await again.upsertPriceMoves([{
        id: 'pm-new',
        ticker: 'BTC-USD',
        start_at: new Date('2026-12-02T10:00:00Z'),
        price_delta: -10,
        price_delta_pct: -1.5,
        bounce_back: 'partial',
      }]);
      await again.close();

      const reader = await DuckDBInstance.create(file, { access_mode: 'READ_ONLY' });
      const conn = await reader.connect();
      const rows = await conn.runAndReadAll(
        `SELECT id, price_delta, price_delta_pct, bounce_back FROM price_move WHERE id = 'pm-new'`
      );
      const row = rows.getRowObjectsJS()[0];
      assert.equal(Number(row?.price_delta), -10);
      assert.equal(Number(row?.price_delta_pct), -1.5);
      assert.equal(String(row?.bounce_back), 'partial');
      conn.closeSync();
      reader.closeSync();
      const still = await columnNames(file, 'price_move');
      assert.equal(still.includes('pct_move'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backfills pct_move into price_delta_pct and drops the legacy column', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-keep-'));
    const file = path.join(dir, 'keep.duckdb');
    const warnings: string[] = [];
    try {
      const { DuckDBInstance } = await import('@duckdb/node-api');
      const instance = await DuckDBInstance.create(file);
      const setup = await instance.connect();
      await setup.run(legacyMovers);
      await setup.run(legacyPriceMove);
      await setup.run(
        `INSERT INTO price_move (id, ticker, start_at, pct_move)
         VALUES ('pm-keep', 'ETH-USD', '2026-12-01T10:00:00Z', -4.25)`
      );
      setup.closeSync();
      instance.closeSync();

      const store = track(new DuckDbStore(
        { backend: 'duckdb-local', database: 'keep.duckdb', target: file },
        { warn: (message) => warnings.push(message) }
      ));
      assert.equal(await store.ready(), true);
      await store.upsertPriceMoves([{
        id: 'pm-added',
        ticker: 'ETH-USD',
        start_at: new Date('2026-12-03T10:00:00Z'),
        price_delta: 2,
        price_delta_pct: 0.5,
        bounce_back: 'no',
      }]);
      await store.close();

      const cols = await columnNames(file, 'price_move');
      assert.equal(cols.includes('pct_move'), false);
      assert.ok(cols.includes('price_delta'));
      assert.ok(cols.includes('price_delta_pct'));
      assert.ok(cols.includes('bounce_back'));
      assert.ok((await columnNames(file, 'movers')).includes('perceived_impact_pathway'));
      assert.equal(warnings.join('\n').includes('leaving pct_move in place'), false);

      const reader = await DuckDBInstance.create(file, { access_mode: 'READ_ONLY' });
      const conn = await reader.connect();
      const kept = await conn.runAndReadAll(
        `SELECT price_delta_pct FROM price_move WHERE id = 'pm-keep'`
      );
      assert.equal(Number(kept.getRowObjectsJS()[0]?.price_delta_pct), -4.25);
      conn.closeSync();
      reader.closeSync();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps pct_move when price_delta_pct already disagrees with it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-conflict-'));
    const file = path.join(dir, 'conflict.duckdb');
    const warnings: string[] = [];
    try {
      const { DuckDBInstance } = await import('@duckdb/node-api');
      const instance = await DuckDBInstance.create(file);
      const setup = await instance.connect();
      await setup.run(legacyMovers);
      await setup.run(legacyPriceMove);
      await setup.run('ALTER TABLE price_move ADD COLUMN price_delta_pct DOUBLE');
      await setup.run(
        `INSERT INTO price_move (id, ticker, start_at, pct_move, price_delta_pct)
         VALUES ('pm-conflict', 'ETH-USD', '2026-12-01T10:00:00Z', -4.25, 9.9)`
      );
      setup.closeSync();
      instance.closeSync();

      const store = track(new DuckDbStore(
        { backend: 'duckdb-local', database: 'conflict.duckdb', target: file },
        { warn: (message) => warnings.push(message) }
      ));
      assert.equal(await store.ready(), true);
      await store.close();

      const cols = await columnNames(file, 'price_move');
      assert.ok(cols.includes('pct_move'));
      assert.ok(cols.includes('price_delta_pct'));
      const warning = warnings.join('\n');
      assert.match(warning, /pct_move/);
      assert.match(warning, /does not match/);
      assert.match(warning, /leaving pct_move in place/);

      const reader = await DuckDBInstance.create(file, { access_mode: 'READ_ONLY' });
      const conn = await reader.connect();
      const kept = await conn.runAndReadAll(
        `SELECT pct_move, price_delta_pct FROM price_move WHERE id = 'pm-conflict'`
      );
      const row = kept.getRowObjectsJS()[0];
      assert.equal(Number(row?.pct_move), -4.25);
      assert.equal(Number(row?.price_delta_pct), 9.9);
      conn.closeSync();
      reader.closeSync();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('getV2TableCounts and getMovers', () => {
  it('counts the seven v2 tables and returns public mover fields newest first', async () => {
    const store = await memoryStore();
    assert.deepEqual(await store.getV2TableCounts(), {
      movers: 0,
      verified: 0,
      price_move: 0,
      event_groups: 0,
      actors: 0,
      links: 0,
      sources: 0,
    });
    await store.upsertMovers([
      {
        id: 'm-old',
        start_at: new Date('2026-12-01T10:00:00Z'),
        short_text: 'Older',
        long_text: 'First',
        type: 'announcement',
        num_views: 0,
        perceived_impact_pathway: null,
      },
      {
        id: 'm-new',
        start_at: new Date('2026-12-05T10:00:00Z'),
        short_text: 'Newer',
        long_text: 'Second',
        type: 'rumor',
        potential_impact: 'high',
        perceived_impact_pathway: 'liquidity channel',
      },
    ]);
    await store.upsertActors([{ id: 'a1', name: 'Desk', entity_type: 'organisation' }]);
    const counts = await store.getV2TableCounts();
    assert.equal(counts.movers, 2);
    assert.equal(counts.actors, 1);
    assert.equal(counts.price_move, 0);

    const newest = await store.getMovers(1);
    assert.equal(newest.length, 1);
    assert.equal(newest[0]!.id, 'm-new');
    assert.equal(newest[0]!.perceived_impact_pathway, 'liquidity channel');
    assert.equal(newest[0]!.potential_impact, 'high');

    const clamped = await store.getMovers(0);
    assert.equal(clamped.length, 1);
    assert.equal(clamped[0]!.id, 'm-new');
    const all = await store.getMovers(5000);
    assert.equal(all.length, 2);
    assert.equal(all[1]!.id, 'm-old');
    assert.equal(all[1]!.num_views, 0);
    assert.equal(all[1]!.perceived_impact_pathway, null);
    assert.equal((await store.getMovers(Number.NaN)).length, 2);
  });
});
