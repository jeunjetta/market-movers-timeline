import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PRICE_BARS_DDL,
  type ConnectionLike,
  type CreateInstance,
  type InstanceLike,
} from '../server/duckdb-store.js';
import {
  BACKFILL_SOURCE,
  BACKFILL_START_MS,
  COINBASE_MAX_CANDLES,
  DAY_MS,
  backfillBarsMain,
  backfillStoredDailyBars,
  fetchClosedDailyBtcCandles,
  lastClosedDailyBucketMs,
  openBackfillDatabase,
  parseBackfillArgs,
  planDailyCandlePages,
  resolveBackfillDbConfig,
  type BackfillConnection,
} from '../scripts/backfill-bars.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'test-motherduck-token';
const START = BACKFILL_START_MS;

const connections: BackfillConnection[] = [];

function track(conn: BackfillConnection): BackfillConnection {
  connections.push(conn);
  return conn;
}

afterEach(() => {
  for (const conn of connections.splice(0)) conn.close();
});

function day(offset: number): number {
  return START + offset * DAY_MS;
}

function candle(tsMs: number, close: number): number[] {
  return [tsMs / 1000, 1, 2, 3, close, 4];
}

interface ScriptedFetch {
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  urls: URL[];
}

function windowFetch(extra: unknown[] = []): ScriptedFetch {
  const urls: URL[] = [];
  return {
    urls,
    async fetchImpl(url) {
      const parsed = new URL(url);
      urls.push(parsed);
      const start = Date.parse(parsed.searchParams.get('start') ?? '');
      const end = Date.parse(parsed.searchParams.get('end') ?? '');
      const rows: unknown[] = [...extra];
      for (let ts = start; ts <= end; ts += DAY_MS)
        rows.push(candle(ts, 50_000 + (ts - START) / DAY_MS));
      return Response.json(rows);
    },
  };
}

function guarding(conn: BackfillConnection): BackfillConnection {
  const check = (sql: string) => {
    const trimmed = sql.trim().toLowerCase();
    assert.equal(/\b(update|delete|drop|alter)\b/.test(trimmed), false, sql);
  };
  let closed = false;
  return track({
    run(sql, values, types) {
      check(sql);
      return conn.run(sql, values, types);
    },
    runAndReadAll(sql, values, types) {
      check(sql);
      return conn.runAndReadAll(sql, values, types);
    },
    close() {
      if (closed) return;
      closed = true;
      conn.close();
    },
  });
}

/** CLI teardown must not close a connection the test still reads. */
function keepOpen(conn: BackfillConnection): BackfillConnection {
  return {
    run: (sql, values, types) => conn.run(sql, values, types),
    runAndReadAll: (sql, values, types) => conn.runAndReadAll(sql, values, types),
    close() {
      return undefined;
    },
  };
}

async function memory(): Promise<BackfillConnection> {
  const conn = await openBackfillDatabase({
    backend: 'duckdb-memory',
    database: ':memory:',
    target: ':memory:',
  });
  return guarding(conn);
}

interface BarRow {
  ticker: string;
  interval: string;
  tsMs: number;
  close: number;
  source: string;
  fetchedAt: number;
}

async function seed(conn: BackfillConnection, rows: readonly BarRow[]): Promise<void> {
  await conn.run(PRICE_BARS_DDL);
  for (const row of rows) {
    await conn.run(
      'INSERT INTO price_bars (ticker, "interval", ts_ms, close, source, fetched_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [row.ticker, row.interval, row.tsMs, row.close, row.source, row.fetchedAt]
    );
  }
}

async function readAll(conn: BackfillConnection): Promise<BarRow[]> {
  const result = await conn.runAndReadAll(
    'SELECT ticker, "interval", ts_ms, close, source, fetched_at FROM price_bars ORDER BY ticker, "interval", ts_ms'
  );
  return result.getRowObjectsJS().map((row) => ({
    ticker: String(row.ticker),
    interval: String(row.interval),
    tsMs: Number(row.ts_ms),
    close: Number(row.close),
    source: String(row.source),
    fetchedAt: Number(row.fetched_at),
  }));
}

