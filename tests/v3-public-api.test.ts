/**
 * T4: public read-only /api/v3 routes return live rows, UTC ISO times and
 * display names. submitter_email, staging_note, Clerk ids and emails stay off
 * every response. Fixture CSVs load through the #96 loader into in-memory
 * DuckDB with db/schema-v3.sql.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import { DuckDbStore, type DuckDbStoreConfig, type InstanceLike } from '../server/duckdb-store.js';
import { loadV3Sheet } from '../server/v3-sheet-loader.js';
import { containsPublicEmail, EMAIL_REDACTION } from '../src/lib/public-email.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-api-'));
process.env.NODE_ENV = 'test';
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer } = await import('../server/index.js');

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), 'db', 'schema-v3.sql'), 'utf8');
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const stores: DuckDbStore[] = [];
const instances: DuckDBInstance[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const instance of instances.splice(0)) {
    try {
      instance.closeSync();
    } catch {
      /* store.close() may already have closed the shared instance */
    }
  }
});

const FIXTURE_TABS = {
  actors: [
    'id,name,entity_type,tags,clerk_user_id,created_by,updated_by,verified_by,staging,staging_note,ticker',
    'act-karin,Karin,person,,,Market Hound,,,,,',
    'act-user,Signed in,person,registered_user,user_should_hide,Karin,,,,,',
    'act-review,Review desk,organisation,,,Karin,,,review,hold actor,',
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,created_by,updated_by,verified_by,staging,staging_note',
    'm-bot,2026-12-02T10:00:00Z,Bot headline,Bot body,announcement,Market Hound,Shiny Coin,Market Hound,,bot note',
    'm-human,2026-12-01T10:00:00Z,Human headline,Human body,announcement,Karin,Karin,Karin,,',
    'm-review,2026-12-03T10:00:00Z,Review headline,Review body,announcement,Karin,,,review,hold mover',
  ].join('\n'),
  event_groups: [
    'id,short_text,long_text,group_type,start_at,end_at,created_by,updated_by,verified_by,staging,staging_note',
    'g-live,Live group,Group body,theme,2026-12-01T00:00:00Z,2026-12-02T00:00:00Z,Market Hound,Karin,Shiny Coin,,group note',
    'g-review,Hidden group,Hidden body,theme,2026-12-03T00:00:00Z,2026-12-04T00:00:00Z,Karin,,,review,hold group',
  ].join('\n'),
  price_move: [
    'id,ticker,start_at,end_at,created_by,updated_by,verified_by,staging,staging_note',
    'pm-live,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,Shiny Coin,Market Hound,Karin,,move note',
    'pm-review,BTC-USD,2026-12-03T10:00:00Z,2026-12-03T11:00:00Z,Karin,,,review,hold move',
  ].join('\n'),
  verified: [
    'id,id_mover,confidence,conclusion,short_text,long_text,created_by,updated_by,verified_by,verified_at,staging,staging_note',
    'ver-old,m-bot,40,pending,Older check,Older details,Market Hound,,Market Hound,2026-12-02T12:00:00Z,,old note',
    'ver-new,m-bot,90,confirmed,Latest check,Latest details,Karin,Karin,Karin,2026-12-03T12:00:00Z,,new note',
    'ver-human,m-human,80,confirmed,Human check,Human details,Karin,,Karin,2026-12-01T15:00:00Z,,',
    'ver-review,m-review,10,pending,Hidden check,Hidden details,Karin,,Karin,2026-12-03T16:00:00Z,review,hold check',
    'ver-staged,m-bot,20,pending,Staged check,Staged details,Karin,,Karin,2026-12-04T12:00:00Z,review,hold staged check',
  ].join('\n'),
  links: [
    'id,from_id,from_type,to_id,to_type,type,created_by,updated_by,verified_by,staging,staging_note',
    'e-live,m-bot,mover,act-karin,actor,involves,Market Hound,Karin,Shiny Coin,,edge note',
    'e-staged-end,m-bot,mover,act-review,actor,involves,Karin,,,,dangling note',
    'e-review,m-human,mover,act-karin,actor,involves,Karin,,,review,hold edge',
  ].join('\n'),
  sources: [
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,updated_by,verified_by,staging,staging_note',
    'src-live,m-bot,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,Karin,Karin,,source note',
    'src-review,m-bot,mover,https://example.com/review,example.com,article,Hidden source,2026-12-03T10:00:00Z,Karin,,,review,hold source',
  ].join('\n'),
};

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

