/**
 * T3: public v3 rows resolve creator, updater and verifier ids to actors.name.
 * Display names only: no Clerk ids, emails, staging_note or submitter_email.
 * Verification lookup returns the latest check plus the full history, newest first.
 * Fixture CSVs load through the #96 loader into in-memory DuckDB with db/schema-v3.sql.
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
import { mapV3ToDataset } from '../src/lib/v3-dataset-map.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-names-'));
process.env.NODE_ENV = 'test';
delete process.env.MOTHERDUCK_TOKEN;
delete process.env.DUCKDB_PATH;
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer } = await import('../server/index.js');

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), 'db', 'schema-v3.sql'), 'utf8');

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
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,created_by,updated_by,verified_by,staging,staging_note',
    'm-bot,2026-12-02T10:00:00Z,Bot headline,Bot body,announcement,Market Hound,Shiny Coin,Market Hound,,bot note',
    'm-human,2026-12-01T10:00:00Z,Human headline,Human body,announcement,Karin,Karin,Karin,,',
    'm-review,2026-12-03T10:00:00Z,Review headline,Review body,announcement,Karin,,,review,hold',
  ].join('\n'),
  event_groups: [
    'id,short_text,long_text,group_type,start_at,end_at,created_by,updated_by,verified_by,staging,staging_note',
    'g-live,Live group,Group body,theme,2026-12-01T00:00:00Z,2026-12-02T00:00:00Z,Market Hound,Karin,Shiny Coin,,',
  ].join('\n'),
  price_move: [
    'id,ticker,start_at,end_at,created_by,updated_by,verified_by,staging,staging_note',
    'pm-live,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,Shiny Coin,Market Hound,Karin,,',
  ].join('\n'),
  verified: [
    'id,id_mover,confidence,conclusion,short_text,long_text,created_by,updated_by,verified_by,verified_at,staging,staging_note',
    'ver-old,m-bot,40,pending,Older check,Older details,Market Hound,,Market Hound,2026-12-02T12:00:00Z,,',
    'ver-new,m-bot,90,confirmed,Latest check,Latest details,Karin,Karin,Karin,2026-12-03T12:00:00Z,,',
    'ver-human,m-human,80,confirmed,Human check,Human details,Karin,,Karin,2026-12-01T15:00:00Z,,',
    'ver-review,m-review,10,pending,Hidden check,Hidden details,Karin,,Karin,2026-12-03T16:00:00Z,,',
  ].join('\n'),
  links: [
    'id,from_id,from_type,to_id,to_type,type,created_by,updated_by,verified_by,staging,staging_note',
    'e-live,m-bot,mover,act-karin,actor,involves,Market Hound,Karin,Shiny Coin,,',
  ].join('\n'),
  sources: [
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,updated_by,verified_by,staging,staging_note',
    'src-live,m-bot,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,Karin,Karin,,',
  ].join('\n'),
};

async function openLoadedStore(): Promise<DuckDbStore> {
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
  return store;
}

function assertPublicNamesOnly(value: unknown): void {
  const raw = JSON.stringify(value);
  assert.equal(raw.includes('staging_note'), false);
  assert.equal(raw.includes('submitter_email'), false);
  assert.equal(raw.includes('visitor@example.com'), false);
  assert.equal(raw.includes('user_should_hide'), false);
  assert.equal(raw.includes('clerk_user_id'), false);
  assert.equal(raw.includes('created_by"'), false);
  assert.equal(raw.includes('updated_by"'), false);
  assert.equal(raw.includes('"verified_by"'), false);
  assert.equal(raw.includes('bot note'), false);
}

describe('v3 public display names', () => {
  it('resolves bot and human creator, updater and verifier ids to display names', async () => {
    const store = await openLoadedStore();

    const movers = await store.getPublicMovers(50);
    assert.deepEqual(
      movers.map((row) => row.id),
      ['m-bot', 'm-human']
    );
    const bot = movers.find((row) => row.id === 'm-bot');
    const human = movers.find((row) => row.id === 'm-human');
    assert.equal(bot?.created_by_name, 'Market Hound');
    assert.equal(bot?.updated_by_name, 'Shiny Coin');
    assert.equal(bot?.verified_by_name, 'Market Hound');
    assert.equal(human?.created_by_name, 'Karin');
    assert.equal(human?.updated_by_name, 'Karin');
    assert.equal(human?.verified_by_name, 'Karin');

    const verified = await store.getPublicVerified();
    assert.equal(verified.find((row) => row.id === 'ver-new')?.verified_by_name, 'Karin');
    assert.equal(verified.find((row) => row.id === 'ver-old')?.verified_by_name, 'Market Hound');
    assert.equal(verified.find((row) => row.id === 'ver-human')?.created_by_name, 'Karin');

    const groups = await store.getPublicEventGroups();
    assert.equal(groups[0]?.created_by_name, 'Market Hound');
    assert.equal(groups[0]?.updated_by_name, 'Karin');
    assert.equal(groups[0]?.verified_by_name, 'Shiny Coin');

    const moves = await store.getPublicPriceMoves();
    assert.equal(moves[0]?.created_by_name, 'Shiny Coin');
    assert.equal(moves[0]?.updated_by_name, 'Market Hound');
    assert.equal(moves[0]?.verified_by_name, 'Karin');

    const actors = await store.getPublicActors();
    const karin = actors.find((row) => row.id === 'act-karin');
    const user = actors.find((row) => row.id === 'act-user');
    assert.equal(karin?.name, 'Karin');
    assert.equal(karin?.created_by_name, 'Market Hound');
    assert.equal(user?.name, 'Signed in');
    assert.equal(user?.created_by_name, 'Karin');

    const edges = await store.getPublicEdges();
    const involves = edges.find((row) => row.id === 'e-live');
    assert.equal(involves?.created_by_name, 'Market Hound');
    assert.equal(involves?.updated_by_name, 'Karin');
    assert.equal(involves?.verified_by_name, 'Shiny Coin');

    const sources = await store.getPublicSources();
    const source = sources.find((row) => row.id === 'src-live');
    assert.equal(source?.created_by_name, 'Market Hound');
    assert.equal(source?.updated_by_name, 'Karin');
    assert.equal(source?.verified_by_name, 'Karin');

    for (const payload of [movers, verified, groups, moves, actors, edges, sources]) {
      assertPublicNamesOnly(payload);
    }
  });

  it('returns the latest verification plus the full history, newest first', async () => {
    const store = await openLoadedStore();
    const lookup = await store.getPublicVerificationLookup('m-bot');
    assert.equal(lookup.latest?.id, 'ver-new');
    assert.equal(lookup.latest?.conclusion, 'confirmed');
    assert.equal(lookup.latest?.confidence, 90);
    assert.equal(lookup.latest?.verified_by_name, 'Karin');
    assert.deepEqual(
      lookup.history.map((row) => row.id),
      ['ver-new', 'ver-old']
    );
    assert.equal(lookup.history[1]?.conclusion, 'pending');
    assert.equal(lookup.history[1]?.confidence, 40);
    assert.equal(lookup.history[1]?.verified_by_name, 'Market Hound');
    assertPublicNamesOnly(lookup);

    const hidden = await store.getPublicVerificationLookup('m-review');
    assert.equal(hidden.latest, null);
    assert.deepEqual(hidden.history, []);

    const missing = await store.getPublicVerificationLookup('m-missing');
    assert.equal(missing.latest, null);
    assert.deepEqual(missing.history, []);
  });

  it('uses the same verified_at tie-break as the timeline mapper', async () => {
    const store = await openLoadedStore();
    const instance = instances[instances.length - 1]!;
    const extra = await instance.connect();
    await extra.run(`
      INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by, verified_at, staging)
      VALUES
        ('ver-tie-a', 'm-human', 40, 'pending', 'Tie low id', 'Details', 'act-karin', 'act-karin', '2026-12-04T12:00:00Z', NULL),
        ('ver-tie-b', 'm-human', 90, 'confirmed', 'Tie high id', 'Details', 'act-karin', 'act-user', '2026-12-04T12:00:00Z', NULL)
    `);
    extra.closeSync();

    const lookup = await store.getPublicVerificationLookup('m-human');
    assert.equal(lookup.latest?.id, 'ver-tie-b');
    assert.deepEqual(
      lookup.history.map((row) => row.id),
      ['ver-tie-b', 'ver-tie-a', 'ver-human']
    );

    const mapped = mapV3ToDataset({
      movers: await store.getAllPublicMovers(),
      priceMoves: await store.getPublicPriceMoves(),
      edges: await store.getPublicEdges(),
      actors: await store.getPublicActors(),
      sources: await store.getPublicSources(),
      verified: await store.getPublicVerified(),
      eventGroups: await store.getPublicEventGroups(),
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });
    const human = mapped.events.find((event) => event.id === 'm-human');
    assert.equal(human?.latestVerification?.id, lookup.latest?.id);
    assert.deepEqual(
      human?.verificationHistory?.map((check) => check.id),
      lookup.history.map((row) => row.id)
    );
  });

  it('keeps submitter_email and staging_note off public routes', async () => {
    const store = await openLoadedStore();
    const server = createAskHttpServer({ dbStore: store });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    for (const pathName of ['/api/health', '/api/health?deep=1', '/api/v2/movers', '/api/market/graph']) {
      const body = await (await fetch(`${base}${pathName}`)).text();
      assert.equal(body.includes('staging_note'), false, pathName);
      assert.equal(body.includes('submitter_email'), false, pathName);
      assert.equal(body.includes('visitor@example.com'), false, pathName);
      assert.equal(body.includes('user_should_hide'), false, pathName);
      assert.equal(body.includes('bot note'), false, pathName);
    }
  });

  it('hides names of staged, missing and email-like actors', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    instances.push(instance);
    const setup = await instance.connect();
    await setup.run(SCHEMA_SQL);
    const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
    setup.closeSync();
    assert.equal(loaded.success, true, loaded.errors.map((error) => error.message).join(' | '));

    const extra = await instance.connect();
    await extra.run(`
      INSERT INTO actors (id, name, entity_type, tags, created_by, staging, staging_note)
      VALUES
        ('act-deleted', 'Deleted Person', 'person', [], 'act-system-import', 'delete', 'gone'),
        ('act-review', 'Review Person', 'person', [], 'act-system-import', 'review', 'hold'),
        ('act-email', 'someone@example.com', 'person', ['registered_user'], 'act-system-import', NULL, NULL),
        ('act-localhost', 'user@localhost', 'person', ['registered_user'], 'act-system-import', NULL, NULL),
        ('act-fullwidth', 'x＠y.com', 'person', ['registered_user'], 'act-system-import', NULL, NULL)
    `);
    await extra.run(`
      INSERT INTO movers (id, start_at, short_text, long_text, type, created_by, updated_by, verified_by, staging)
      VALUES
        ('m-staged-names', '2026-12-04T10:00:00Z', 'Staged names', 'Body', 'announcement', 'act-karin', 'act-deleted', 'act-review', NULL),
        ('m-missing-name', '2026-12-05T10:00:00Z', 'Missing name', 'Body', 'announcement', 'act-ghost', NULL, NULL, NULL),
        ('m-email-name', '2026-12-06T10:00:00Z', 'Email name', 'Body', 'announcement', 'act-email', NULL, NULL, NULL),
        ('m-localhost-name', '2026-12-07T10:00:00Z', 'Localhost name', 'Body', 'announcement', 'act-localhost', NULL, NULL, NULL),
        ('m-fullwidth-name', '2026-12-08T10:00:00Z', 'Fullwidth name', 'Body', 'announcement', 'act-fullwidth', NULL, NULL, NULL)
    `);
    await extra.run(`
      INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, created_by, verified_by, verified_at, staging)
      VALUES
        ('ver-deleted', 'm-staged-names', 70, 'confirmed', 'Deleted verifier', 'Details', 'act-karin', 'act-deleted', '2026-12-04T12:00:00Z', NULL),
        ('ver-review-actor', 'm-staged-names', 60, 'pending', 'Review verifier', 'Details', 'act-karin', 'act-review', '2026-12-04T11:00:00Z', NULL)
    `);
    extra.closeSync();

    const store = new DuckDbStore(memoryConfig, {
      createInstance: async () => instance as unknown as InstanceLike,
      warn: () => undefined,
    });
    stores.push(store);
    assert.equal(await store.ready(), true);

    const movers = await store.getPublicMovers(50);
    const stagedNames = movers.find((row) => row.id === 'm-staged-names');
    assert.equal(stagedNames?.created_by_name, 'Karin');
    assert.equal(stagedNames?.updated_by_name, null);
    assert.equal(stagedNames?.verified_by_name, null);
    assert.equal(movers.find((row) => row.id === 'm-missing-name')?.created_by_name, null);
    assert.equal(movers.find((row) => row.id === 'm-email-name')?.created_by_name, null);
    assert.equal(movers.find((row) => row.id === 'm-localhost-name')?.created_by_name, null);
    assert.equal(movers.find((row) => row.id === 'm-fullwidth-name')?.created_by_name, null);

    const verified = await store.getPublicVerified();
    assert.equal(verified.find((row) => row.id === 'ver-deleted')?.verified_by_name, null);
    assert.equal(verified.find((row) => row.id === 'ver-review-actor')?.verified_by_name, null);

    const lookup = await store.getPublicVerificationLookup('m-staged-names');
    assert.equal(lookup.latest?.verified_by_name, null);
    assert.deepEqual(
      lookup.history.map((row) => row.verified_by_name),
      [null, null]
    );

    const actors = await store.getPublicActors();
    assert.equal(actors.some((row) => row.id === 'act-deleted'), false);
    assert.equal(actors.some((row) => row.id === 'act-review'), false);
    assert.equal(actors.find((row) => row.id === 'act-email')?.name, null);
    assert.equal(actors.find((row) => row.id === 'act-localhost')?.name, null);
    assert.equal(actors.find((row) => row.id === 'act-fullwidth')?.name, null);

    const raw = JSON.stringify({ movers, verified, lookup, actors });
    assert.equal(raw.includes('Deleted Person'), false);
    assert.equal(raw.includes('Review Person'), false);
    assert.equal(raw.includes('someone@example.com'), false);
    assert.equal(raw.includes('user@localhost'), false);
    assert.equal(raw.includes('x＠y.com'), false);
    assert.equal(raw.includes('act-ghost'), false);
  });

  it('rejects display-name helpers on a v2 database', async () => {
    const store = new DuckDbStore(memoryConfig, { warn: () => undefined });
    stores.push(store);
    assert.equal(await store.ready(), true);
    await assert.rejects(() => store.getPublicMovers(), /public v3 reads require a v3 database/);
    await assert.rejects(
      () => store.getPublicVerificationLookup('m-bot'),
      /public v3 reads require a v3 database/
    );
  });
});