describe('parseBackfillArgs', () => {
  it('accepts dry-run, prod, and help', () => {
    assert.deepEqual(parseBackfillArgs([]), { dryRun: false, prod: false, help: false });
    assert.deepEqual(parseBackfillArgs(['--dry-run', '--prod']), {
      dryRun: true,
      prod: true,
      help: false,
    });
    assert.equal(parseBackfillArgs(['--help']).help, true);
    assert.equal(parseBackfillArgs(['-h']).help, true);
  });

  it('rejects unknown arguments', () => {
    assert.throws(
      () => parseBackfillArgs(['--i-really-mean-prod']),
      /Unknown argument: --i-really-mean-prod/
    );
    assert.throws(() => parseBackfillArgs(['--prod=yes']), /Unknown argument/);
  });
});

describe('resolveBackfillDbConfig', () => {
  it('lets DUCKDB_PATH take precedence over MOTHERDUCK_TOKEN', () => {
    const file = resolveBackfillDbConfig({
      DUCKDB_PATH: ' data/local.duckdb ',
      MOTHERDUCK_TOKEN: TOKEN,
      MOTHERDUCK_DB: 'market-movers-db',
    });
    assert.equal(file.backend, 'duckdb-local');
    assert.equal(file.target, 'data/local.duckdb');
    assert.equal(file.token, undefined);

    const memoryConfig = resolveBackfillDbConfig({
      DUCKDB_PATH: ':memory:',
      MOTHERDUCK_TOKEN: TOKEN,
    });
    assert.equal(memoryConfig.backend, 'duckdb-memory');
    assert.equal(memoryConfig.token, undefined);

    const blank = resolveBackfillDbConfig({
      DUCKDB_PATH: '   ',
      MOTHERDUCK_TOKEN: TOKEN,
      MMT_ALLOW_PROD: '1',
    });
    assert.equal(blank.backend, 'motherduck');
    assert.equal(blank.target, 'md:market-movers-db');
    assert.equal(blank.token, TOKEN);
  });

  it('treats an md: DUCKDB_PATH as MotherDuck and keeps the token', () => {
    const named = resolveBackfillDbConfig({
      DUCKDB_PATH: 'motherduck:other_db',
      MOTHERDUCK_TOKEN: TOKEN,
      MMT_ALLOW_PROD: '1',
    });
    assert.equal(named.backend, 'motherduck');
    assert.equal(named.database, 'other_db');
    assert.equal(named.target, 'md:other_db');
    assert.equal(named.token, TOKEN);
  });
});

describe('daily candle pages', () => {
  it('stops at the last closed UTC day and pages within the 300-candle limit', () => {
    assert.equal(lastClosedDailyBucketMs(Date.UTC(2026, 11, 21, 23, 35)), Date.UTC(2026, 11, 20));
    assert.equal(lastClosedDailyBucketMs(Date.UTC(2026, 11, 21, 0, 0, 0)), Date.UTC(2026, 11, 20));
    assert.throws(() => lastClosedDailyBucketMs(Number.NaN), /finite/);

    const exact = planDailyCandlePages(START, day(299), COINBASE_MAX_CANDLES);
    assert.equal(exact.length, 1);
    assert.equal((exact[0]!.endMs - exact[0]!.startMs) / DAY_MS + 1, 300);

    const paged = planDailyCandlePages(START, day(300), COINBASE_MAX_CANDLES);
    assert.equal(paged.length, 2);
    assert.equal(paged[0]!.startMs, START);
    assert.equal(paged[1]!.startMs, paged[0]!.endMs + DAY_MS);
    assert.equal(paged[1]!.endMs, day(300));
    assert.equal(planDailyCandlePages(START, day(-1), 300).length, 0);
    assert.throws(() => planDailyCandlePages(START, day(1), 0), /page size/);
    assert.throws(() => planDailyCandlePages(START, day(1), 301), /page size/);
  });
});