async function openLoadedStore(): Promise<{ store: DuckDbStore; instance: DuckDBInstance }> {
  const instance = await DuckDBInstance.create(':memory:');
  instances.push(instance);
  const setup = await instance.connect();
  await setup.run(SCHEMA_SQL);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  setup.closeSync();
  assert.equal(loaded.success, true, loaded.errors.map((error) => error.message).join(' | '));

  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  stores.push(store);
  assert.equal(await store.ready(), true);

  const extra = await instance.connect();
  await extra.run(`
    INSERT INTO pending_submissions (
      id, submitter_id, status, short_text, long_text, type, start_at, submitter_email, created_by
    ) VALUES (
      'sub-secret', 'user_123', 'pending', 'Queued', 'Queued body', 'event',
      '2026-12-10T09:30:00Z', 'visitor@example.com', 'act-system-import'
    )
  `);
  extra.closeSync();
  return { store, instance };
}

function assertPublicPayload(raw: string, label: string): void {
  assert.equal(raw.includes('staging_note'), false, label);
  assert.equal(raw.includes('submitter_email'), false, label);
  assert.equal(raw.includes('visitor@example.com'), false, label);
  assert.equal(raw.includes('user_should_hide'), false, label);
  assert.equal(raw.includes('clerk_user_id'), false, label);
  assert.equal(raw.includes('"created_by"'), false, label);
  assert.equal(raw.includes('"updated_by"'), false, label);
  assert.equal(raw.includes('"verified_by"'), false, label);
  assert.equal(raw.includes('bot note'), false, label);
  assert.equal(raw.includes('hold mover'), false, label);
  assert.equal(raw.includes('user@localhost'), false, label);
  assert.equal(raw.includes('x＠y.com'), false, label);
}

function assertUtc(value: unknown, label: string): void {
  assert.equal(typeof value, 'string', label);
  assert.match(String(value), UTC_ISO, label);
}

const V3_PATHS = [
  '/api/v3/movers',
  '/api/v3/event-groups',
  '/api/v3/edges',
  '/api/v3/sources',
  '/api/v3/price-moves',
  '/api/v3/price_move',
  '/api/v3/verified',
  '/api/v3/movers/m-bot/verification',
] as const;

