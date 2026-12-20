import assert from 'node:assert/strict';
import http from 'node:http';
import { after, describe, it } from 'node:test';
import { DuckDbStore, type DuckDbStoreConfig } from '../server/duckdb-store.js';
import { createAskHttpServer, parseMoversLimit, v2ImportAuthorization } from '../server/index.js';

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};
const TOKEN = 'v2-admin-test-token';

const servers: http.Server[] = [];
const stores: DuckDbStore[] = [];

function track(store: DuckDbStore): DuckDbStore {
  stores.push(store);
  return store;
}

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

async function memoryStore(): Promise<DuckDbStore> {
  const store = track(new DuckDbStore(memoryConfig, { warn: () => undefined }));
  assert.equal(await store.ready(), true);
  return store;
}

const moverCsv = [
  'id,start_at,short_text,long_text,type,perceived_impact_pathway,potential_impact',
  'm-new,2026-12-05T15:00:00Z,Newer headline,Public note,announcement,liquidity channel,high',
  'm-old,2026-12-01T15:00:00Z,Older headline,Public note,announcement,,low',
].join('\n');

const priceCsv = [
  'id,ticker,start_at,price_delta,price_delta_pct,bounce_back',
  'pm1,BTC-USD,2026-12-05T15:00:00Z,-10,-2.5,yes',
].join('\n');

after(async () => {
  delete process.env.V2_IMPORT_ADMIN_TOKEN;
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(stores.map((store) => store.close()));
});

describe('movers limit and import authorization helpers', () => {
  it('clamps limit to 1..500 and rejects non-integers', () => {
    assert.deepEqual(parseMoversLimit(null), { ok: true, limit: 100 });
    assert.deepEqual(parseMoversLimit('  '), { ok: true, limit: 100 });
    assert.deepEqual(parseMoversLimit('50'), { ok: true, limit: 50 });
    assert.deepEqual(parseMoversLimit('0'), { ok: true, limit: 1 });
    assert.deepEqual(parseMoversLimit('-4'), { ok: true, limit: 1 });
    assert.deepEqual(parseMoversLimit('500'), { ok: true, limit: 500 });
    assert.deepEqual(parseMoversLimit('501'), { ok: true, limit: 500 });
    assert.equal(parseMoversLimit('10.5').ok, false);
    assert.equal(parseMoversLimit('abc').ok, false);
    assert.equal(parseMoversLimit('1e2').ok, false);
  });

  it('fails closed when the admin token is unset and compares bearer tokens in constant time', () => {
    const req = (authorization?: string) =>
      ({ headers: authorization ? { authorization } : {} }) as http.IncomingMessage;
    delete process.env.V2_IMPORT_ADMIN_TOKEN;
    assert.deepEqual(v2ImportAuthorization(req('Bearer ' + TOKEN), {}), {
      ok: false,
      status: 503,
      error: 'Import endpoint is disabled (admin token not configured)',
    });
    const env = { V2_IMPORT_ADMIN_TOKEN: '  ' + TOKEN + '  ' };
    for (const header of [undefined, 'Bearer', 'Bearer short', 'Bearer ' + TOKEN.slice(0, -1) + 'x'] as const) {
      const decision = v2ImportAuthorization(req(header), env);
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.equal(decision.status, 401);
    }
    assert.deepEqual(v2ImportAuthorization(req('bearer ' + TOKEN), env), { ok: true });
  });
});