describe('stored daily backfill', () => {
  const fetchedAt = 1_700_000_000_123;

  it('inserts missing daily bars, leaves existing rows and finer bars alone, and inserts 0 on a second run', async () => {
    const conn = await memory();
    const seeded: BarRow[] = [
      {
        ticker: 'BTC-USD',
        interval: '1d',
        tsMs: day(0),
        close: 11111.5,
        source: 'sheet',
        fetchedAt: 10,
      },
      {
        ticker: 'BTC-USD',
        interval: '1h',
        tsMs: day(1),
        close: 22222.25,
        source: 'coinbase',
        fetchedAt: 20,
      },
      {
        ticker: 'BTC-USD',
        interval: '6h',
        tsMs: day(1),
        close: 33333.75,
        source: 'coinbase',
        fetchedAt: 30,
      },
      {
        ticker: 'ETH-USD',
        interval: '1d',
        tsMs: day(1),
        close: 4444.5,
        source: 'yahoo',
        fetchedAt: 40,
      },
    ];
    await seed(conn, seeded);
    const scripted = windowFetch([
      candle(day(-5), 1),
      'bad',
      [1, 2],
      candle(day(1), 0),
      candle(day(1), Number.NaN),
      candle(day(4), 99999),
    ]);
    const nowMs = day(3) + 15 * 3_600_000;

    const first = await backfillStoredDailyBars(conn, {
      fetchImpl: scripted.fetchImpl,
      nowMs,
      fetchedAtMs: fetchedAt,
    });
    assert.equal(first.fetched, 3);
    assert.equal(first.inserted, 2);
    assert.equal(first.skipped, 1);
    assert.equal(first.requests, 1);
    assert.equal(scripted.urls.length, 1);
    const url = scripted.urls[0]!;
    assert.equal(url.pathname, '/products/BTC-USD/candles');
    assert.equal(url.searchParams.get('granularity'), '86400');
    assert.equal(Date.parse(url.searchParams.get('start') ?? ''), START);
    assert.equal(Date.parse(url.searchParams.get('end') ?? ''), day(2));

    const after = await readAll(conn);
    assert.deepEqual(after, [
      seeded[0],
      {
        ticker: 'BTC-USD',
        interval: '1d',
        tsMs: day(1),
        close: 50_001,
        source: BACKFILL_SOURCE,
        fetchedAt,
      },
      {
        ticker: 'BTC-USD',
        interval: '1d',
        tsMs: day(2),
        close: 50_002,
        source: BACKFILL_SOURCE,
        fetchedAt,
      },
      seeded[1],
      seeded[2],
      seeded[3],
    ]);
    const preserved = after.find((row) => row.interval === '1d' && row.tsMs === day(0));
    assert.equal(preserved?.close, 11111.5);
    assert.equal(preserved?.source, 'sheet');
    assert.equal(preserved?.fetchedAt, 10);
    assert.equal(after.filter((row) => row.interval === '1h').length, 1);
    assert.equal(after.filter((row) => row.interval === '6h').length, 1);
    assert.equal(after.filter((row) => row.ticker === 'ETH-USD').length, 1);

    const second = await backfillStoredDailyBars(conn, {
      fetchImpl: scripted.fetchImpl,
      nowMs,
      fetchedAtMs: fetchedAt + 50,
    });
    assert.equal(second.fetched, 3);
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, 3);
    assert.deepEqual(await readAll(conn), after);
  });

  it('paginates a range longer than 300 daily candles and does not rewrite those rows', async () => {
    const conn = await memory();
    const scripted = windowFetch();
    const nowMs = day(301) + 3_600_000;
    const first = await backfillStoredDailyBars(conn, {
      fetchImpl: scripted.fetchImpl,
      nowMs,
      fetchedAtMs: fetchedAt,
    });
    assert.equal(scripted.urls.length, 2);
    assert.equal(first.requests, 2);
    assert.equal(first.fetched, 301);
    assert.equal(first.inserted, 301);
    assert.equal(first.skipped, 0);
    for (const url of scripted.urls) {
      const start = Date.parse(url.searchParams.get('start') ?? '');
      const end = Date.parse(url.searchParams.get('end') ?? '');
      assert.equal(url.searchParams.get('granularity'), '86400');
      assert.ok((end - start) / DAY_MS + 1 <= COINBASE_MAX_CANDLES);
    }
    assert.equal(Date.parse(scripted.urls[0]!.searchParams.get('start') ?? ''), START);
    assert.equal(Date.parse(scripted.urls[1]!.searchParams.get('end') ?? ''), day(300));
    assert.equal((await readAll(conn)).length, 301);

    const second = await backfillStoredDailyBars(conn, {
      fetchImpl: scripted.fetchImpl,
      nowMs,
      fetchedAtMs: fetchedAt,
    });
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, 301);
    assert.equal((await readAll(conn)).length, 301);
  });

  it('dry-run reports counts and writes nothing', async () => {
    const conn = await memory();
    await seed(conn, [
      { ticker: 'BTC-USD', interval: '1d', tsMs: day(0), close: 10, source: 'sheet', fetchedAt: 1 },
    ]);
    const sql: string[] = [];
    const wrapped: BackfillConnection = {
      run(sqlText, values, types) {
        sql.push(sqlText);
        return conn.run(sqlText, values, types);
      },
      runAndReadAll: (sqlText, values, types) => conn.runAndReadAll(sqlText, values, types),
      close() {
        conn.close();
      },
    };
    const scripted = windowFetch();
    const result = await backfillStoredDailyBars(wrapped, {
      fetchImpl: scripted.fetchImpl,
      nowMs: day(2) + 1000,
      dryRun: true,
    });
    assert.deepEqual(
      { fetched: result.fetched, inserted: result.inserted, skipped: result.skipped },
      { fetched: 2, inserted: 0, skipped: 1 }
    );
    assert.equal(
      sql.some((statement) => statement.toLowerCase().includes('insert')),
      false
    );
    assert.deepEqual(await readAll(conn), [
      { ticker: 'BTC-USD', interval: '1d', tsMs: day(0), close: 10, source: 'sheet', fetchedAt: 1 },
    ]);
  });

  it('writes nothing when Coinbase fails mid-pagination', async () => {
    const conn = await memory();
    await seed(conn, [
      {
        ticker: 'BTC-USD',
        interval: '1h',
        tsMs: day(0),
        close: 7,
        source: 'coinbase',
        fetchedAt: 3,
      },
    ]);
    let calls = 0;
    const fetchImpl = async (url: string) => {
      calls += 1;
      if (calls === 2) return new Response('nope', { status: 500 });
      const parsed = new URL(url);
      const start = Date.parse(parsed.searchParams.get('start') ?? '');
      const end = Date.parse(parsed.searchParams.get('end') ?? '');
      const rows = [];
      for (let ts = start; ts <= end; ts += DAY_MS) rows.push(candle(ts, 12));
      return Response.json(rows);
    };
    await assert.rejects(
      () => backfillStoredDailyBars(conn, { fetchImpl, nowMs: day(301) + 1000 }),
      /Coinbase candles HTTP 500/
    );
    assert.deepEqual(await readAll(conn), [
      {
        ticker: 'BTC-USD',
        interval: '1h',
        tsMs: day(0),
        close: 7,
        source: 'coinbase',
        fetchedAt: 3,
      },
    ]);
  });

  it('rejects a non-array payload, a network error, a bad body, and non-JSON', async () => {
    const conn = await memory();
    await conn.run(PRICE_BARS_DDL);
    const nowMs = day(2) + 1000;
    await assert.rejects(
      () =>
        backfillStoredDailyBars(conn, {
          fetchImpl: async () => Response.json({ candles: [] }),
          nowMs,
        }),
      /not an array/
    );
    await assert.rejects(
      () =>
        backfillStoredDailyBars(conn, {
          fetchImpl: async () => {
            throw new Error('socket hang up');
          },
          nowMs,
        }),
      /request failed: socket hang up/
    );
    await assert.rejects(
      () =>
        backfillStoredDailyBars(conn, {
          fetchImpl: async () =>
            ({
              ok: true,
              status: 200,
              text: async () => {
                throw new Error('truncated');
              },
            }) as unknown as Response,
          nowMs,
        }),
      /body read failed: truncated/
    );
    await assert.rejects(
      () =>
        backfillStoredDailyBars(conn, {
          fetchImpl: async () => new Response('<html>', { status: 200 }),
          nowMs,
        }),
      /non-JSON/
    );
    assert.deepEqual(await readAll(conn), []);
  });

  it('fetches nothing when today is still the first day of the window', async () => {
    const conn = await memory();
    let calls = 0;
    const result = await backfillStoredDailyBars(conn, {
      fetchImpl: async () => {
        calls += 1;
        return Response.json([]);
      },
      nowMs: START,
    });
    assert.equal(calls, 0);
    assert.deepEqual(
      { fetched: result.fetched, inserted: result.inserted, skipped: result.skipped },
      { fetched: 0, inserted: 0, skipped: 0 }
    );
  });

  it('rolls back when the insert fails and keeps the seeded row', async () => {
    const conn = await memory();
    await seed(conn, [
      { ticker: 'BTC-USD', interval: '1d', tsMs: day(0), close: 10, source: 'sheet', fetchedAt: 1 },
    ]);
    let rollbacks = 0;
    const wrapped: BackfillConnection = {
      async run(sql, values, types) {
        if (sql.includes('INSERT OR IGNORE')) throw new Error('insert failed');
        if (sql === 'ROLLBACK') rollbacks += 1;
        return conn.run(sql, values, types);
      },
      runAndReadAll: (sql, values, types) => conn.runAndReadAll(sql, values, types),
      close() {
        conn.close();
      },
    };
    await assert.rejects(
      () =>
        backfillStoredDailyBars(wrapped, {
          fetchImpl: windowFetch().fetchImpl,
          nowMs: day(2) + 1000,
        }),
      /insert failed/
    );
    assert.equal(rollbacks, 1);
    assert.equal((await readAll(conn)).length, 1);
  });

  it('surfaces the insert error when rollback also fails', async () => {
    const conn = await memory();
    const wrapped: BackfillConnection = {
      async run(sql, values, types) {
        if (sql.includes('INSERT OR IGNORE')) throw new Error('insert failed');
        if (sql === 'ROLLBACK') throw new Error('rollback failed');
        return conn.run(sql, values, types);
      },
      runAndReadAll: (sql, values, types) => conn.runAndReadAll(sql, values, types),
      close() {
        conn.close();
      },
    };
    await assert.rejects(
      () =>
        backfillStoredDailyBars(wrapped, {
          fetchImpl: windowFetch().fetchImpl,
          nowMs: day(2) + 1000,
        }),
      /insert failed/
    );
  });
});