describe('public /api/v3 routes', () => {
  it('returns live rows, UTC ISO times and display names', async () => {
    const { store } = await openLoadedStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));

    const moversRes = await fetch(`${base}/api/v3/movers`);
    const moversBody = await moversRes.text();
    const moversJson = JSON.parse(moversBody) as {
      ok: boolean;
      count: number;
      movers: Array<Record<string, unknown>>;
    };
    assert.equal(moversRes.status, 200);
    assert.equal(moversJson.ok, true);
    assert.deepEqual(
      moversJson.movers.map((row) => row.id),
      ['m-bot', 'm-human']
    );
    assert.equal(moversJson.count, 2);
    const bot = moversJson.movers[0];
    assert.equal(bot?.created_by_name, 'Market Hound');
    assert.equal(bot?.updated_by_name, 'Shiny Coin');
    assert.equal(bot?.verified_by_name, 'Market Hound');
    assert.equal(bot?.who_benefits ?? null, null);
    assert.equal(bot?.is_commentary, false);
    assert.equal(bot?.is_forecast, false);
    assertUtc(bot?.start_at, 'mover start_at');
    assert.equal(bot?.start_at, '2026-12-02T10:00:00.000Z');
    assertPublicPayload(moversBody, '/api/v3/movers');

    const groupsRes = await fetch(`${base}/api/v3/event-groups`);
    const groupsBody = await groupsRes.text();
    const groupsJson = JSON.parse(groupsBody) as {
      eventGroups: Array<Record<string, unknown>>;
      count: number;
    };
    assert.equal(groupsRes.status, 200);
    assert.deepEqual(
      groupsJson.eventGroups.map((row) => row.id),
      ['g-live']
    );
    assert.equal(groupsJson.eventGroups[0]?.created_by_name, 'Market Hound');
    assertUtc(groupsJson.eventGroups[0]?.start_at, 'group start_at');
    assertUtc(groupsJson.eventGroups[0]?.end_at, 'group end_at');
    assertPublicPayload(groupsBody, '/api/v3/event-groups');

    const edgesRes = await fetch(`${base}/api/v3/edges`);
    const edgesBody = await edgesRes.text();
    const edgesJson = JSON.parse(edgesBody) as { edges: Array<Record<string, unknown>> };
    assert.equal(edgesRes.status, 200);
    const edgeIds = edgesJson.edges.map((row) => row.id);
    assert.equal(edgeIds.includes('e-live'), true);
    assert.equal(edgeIds.includes('e-staged-end'), false);
    assert.equal(edgeIds.includes('e-review'), false);
    assert.equal(edgesJson.edges.find((row) => row.id === 'e-live')?.created_by_name, 'Market Hound');
    assertPublicPayload(edgesBody, '/api/v3/edges');

    const sourcesRes = await fetch(`${base}/api/v3/sources`);
    const sourcesBody = await sourcesRes.text();
    const sourcesJson = JSON.parse(sourcesBody) as { sources: Array<Record<string, unknown>> };
    assert.equal(sourcesRes.status, 200);
    assert.deepEqual(
      sourcesJson.sources.map((row) => row.id),
      ['src-live']
    );
    assert.equal(sourcesJson.sources[0]?.verified_by_name, 'Karin');
    assertUtc(sourcesJson.sources[0]?.published_at, 'source published_at');
    assertPublicPayload(sourcesBody, '/api/v3/sources');

    const movesRes = await fetch(`${base}/api/v3/price-moves`);
    const movesBody = await movesRes.text();
    const movesJson = JSON.parse(movesBody) as { priceMoves: Array<Record<string, unknown>> };
    assert.equal(movesRes.status, 200);
    assert.deepEqual(
      movesJson.priceMoves.map((row) => row.id),
      ['pm-live']
    );
    assert.equal(movesJson.priceMoves[0]?.created_by_name, 'Shiny Coin');
    assertUtc(movesJson.priceMoves[0]?.start_at, 'price move start_at');
    assertPublicPayload(movesBody, '/api/v3/price-moves');

    const aliasRes = await fetch(`${base}/api/v3/price_move`);
    const aliasJson = (await aliasRes.json()) as { priceMoves: Array<{ id: string }> };
    assert.equal(aliasRes.status, 200);
    assert.deepEqual(
      aliasJson.priceMoves.map((row) => row.id),
      ['pm-live']
    );

    const verifiedRes = await fetch(`${base}/api/v3/verified`);
    const verifiedBody = await verifiedRes.text();
    const verifiedJson = JSON.parse(verifiedBody) as { verified: Array<Record<string, unknown>> };
    assert.equal(verifiedRes.status, 200);
    assert.deepEqual(
      verifiedJson.verified.map((row) => row.id),
      ['ver-new', 'ver-old', 'ver-human']
    );
    assert.equal(verifiedJson.verified[0]?.conclusion, 'confirmed');
    assert.equal(verifiedJson.verified[0]?.confidence, 90);
    assert.equal(verifiedJson.verified[0]?.verified_by_name, 'Karin');
    assertUtc(verifiedJson.verified[0]?.verified_at, 'verified_at');
    assertPublicPayload(verifiedBody, '/api/v3/verified');

    const lookupRes = await fetch(`${base}/api/v3/movers/m-bot/verification`);
    const lookupBody = await lookupRes.text();
    const lookupJson = JSON.parse(lookupBody) as {
      id_mover: string;
      latest: Record<string, unknown> | null;
      history: Array<Record<string, unknown>>;
    };
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupJson.id_mover, 'm-bot');
    assert.equal(lookupJson.latest?.id, 'ver-new');
    assert.equal(lookupJson.latest?.conclusion, 'confirmed');
    assert.equal(lookupJson.latest?.confidence, 90);
    assert.deepEqual(
      lookupJson.history.map((row) => row.id),
      ['ver-new', 'ver-old']
    );
    assertUtc(lookupJson.latest?.verified_at, 'lookup verified_at');
    assertPublicPayload(lookupBody, '/api/v3/movers/m-bot/verification');

    const hidden = (await (await fetch(`${base}/api/v3/movers/m-review/verification`)).json()) as {
      latest: unknown;
      history: unknown[];
    };
    assert.equal(hidden.latest, null);
    assert.deepEqual(hidden.history, []);

    const v2 = await fetch(`${base}/api/v2/movers`);
    assert.equal(v2.status, 404);
    const v2Body = await v2.text();
    assert.equal(v2Body.includes('created_by_name'), false);
    assertPublicPayload(v2Body, '/api/v2/movers');
  });

  it('hides actor names that contain @ or ＠', async () => {
    const { store, instance } = await openLoadedStore();
    const extra = await instance.connect();
    await extra.run(`
      INSERT INTO actors (id, name, entity_type, tags, created_by, staging)
      VALUES
        ('act-localhost', 'user@localhost', 'person', ['registered_user'], 'act-system-import', NULL),
        ('act-fullwidth', 'x＠y.com', 'person', ['registered_user'], 'act-system-import', NULL)
    `);
    await extra.run(`
      INSERT INTO movers (id, start_at, short_text, long_text, type, created_by, staging)
      VALUES
        ('m-localhost-name', '2026-12-07T10:00:00Z', 'Localhost name', 'Body', 'announcement', 'act-localhost', NULL),
        ('m-fullwidth-name', '2026-12-08T10:00:00Z', 'Fullwidth name', 'Body', 'announcement', 'act-fullwidth', NULL)
    `);
    extra.closeSync();

    const base = await listen(createAskHttpServer({ dbStore: store }));
    const body = await (await fetch(`${base}/api/v3/movers`)).text();
    const json = JSON.parse(body) as { movers: Array<{ id: string; created_by_name: string | null }> };
    assert.equal(json.movers.find((row) => row.id === 'm-localhost-name')?.created_by_name, null);
    assert.equal(json.movers.find((row) => row.id === 'm-fullwidth-name')?.created_by_name, null);
    assertPublicPayload(body, 'email-like names');
  });

  it('rejects writes, bad limits, unknown paths, and a v2 database', async () => {
    const { store } = await openLoadedStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));

    const posted = await fetch(`${base}/api/v3/movers`, { method: 'POST' });
    assert.equal(posted.status, 405);
    assert.equal(posted.headers.get('allow'), 'GET, HEAD');

    const headed = await fetch(`${base}/api/v3/movers`, { method: 'HEAD' });
    assert.equal(headed.status, 200);
    assert.equal(await headed.text(), '');
    const headedLookup = await fetch(`${base}/api/v3/movers/m-bot/verification`, { method: 'HEAD' });
    assert.equal(headedLookup.status, 200);
    assert.equal(await headedLookup.text(), '');

    const badLimit = await fetch(`${base}/api/v3/movers?limit=abc`);
    assert.equal(badLimit.status, 400);

    const limited = (await (await fetch(`${base}/api/v3/movers?limit=1`)).json()) as {
      movers: Array<{ id: string }>;
      count: number;
    };
    assert.equal(limited.count, 1);
    assert.equal(limited.movers[0]?.id, 'm-bot');

    const unknown = await fetch(`${base}/api/v3/actors`);
    assert.equal(unknown.status, 404);

    const blank = await fetch(`${base}/api/v3/movers/%20/verification`);
    assert.equal(blank.status, 400);

    const malformed = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.get(`${base}/api/v3/movers/%E0%A4%A/verification`, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk as Buffer));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        );
      });
      req.on('error', reject);
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.body, /malformed/);

    const v2Store = new DuckDbStore(memoryConfig, { warn: () => undefined });
    stores.push(v2Store);
    assert.equal(await v2Store.ready(), true);
    const v2Base = await listen(createAskHttpServer({ dbStore: v2Store }));
    const v2Read = await fetch(`${v2Base}/api/v3/movers`);
    const v2Json = (await v2Read.json()) as { error: string };
    assert.equal(v2Read.status, 503);
    assert.equal(v2Json.error, 'v3 database required');

    const unavailable = await listen(
      createAskHttpServer({
        dbStore: {
          getHealth: async () => ({
            backend: 'duckdb-memory',
            connected: false,
            database: ':memory:',
            barCount: 0,
          }),
        },
      })
    );
    const down = await fetch(`${unavailable}/api/v3/edges`);
    assert.equal(down.status, 503);

    store.getPublicEdges = async () => {
      throw new Error('read failed');
    };
    const failed = await fetch(`${base}/api/v3/edges`);
    const failedJson = (await failed.json()) as { error: string };
    assert.equal(failed.status, 500);
    assert.equal(failedJson.error, 'Failed to read v3 data');
  });

  it('keeps existing public routes free of private v3 fields', async () => {
    const { store } = await openLoadedStore();
    const base = await listen(createAskHttpServer({ dbStore: store }));
    for (const pathName of [...V3_PATHS, '/api/health', '/api/health?deep=1', '/api/v2/movers', '/api/market/graph']) {
      const body = await (await fetch(`${base}${pathName}`)).text();
      assertPublicPayload(body, pathName);
    }
  });

  it('strips emails from verified text, sources, and other public payloads', async () => {
    const { store, instance } = await openLoadedStore();
    const extra = await instance.connect();
    await extra.run(`
      INSERT INTO actors (id, name, entity_type, tags, created_by, staging)
      VALUES ('act-mail', 'desk@example.com', 'person', ['registered_user'], 'act-system-import', NULL)
    `);
    await extra.run(`
      UPDATE movers
      SET long_text = 'Contact desk@example.com for the note',
          who_benefits = 'Reach jane [at] example.com',
          created_by = 'act-karin'
      WHERE id = 'm-human'
    `);
    await extra.run(`
      UPDATE verified
      SET short_text = 'Byline desk＠theblock.co',
          long_text = 'Reporter wrote from newsroom@theblock.co and desk [at] example.com',
          other_motive = 'tip: editor@example.com',
          verified_by = 'act-karin',
          created_by = 'act-karin'
      WHERE id = 'ver-human'
    `);
    await extra.run(`
      UPDATE sources
      SET title = 'Story by desk@example.com',
          publisher = 'news [at] example.com',
          url = 'https://example.com/story?author=desk@example.com'
      WHERE id = 'src-live'
    `);
    extra.closeSync();

    const base = await listen(createAskHttpServer({ dbStore: store }));
    const paths = [...V3_PATHS, '/api/market/graph', '/api/health', '/api/health?deep=1'];
    for (const pathName of paths) {
      const body = await (await fetch(`${base}${pathName}`)).text();
      assert.equal(containsPublicEmail(body), false, pathName);
      assert.equal(body.includes('desk@example.com'), false, pathName);
      assert.equal(body.includes('theblock.co'), false, pathName);
      assert.equal(body.includes('newsroom@'), false, pathName);
      assertPublicPayload(body, pathName);
    }

    const verified = (await (await fetch(`${base}/api/v3/verified`)).json()) as {
      verified: Array<{
        id: string;
        short_text: string;
        long_text: string;
        other_motive: string | null;
        verified_by_name: string | null;
        created_by_name: string | null;
      }>;
    };
    const human = verified.verified.find((row) => row.id === 'ver-human');
    assert.equal(human?.verified_by_name, 'Karin');
    assert.equal(human?.created_by_name, 'Karin');
    assert.match(human?.short_text ?? '', new RegExp(EMAIL_REDACTION.replace(/[[\]]/g, '\\$&')));
    assert.match(human?.long_text ?? '', new RegExp(EMAIL_REDACTION.replace(/[[\]]/g, '\\$&')));

    const movers = (await (await fetch(`${base}/api/v3/movers`)).json()) as {
      movers: Array<{ id: string; created_by_name: string | null; long_text: string }>;
    };
    const mover = movers.movers.find((row) => row.id === 'm-human');
    assert.equal(mover?.created_by_name, 'Karin');
    assert.equal(mover?.long_text.includes('desk@example.com'), false);
    assert.match(mover?.long_text ?? '', /email redacted/);
  });
});