describe('GET /api/health v2Counts and /api/v2 routes', () => {
  it('omits v2Counts when the count query fails or the store cannot count', async () => {
    const throwing = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: true, database: ':memory:', barCount: 4 };
        },
        async getV2TableCounts() {
          throw new Error('v2 counts unavailable');
        },
      },
    });
    const throwingBody = (await (await fetch((await listen(throwing)) + '/api/health')).json()) as {
      ok: boolean;
      db: { connected: boolean; barCount?: number; v2Counts?: unknown; error?: string };
    };
    assert.equal(throwingBody.ok, true);
    assert.equal(throwingBody.db.connected, true);
    assert.equal(throwingBody.db.barCount, 4);
    assert.equal(throwingBody.db.v2Counts, undefined);

    const plain = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: true, database: ':memory:', barCount: 0 };
        },
      },
    });
    const plainBody = (await (await fetch((await listen(plain)) + '/api/health')).json()) as {
      db: { v2Counts?: unknown };
    };
    assert.equal(plainBody.db.v2Counts, undefined);

    let countsCalled = 0;
    const down = createAskHttpServer({
      dbStore: {
        async getHealth() {
          return { backend: 'duckdb-memory', connected: false, database: ':memory:', error: 'down' };
        },
        async getV2TableCounts() {
          countsCalled += 1;
          throw new Error('should not run');
        },
      },
    });
    const downBody = (await (await fetch((await listen(down)) + '/api/health')).json()) as {
      db: { connected: boolean };
    };
    assert.equal(downBody.db.connected, false);
    assert.equal(countsCalled, 0);
  });

  it('rejects every import when the admin token is not configured', async () => {
    delete process.env.V2_IMPORT_ADMIN_TOKEN;
    const store = await memoryStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));
    const res = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ tabs: { movers: moverCsv } }),
    });
    const body = (await res.json()) as { ok: boolean; error: string };
    assert.equal(res.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.error, 'Import endpoint is disabled (admin token not configured)');
    assert.equal(body.error.includes(TOKEN), false);
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('returns 401 for a missing or wrong bearer token and does not echo the token', async () => {
    process.env.V2_IMPORT_ADMIN_TOKEN = TOKEN;
    const store = await memoryStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));
    const missing = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true, tabs: { movers: moverCsv } }),
    });
    assert.equal(missing.status, 401);
    const wrong = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { authorization: 'Bearer short', 'content-type': 'application/json' },
      body: '{}',
    });
    const wrongBody = await wrong.text();
    assert.equal(wrong.status, 401);
    assert.equal(wrongBody.includes(TOKEN), false);
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('returns 503 when the store is unavailable after a valid token', async () => {
    process.env.V2_IMPORT_ADMIN_TOKEN = TOKEN;
    const failing = track(new DuckDbStore(
      { backend: 'motherduck', database: 'market-movers-db', target: 'md:market-movers-db', token: 'not-used' },
      { createInstance: async () => { throw new Error('offline'); }, warn: () => undefined }
    ));
    assert.equal(await failing.ready(), false);
    const base = await listen(createAskHttpServer({ dbStore: failing }));
    const res = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true, tabs: { movers: moverCsv } }),
    });
    const body = (await res.json()) as { error: string };
    assert.equal(res.status, 503);
    assert.equal(body.error, 'DuckDB store unavailable');
    const movers = await fetch(base + '/api/v2/movers');
    assert.equal(movers.status, 503);
  });

  it('validates the import body, privacy, dry-run, and public mover reads', async () => {
    process.env.V2_IMPORT_ADMIN_TOKEN = TOKEN;
    const store = await memoryStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));
    const auth = { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' };

    const badJson = await fetch(base + '/api/v2/import', { method: 'POST', headers: auth, body: '{' });
    assert.equal(badJson.status, 400);

    const empty = await fetch(base + '/api/v2/import', { method: 'POST', headers: auth, body: '{}' });
    const emptyBody = (await empty.json()) as { error: string };
    assert.equal(empty.status, 400);
    assert.match(emptyBody.error, /sheetId or tabs/);

    const badFlag = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dryRun: 'yes', tabs: { movers: moverCsv } }),
    });
    assert.equal(badFlag.status, 400);

    const badSheet = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ sheetId: 12, tabs: { movers: moverCsv } }),
    });
    assert.equal(badSheet.status, 400);

    const unknownTab = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tabs: { secrets: 'a,b' } }),
    });
    assert.equal(unknownTab.status, 400);

    const tabsArray = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tabs: ['movers'] }),
    });
    assert.equal(tabsArray.status, 400);

    const tabsNull = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tabs: null }),
    });
    assert.equal(tabsNull.status, 400);

    const badCell = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tabs: { movers: { id: 'm1' } } }),
    });
    assert.equal(badCell.status, 400);

    const badId = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ sheetId: 'not a sheet' }),
    });
    const badIdBody = (await badId.json()) as { error: string };
    assert.equal(badId.status, 400);
    assert.match(badIdBody.error, /Invalid sheet id/);

    const privacy = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tabs: {
          movers: [
            'id,start_at,short_text,long_text,type',
            'm1,2026-12-01T10:00:00Z,Headline,Token unlocks for Alex\'s coins,announcement',
          ].join('\n'),
        },
      }),
    });
    assert.equal(privacy.status, 422);
    assert.equal(await store.getTableCount('movers'), 0);

    const dry = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dryRun: true, tabs: { movers: moverCsv, price_move: priceCsv } }),
    });
    const dryBody = (await dry.json()) as { ok: boolean; dryRun: boolean; counts: { movers: number; price_move: number } };
    assert.equal(dry.status, 200);
    assert.equal(dryBody.ok, true);
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.counts.movers, 2);
    assert.equal(dryBody.counts.price_move, 1);
    assert.equal(await store.getTableCount('movers'), 0);

    const imported = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tabs: { movers: moverCsv, price_move: priceCsv } }),
    });
    assert.equal(imported.status, 200);
    const importedBody = await imported.text();
    assert.equal(importedBody.includes(TOKEN), false);

    const badLimit = await fetch(base + '/api/v2/movers?limit=abc');
    assert.equal(badLimit.status, 400);

    const one = await fetch(base + '/api/v2/movers?limit=1');
    const oneBody = (await one.json()) as {
      ok: boolean;
      count: number;
      movers: Array<Record<string, unknown>>;
    };
    assert.equal(one.status, 200);
    assert.equal(oneBody.ok, true);
    assert.equal(oneBody.count, 1);
    assert.equal(oneBody.movers[0]!.id, 'm-new');
    assert.equal(oneBody.movers[0]!.perceived_impact_pathway, 'liquidity channel');
    assert.equal(oneBody.movers[0]!.start_at, '2026-12-05T15:00:00.000Z');
    assert.deepEqual(Object.keys(oneBody.movers[0]!).sort(), [
      'content_hash',
      'created_at',
      'end_at',
      'end_variance',
      'id',
      'is_commentary',
      'long_text',
      'num_views',
      'perceived_impact_pathway',
      'potential_impact',
      'short_text',
      'start_at',
      'start_variance',
      'type',
      'updated_at',
      'who_benefits',
    ]);

    const clamped = await fetch(base + '/api/v2/movers?limit=9999');
    const clampedBody = (await clamped.json()) as { count: number };
    assert.equal(clamped.status, 200);
    assert.equal(clampedBody.count, 2);

    const zero = await fetch(base + '/api/v2/movers?limit=0');
    const zeroBody = (await zero.json()) as { count: number; movers: Array<{ id: string }> };
    assert.equal(zeroBody.count, 1);
    assert.equal(zeroBody.movers[0]!.id, 'm-new');

    const health = (await (await fetch(base + '/api/health')).json()) as {
      db: { connected: boolean; v2Counts: { movers: number; price_move: number } };
    };
    assert.equal(health.db.connected, true);
    assert.equal(health.db.v2Counts.movers, 2);
    assert.equal(health.db.v2Counts.price_move, 1);
  });

  it('returns 500 when a connected store fails while reading or writing', async () => {
    process.env.V2_IMPORT_ADMIN_TOKEN = TOKEN;
    class BoomStore extends DuckDbStore {
      override async getMovers(): Promise<never> {
        throw new Error('read failed');
      }
      override async upsertMovers(): Promise<number> {
        throw new Error('write failed');
      }
    }
    const store = track(new BoomStore(memoryConfig, { warn: () => undefined }));
    assert.equal(await store.ready(), true);
    const base = await listen(createAskHttpServer({ dbStore: store }));
    const read = await fetch(base + '/api/v2/movers');
    assert.equal(read.status, 500);
    const dry = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true, tabs: { movers: moverCsv } }),
    });
    assert.equal(dry.status, 200);
    const write = await fetch(base + '/api/v2/import', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ tabs: { movers: moverCsv } }),
    });
    const writeBody = (await write.json()) as { error: string };
    assert.equal(write.status, 500);
    assert.equal(writeBody.error, 'Import failed');
    assert.equal(writeBody.error.includes('write failed'), false);
  });
});