describe('backfill:bars command', () => {
  it('refuses MotherDuck unless --prod is passed, and does not fetch or connect', async () => {
    let fetched = 0;
    let opened = 0;
    const refused = await backfillBarsMain(
      [],
      { MOTHERDUCK_TOKEN: TOKEN, DUCKDB_PATH: '' },
      {
        fetchImpl: async () => {
          fetched += 1;
          return Response.json([]);
        },
        openDb: async () => {
          opened += 1;
          throw new Error('should not open');
        },
      }
    );
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Refusing to connect to MotherDuck outside production/);
    assert.equal(refused.stderr.includes(TOKEN), false);
    assert.equal(refused.stdout, '');
    assert.equal(fetched, 0);
    assert.equal(opened, 0);

    const encodedSecret = 'tok/en value';
    const encoded = await backfillBarsMain([], { MOTHERDUCK_TOKEN: encodedSecret });
    assert.equal(encoded.code, 1);
    assert.equal(encoded.stderr.includes(encodedSecret), false);
    assert.equal(encoded.stderr.includes(encodeURIComponent(encodedSecret)), false);

    const allowed = await backfillBarsMain(
      ['--prod', '--dry-run'],
      { MOTHERDUCK_TOKEN: TOKEN },
      {
        nowMs: day(1) + 1000,
        fetchImpl: windowFetch().fetchImpl,
        openDb: async () => memory(),
      }
    );
    assert.equal(allowed.code, 0, allowed.stderr);
    assert.match(allowed.stdout, /target: motherduck market-movers-db/);
    assert.match(allowed.stdout, /fetched: 1/);
    assert.match(allowed.stdout, /inserted: 0/);
    assert.match(allowed.stdout, /skipped: 0/);
    assert.match(allowed.stdout, /dry-run: no rows written/);
    assert.equal(allowed.stdout.includes(TOKEN), false);
  });

  it('writes the local database when DUCKDB_PATH is set beside a token', async () => {
    const conn = await memory();
    const scripted = windowFetch();
    const first = await backfillBarsMain(
      [],
      { DUCKDB_PATH: ':memory:', MOTHERDUCK_TOKEN: TOKEN },
      {
        nowMs: day(2) + 1000,
        fetchImpl: scripted.fetchImpl,
        openDb: async (config) => {
          assert.equal(config.backend, 'duckdb-memory');
          assert.equal(config.token, undefined);
          return keepOpen(conn);
        },
      }
    );
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /target: duckdb-memory :memory:/);
    assert.match(first.stdout, /fetched: 2/);
    assert.match(first.stdout, /inserted: 2/);
    assert.match(first.stdout, /skipped: 0/);
    assert.equal(first.stdout.includes(TOKEN), false);

    const second = await backfillBarsMain(
      [],
      { DUCKDB_PATH: ':memory:', MOTHERDUCK_TOKEN: TOKEN },
      {
        nowMs: day(2) + 1000,
        fetchImpl: scripted.fetchImpl,
        openDb: async () => keepOpen(conn),
      }
    );
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /inserted: 0/);
    assert.match(second.stdout, /skipped: 2/);
    const rows = await readAll(conn);
    assert.equal(rows.length, 2);
    assert.equal(
      rows.every((row) => row.ticker === 'BTC-USD' && row.interval === '1d'),
      true
    );
  });

  it('prints help and rejects a bad MotherDuck database name before connecting', async () => {
    const help = await backfillBarsMain(['--help'], { MOTHERDUCK_TOKEN: TOKEN });
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--prod/);
    assert.equal(help.stdout.includes(TOKEN), false);

    let opened = 0;
    const bad = await backfillBarsMain(
      ['--prod'],
      {
        MOTHERDUCK_TOKEN: TOKEN,
        MOTHERDUCK_DB: 'db?motherduck_token=' + TOKEN,
      },
      {
        openDb: async () => {
          opened += 1;
          throw new Error('should not open');
        },
      }
    );
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /MOTHERDUCK_DB/);
    assert.equal(bad.stderr.includes(TOKEN), false);
    assert.equal(opened, 0);
  });

  it('opens a local file, creating the parent directory, and reports a sanitized connect error', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-backfill-'));
    const file = path.join(dir, 'nested', 'bars.duckdb');
    try {
      const conn = await openBackfillDatabase({
        backend: 'duckdb-local',
        database: 'bars.duckdb',
        target: file,
      });
      connections.push(conn);
      await conn.run(PRICE_BARS_DDL);
      await conn.run(
        "INSERT INTO price_bars (ticker, \"interval\", ts_ms, close, source, fetched_at) VALUES ('BTC-USD', '1h', 10, 1, 'coinbase', 2)"
      );
      conn.close();
      const reopened = await openBackfillDatabase({
        backend: 'duckdb-local',
        database: 'bars.duckdb',
        target: file,
      });
      connections.push(reopened);
      const rows = await readAll(reopened);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.interval, '1h');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const failed = await backfillBarsMain(
      ['--prod'],
      { MOTHERDUCK_TOKEN: TOKEN },
      {
        nowMs: day(1) + 1000,
        fetchImpl: windowFetch().fetchImpl,
        createInstance: async () => {
          throw new Error('connect failed motherduck_token=' + TOKEN + ' bearer ' + TOKEN);
        },
      }
    );
    assert.equal(failed.code, 1);
    assert.equal(failed.stderr.includes(TOKEN), false);
    assert.match(failed.stderr, /\[redacted\]/);
  });
});

describe('MotherDuck connection fallback', () => {
  function fakeInstance(): InstanceLike {
    const conn: ConnectionLike = {
      async run() {
        return undefined;
      },
      async runAndReadAll() {
        return { getRowObjectsJS: () => [] };
      },
      closeSync() {
        return undefined;
      },
    };
    return {
      async connect() {
        return conn;
      },
      closeSync() {
        return undefined;
      },
    };
  }

  it('retries with the token in the connection string when the option is unrecognized', async () => {
    const targets: string[] = [];
    const createInstance: CreateInstance = async (target, options) => {
      targets.push(target);
      if (options) throw new Error('option motherduck_token is not recognized');
      assert.equal(target.includes(TOKEN), true);
      return fakeInstance();
    };
    const conn = await openBackfillDatabase(
      {
        backend: 'motherduck',
        database: 'market-movers-db',
        target: 'md:market-movers-db',
        token: TOKEN,
      },
      createInstance
    );
    connections.push(conn);
    assert.deepEqual(targets, [
      'md:market-movers-db',
      'md:market-movers-db?motherduck_token=' + encodeURIComponent(TOKEN),
    ]);
  });

  it('does not retry an unrelated connect error and refuses a bad database name', async () => {
    let calls = 0;
    const createInstance: CreateInstance = async () => {
      calls += 1;
      throw new Error('dns failed');
    };
    await assert.rejects(
      () =>
        openBackfillDatabase(
          {
            backend: 'motherduck',
            database: 'market-movers-db',
            target: 'md:market-movers-db',
            token: TOKEN,
          },
          createInstance
        ),
      /dns failed/
    );
    assert.equal(calls, 1);
    await assert.rejects(
      () =>
        openBackfillDatabase({
          backend: 'motherduck',
          database: 'market-movers-db',
          target: 'md:market-movers-db',
          token: TOKEN,
          configError: 'MOTHERDUCK_DB must be a plain database name',
        }),
      /plain database name/
    );
  });
});

describe('fetchClosedDailyBtcCandles', () => {
  it('keeps the first close when a bucket is repeated', async () => {
    const fetched = await fetchClosedDailyBtcCandles(
      async () => {
        return Response.json([candle(day(0), 10), candle(day(0), 99), candle(day(1), 20)]);
      },
      day(2) + 1000
    );
    assert.deepEqual(fetched.bars, [
      { tsMs: day(0), close: 10 },
      { tsMs: day(1), close: 20 },
    ]);
  });
});

describe('backfill:bars process', () => {
  function runProcess(
    args: string[],
    env: NodeJS.ProcessEnv
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', ...env };
    return new Promise((resolve, reject) => {
      const child = spawn(
        path.join(repoRoot, 'node_modules/.bin/tsx'),
        ['scripts/backfill-bars.ts', ...args],
        {
          cwd: repoRoot,
          env: childEnv,
        }
      );
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('CLI timed out\n' + stdout + '\n' + stderr));
      }, 20_000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, stdout, stderr });
      });
    });
  }

  it('exits 1 before connecting when production is not opted in', async () => {
    const result = await runProcess([], {
      MOTHERDUCK_TOKEN: TOKEN,
      DUCKDB_PATH: '',
      MOTHERDUCK_DB: '',
      K_SERVICE: '',
      MMT_ALLOW_PROD: '',
    });
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Refusing to connect to MotherDuck outside production/);
    assert.equal((result.stdout + result.stderr).includes(TOKEN), false);
  });

  it('exits 0 for --help', async () => {
    const result = await runProcess(['--help'], { MOTHERDUCK_TOKEN: '', DUCKDB_PATH: '' });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /backfill:bars/);
  });
});
