/**
 * V3 loader tests: CSV tabs into db/schema-v3.sql on in-memory DuckDB.
 * Privacy cases stay in tests/privacy-guard.test.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import {
  applyV3Schema,
  cascadeHardDelete,
  cascadeSoftDelete,
  fetchV3SheetTabs,
  isBlankRow,
  loadV3Sheet,
  loadV3Tabs,
  parseV3Tabs,
  validateLoadedV3Database,
  V3_TAB_NAMES,
  type V3LoadError,
  type V3SqlConnection,
  type V3TabData,
} from '../server/v3-sheet-loader.js';
import { SheetInputError } from '../server/sheet-csv.js';
import { evaluatePrivacyContent } from '../server/privacy-guard.js';

type MemoryDb = {
  instance: DuckDBInstance;
  conn: DuckDBConnection;
};

const openDbs: MemoryDb[] = [];

async function openMemoryDb(): Promise<MemoryDb> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  await applyV3Schema(conn);
  const db = { instance, conn };
  openDbs.push(db);
  return db;
}

async function rows(conn: DuckDBConnection, sql: string): Promise<Record<string, unknown>[]> {
  const result = await conn.runAndReadAll(sql);
  return result.getRowObjectsJS() as Record<string, unknown>[];
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.conn.closeSync();
    db.instance.closeSync();
  }
});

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
        id: 'src-002',
        target_id: 'm1',
        target_type: 'mover',
        url: 'https://www.federalreserve.gov/later-release',
        source_type: 'article',
        title: 'Later citation title',
        published_at: '2026-12-01T15:00:00Z',
        created_by: '',
        staging: '',
        staging_note: '',
      },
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

function errorText(errors: V3LoadError[]): string {
  return errors.map((error) => error.message).join(' | ');
}

describe('v3 loader happy path', () => {
  it('loads tabs, maps audit names, keeps source sheet ids, and stores UTC times', async () => {
    const { conn } = await openMemoryDb();
    const result = await loadV3Tabs(conn, baseTabs(), { loadedAt: new Date('2026-12-19T00:00:00Z') });
    assert.equal(result.success, true, errorText(result.errors));
    assert.deepEqual(result.counts, {
      actors: 4,
      movers: 1,
      event_groups: 1,
      price_move: 1,
      sources: 2,
      verified: 1,
      edges: 5,
    });

    const actors = await rows(conn, `SELECT id, name, created_by, tags FROM actors ORDER BY id`);
    assert.deepEqual(actors.map((row) => row.id), [
      'act-fed',
      'act-market-hound',
      'act-shiny-coin',
      'act-system-import',
    ]);
    const fed = actors.find((row) => row.id === 'act-fed');
    assert.equal(fed?.created_by, 'act-system-import');

    const mover = (await rows(conn, `SELECT created_by, start_at FROM movers WHERE id = 'm1'`))[0]!;
    assert.equal(mover.created_by, 'act-market-hound');
    assert.equal(new Date(String(mover.start_at)).toISOString(), '2026-12-01T10:00:00.000Z');

    const move = (await rows(conn, `SELECT created_by, start_at FROM price_move WHERE id = 'pm1'`))[0]!;
    assert.equal(move.created_by, 'act-shiny-coin');
    assert.equal(new Date(String(move.start_at)).toISOString(), '2026-12-01T10:00:00.000Z');

    const sources = await rows(conn, `SELECT id, publisher, title FROM sources ORDER BY id`);
    assert.equal(sources[0]?.id, 'src-001');
    assert.equal(sources[0]?.publisher, 'federalreserve.gov');
    assert.equal(sources[0]?.title, 'Canonical title');
    assert.equal(sources[1]?.title, 'Later citation title');

    const cites = await rows(conn, `SELECT id, context_title, to_id FROM edges WHERE type = 'cites' ORDER BY id`);
    assert.equal(cites.length, 2);
    assert.equal(cites[0]?.to_id, 'src-001');
    assert.equal(cites[1]?.context_title, 'Later citation title');

    const verified = (await rows(conn, `SELECT id, verified_by, verified_at FROM verified`))[0]!;
    assert.equal(verified.id, 'ver-m1');
    assert.equal(verified.verified_by, 'act-market-hound');
    assert.equal(new Date(String(verified.verified_at)).toISOString(), '2026-12-01T12:00:00.000Z');
  });

  it('keeps staging=delete rows and hides them from a live read', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.price_move![0]!.staging = 'delete';
    tabs.links![0]!.staging = 'delete';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    const kept = await rows(conn, `SELECT staging FROM price_move WHERE id = 'pm1'`);
    assert.equal(kept[0]?.staging, 'delete');
    const live = await rows(conn, `SELECT id FROM price_move WHERE staging IS NULL`);
    assert.equal(live.length, 0);
  });

  it('never loads the staging_shinycoin_events tab', async () => {
    const { conn } = await openMemoryDb();
    const result = await loadV3Sheet(conn, {
      tabs: {
        movers: 'id,start_at,short_text,long_text,type,staging,staging_note\nm1,2026-12-01T10:00:00Z,Headline,Details,announcement,,\n',
        staging_shinycoin_events: 'id\nrogue\n',
      },
    });
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /never loaded/);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);
  });

  it('dry-run parses without writing', async () => {
    const { conn } = await openMemoryDb();
    const result = await loadV3Tabs(conn, baseTabs(), { dryRun: true });
    assert.equal(result.success, true, errorText(result.errors));
    assert.equal(result.counts.edges, 5);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);
  });
});

describe('v3 referential validation', () => {
  it('validates edge ends with set-based queries', async () => {
    const { conn } = await openMemoryDb();
    const loaded = await loadV3Tabs(conn, baseTabs());
    assert.equal(loaded.success, true, errorText(loaded.errors));
    let reads = 0;
    const counting = {
      run: (sql: string, values?: unknown[]) => conn.run(sql, values as never),
      runAndReadAll: async (sql: string, values?: unknown[]) => {
        reads += 1;
        return conn.runAndReadAll(sql, values as never);
      },
    };
    const errors = await validateLoadedV3Database(counting as unknown as V3SqlConnection);
    assert.deepEqual(errors, []);
    assert.ok(reads < 20, `expected set-based validation, got ${reads} reads`);
  });

  it('loads a sources row whose URL is an SEC EDGAR filing link', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.sources = [{
      id: 'src-523',
      target_id: 'm1',
      target_type: 'mover',
      url: 'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm',
      source_type: 'filing',
      title: 'SIFCO Industries Form 8-K exhibit',
      published_at: '2026-12-22T12:58:00Z',
    }];
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
  });

  it('fails the load on an orphan edge', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.links![0]!.to_id = 'missing-mover';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /Orphan edge/);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM edges`))[0]?.n), 0);
  });

  it('fails the load when a live edge points at a row marked delete', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /Live edge .* staging='delete'/);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);
  });

  it('can parse a live edge that points at a deleted node when sync asks for that', () => {
    const tabs = baseTabs();
    tabs.movers![0]!.staging = 'delete';
    const strict = parseV3Tabs(tabs);
    assert.equal(strict.batch, null);
    assert.match(errorText(strict.errors), /Live edge .* staging='delete'/);
    const relaxed = parseV3Tabs(tabs, new Date('2026-12-30T00:00:00Z'), {
      allowLiveEdgesToDeletedNodes: true,
    });
    assert.ok(relaxed.batch);
    assert.equal(relaxed.errors.length, 0);
  });

  it('fails when verified.id_mover is missing from movers', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.verified![0]!.id_mover = 'missing';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /does not exist in movers/);
  });

  it('fails when an audit actor id is missing', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.created_by = 'act-does-not-exist';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /does not exist in actors/);
  });
});

describe('v3 edge-shape checks', () => {
  it('rejects a bad from_type', async () => {
    const parsed = parseV3Tabs({
      ...baseTabs(),
      links: [{
        id: 'bad',
        from_id: 'm1',
        from_type: 'spaceship',
        to_id: 'act-fed',
        to_type: 'actor',
        type: 'involves',
      }],
    });
    assert.equal(parsed.batch, null);
    assert.match(errorText(parsed.errors), /from_type/);
  });

  it('rejects a cites-shaped link and a triggered_by edge from a mover', async () => {
    const cites = parseV3Tabs({
      ...baseTabs(),
      links: [{
        id: 'bad-cite',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'src-001',
        to_type: 'source',
        type: 'cites',
      }],
    });
    assert.equal(cites.batch, null);
    assert.match(errorText(cites.errors), /links edge type/);

    const triggered = parseV3Tabs({
      ...baseTabs(),
      links: [{
        id: 'bad-trigger',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'm1',
        to_type: 'mover',
        type: 'triggered_by',
      }],
    });
    assert.equal(triggered.batch, null);
    assert.match(errorText(triggered.errors), /triggered_by|self-loop/);
  });

  it('rejects a self-loop', async () => {
    const parsed = parseV3Tabs({
      ...baseTabs(),
      links: [{
        id: 'loop',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'm1',
        to_type: 'mover',
        type: 'in_anticipation_of',
      }],
    });
    assert.equal(parsed.batch, null);
    assert.match(errorText(parsed.errors), /self-loop/);
  });

  it('accepts a source starting in_response_to and a loose edge pointing at a source', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.links = [
      ...tabs.links!,
      {
        id: 'src-to-mover',
        from_id: 'src-001',
        from_type: 'source',
        to_id: 'm1',
        to_type: 'mover',
        type: 'in_response_to',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
      {
        id: 'mover-to-src',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'src-001',
        to_type: 'source',
        type: 'in_response_to',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ];
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    const loaded = await rows(
      conn,
      `SELECT id, from_type, to_type, type FROM edges
       WHERE id IN ('src-to-mover', 'mover-to-src') ORDER BY id`
    );
    assert.deepEqual(
      loaded.map((row) => [row.id, row.from_type, row.to_type, row.type]),
      [
        ['mover-to-src', 'mover', 'source', 'in_response_to'],
        ['src-to-mover', 'source', 'mover', 'in_response_to'],
      ]
    );
  });

  it('accepts an other edge with any from_type and to_type', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.links = [
      ...tabs.links!,
      {
        id: 'src-other-mover',
        from_id: 'src-001',
        from_type: 'source',
        to_id: 'm1',
        to_type: 'mover',
        type: 'other',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ];
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    const loaded = (await rows(
      conn,
      `SELECT id, from_type, to_type, type FROM edges WHERE id = 'src-other-mover'`
    ))[0]!;
    assert.deepEqual(
      [loaded.id, loaded.from_type, loaded.to_type, loaded.type],
      ['src-other-mover', 'source', 'mover', 'other']
    );
  });

  it('accepts in_anticipation_of from price_move to mover', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.links = [
      ...tabs.links!,
      {
        id: 'pm-anticipate-mover',
        from_id: 'pm1',
        from_type: 'price_move',
        to_id: 'm1',
        to_type: 'mover',
        type: 'in_anticipation_of',
        created_by: 'Market Hound',
        staging: '',
        staging_note: '',
      },
    ];
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    const loaded = (await rows(
      conn,
      `SELECT id, from_type, to_type, type FROM edges WHERE id = 'pm-anticipate-mover'`
    ))[0]!;
    assert.deepEqual(
      [loaded.id, loaded.from_type, loaded.to_type, loaded.type],
      ['pm-anticipate-mover', 'price_move', 'mover', 'in_anticipation_of']
    );
  });
});

describe('verified blank timestamp collision', () => {
  it('rejects two verified rows whose blank timestamps collide on the unique key', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.verified = [
      {
        id_mover: 'm1',
        verified_by: 'Market Hound',
        created_at: '',
        confidence: '80',
        conclusion: 'confirmed',
        short_text: 'First',
        long_text: 'First verification',
      },
      {
        id_mover: 'm1',
        verified_by: 'Market Hound',
        created_at: '',
        confidence: '70',
        conclusion: 'inconclusive',
        short_text: 'Second',
        long_text: 'Second verification',
      },
    ];
    const result = await loadV3Tabs(conn, tabs, { loadedAt: new Date('2026-12-19T06:00:00Z') });
    assert.equal(result.success, false);
    assert.match(
      errorText(result.errors),
      /blank timestamps collide on UNIQUE \(id_mover, verified_by, verified_at\)/
    );
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM verified`))[0]?.n), 0);
  });

  it('keeps sheet source ids when two rows share a URL', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers!.push({
      id: 'm2',
      start_at: '2026-12-02T10:00:00Z',
      short_text: 'Second headline',
      long_text: 'Second public event',
      type: 'announcement',
      created_by: '',
      staging: '',
      staging_note: '',
    });
    tabs.sources!.push(
      {
        id: 'src-003',
        target_id: 'm2',
        target_type: 'mover',
        url: 'https://www.federalreserve.gov/release',
        source_type: 'article',
        title: 'Second mover citation',
        published_at: '2026-12-02T10:00:00Z',
        created_by: '',
        staging: '',
        staging_note: '',
      },
      {
        id: 'src-517',
        target_id: 'm1',
        target_type: 'mover',
        url: 'https://api.exchange.coinbase.com/products/BTC-USD/candles',
        source_type: 'data_feed',
        title: 'Coinbase candles for the dip',
        published_at: '2026-12-16T12:00:00Z',
        created_by: '',
        staging: '',
        staging_note: '',
      },
      {
        id: 'src-501',
        target_id: 'm2',
        target_type: 'mover',
        url: 'https://api.exchange.coinbase.com/products/BTC-USD/candles',
        source_type: 'data_feed',
        title: 'Coinbase candles for the rebound',
        published_at: '2026-12-17T12:00:00Z',
        created_by: '',
        staging: '',
        staging_note: '',
      }
    );
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    assert.equal(result.counts.sources, 5);
    const shared = await rows(
      conn,
      `SELECT id, title, url FROM sources WHERE url = 'https://api.exchange.coinbase.com/products/BTC-USD/candles' ORDER BY id`
    );
    assert.deepEqual(
      shared.map((row) => [row.id, row.title]),
      [
        ['src-501', 'Coinbase candles for the rebound'],
        ['src-517', 'Coinbase candles for the dip'],
      ]
    );
    const cite = (await rows(conn, `SELECT to_id, context_title FROM edges WHERE id = 'cite-src-003'`))[0]!;
    assert.equal(cite.to_id, 'src-003');
    assert.equal(cite.context_title, 'Second mover citation');
    const dipCite = (await rows(conn, `SELECT to_id FROM edges WHERE id = 'cite-src-517'`))[0]!;
    assert.equal(dipCite.to_id, 'src-517');
  });

  it('rejects a duplicate source sheet id', async () => {
    const parsed = parseV3Tabs({
      ...baseTabs(),
      sources: [
        ...(baseTabs().sources ?? []),
        {
          id: 'src-001',
          target_id: 'm1',
          target_type: 'mover',
          url: 'https://example.com/other',
          title: 'Duplicate id',
        },
      ],
    });
    assert.equal(parsed.batch, null);
    assert.match(errorText(parsed.errors), /Duplicate source id "src-001"/);
  });

  it('allows one blank verified timestamp by filling a deterministic load time', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.verified![0]!.created_at = '';
    const loadedAt = new Date('2026-12-19T06:00:00Z');
    const result = await loadV3Tabs(conn, tabs, { loadedAt });
    assert.equal(result.success, true, errorText(result.errors));
    const verified = (await rows(conn, `SELECT verified_at FROM verified`))[0]!;
    assert.equal(new Date(String(verified.verified_at)).toISOString(), loadedAt.toISOString());
  });
});

describe('D14 delete cascade', () => {
  it('soft-deletes a node and its edges', async () => {
    const { conn } = await openMemoryDb();
    const loaded = await loadV3Tabs(conn, baseTabs());
    assert.equal(loaded.success, true, errorText(loaded.errors));
    await cascadeSoftDelete(conn, 'mover', 'm1');
    const mover = (await rows(conn, `SELECT staging FROM movers WHERE id = 'm1'`))[0]!;
    assert.equal(mover.staging, 'delete');
    const liveEdges = await rows(
      conn,
      `SELECT id FROM edges WHERE staging IS NULL AND (from_id = 'm1' OR to_id = 'm1')`
    );
    assert.equal(liveEdges.length, 0);
    const post = await validateLoadedV3Database(conn);
    assert.equal(post.length, 0, errorText(post));
  });

  it('hard-deletes a node and its edges', async () => {
    const { conn } = await openMemoryDb();
    const loaded = await loadV3Tabs(conn, baseTabs());
    assert.equal(loaded.success, true, errorText(loaded.errors));
    await cascadeHardDelete(conn, 'mover', 'm1');
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers WHERE id = 'm1'`))[0]?.n), 0);
    assert.equal(
      Number((await rows(conn, `SELECT count(*) AS n FROM edges WHERE from_id = 'm1' OR to_id = 'm1'`))[0]?.n),
      0
    );
  });
});

describe('v3 privacy guard', () => {
  it('rejects an email row before any write', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.long_text = 'contact desk@example.com';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /personal portfolio\/trading data/);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);
  });

  it('loads named-person and institutional trade headlines', async () => {
    const notes = [
      'Dave at Tesla sold 2 BTC',
      'Dave and Tesla sold 2 BTC',
      'Tesla (Dave) sold 2 BTC',
      'Tesla (DAVE) sold 2 BTC',
      'Tesla sold 2 BTC',
      'Strategy (MSTR) bought 500 BTC',
      "Token unlocks for Alex's coins",
      "Karin's coins",
      'Karin',
    ];
    for (const note of notes) {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = note;
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, `${note}: ${errorText(result.errors)}`);
      assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 1);
      const evaluation = evaluatePrivacyContent(note);
      assert.equal(evaluation.block, null, note);
      assert.equal(evaluation.warnings.length, 0, note);
    }
  });

  it('uses actors-tab tickers and joined institution subjects', async () => {
    const tickerActors = [
      { id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'high', created_by: '', staging: '', staging_note: '' },
      { id: 'act-tesla', name: 'Tesla (TSLA)', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: 'TSLA' },
    ];

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Tesla (TSLA) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
      assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 1);
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = 'Tesla (TSLA) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Tesla (DAVE) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = 'Tesla and Coinbase sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = 'Dave and Tesla sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }
  });

  it('reads bare actor tickers only and ignores staged, prefixed, or unset tickers', async () => {
    const tickerActors = [
      { id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'high', created_by: '', staging: '', staging_note: '' },
      { id: 'act-coinbase', name: 'Coinbase', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: 'COIN' },
      { id: 'act-tesla', name: 'Tesla', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: 'TSLA' },
      { id: 'act-berkshire', name: 'Berkshire Hathaway', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: 'BRK.B' },
      { id: 'act-listed', name: 'Listed Co', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', 'ticker/exchange': 'NYSE: X' },
      { id: 'act-prefixed', name: 'Prefixed Co', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: 'Nasdaq: PFXT' },
      { id: 'act-dip', name: 'Dip buyers (US)', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', bio: 'US buyers (US)' },
      { id: 'act-unset', name: 'Unset Co', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '' },
      { id: 'act-blank', name: 'Blank Co', entity_type: 'organisation', credibility: 'high', created_by: '', staging: '', staging_note: '', ticker: '' },
      { id: 'act-staged', name: 'Staged Exchange', entity_type: 'organisation', credibility: 'high', created_by: '', staging: 'review', staging_note: '', ticker: 'STGD' },
      { id: 'act-deleted', name: 'Deleted Exchange', entity_type: 'organisation', credibility: 'high', created_by: '', staging: 'delete', staging_note: '', ticker: 'DEL' },
    ];

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Coinbase (COIN) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
      assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 1);
      const stored = await rows(conn, `SELECT id, ticker FROM actors WHERE id IN ('act-coinbase', 'act-unset', 'act-blank', 'act-fed') ORDER BY id`);
      assert.equal(stored.find((row) => row.id === 'act-coinbase')?.ticker, 'COIN');
      assert.equal(stored.find((row) => row.id === 'act-unset')?.ticker ?? null, null);
      assert.equal(stored.find((row) => row.id === 'act-blank')?.ticker ?? null, null);
      assert.equal(stored.find((row) => row.id === 'act-fed')?.ticker ?? null, null);
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Tesla (TSLA) sold';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Tesla (TSLA) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = 'Berkshire Hathaway (BRK.B) sold 2 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, errorText(result.errors));
    }

    for (const note of [
      'Coinbase (BOB) sold 2 BTC',
      'Tesla (DAVE) sold 2 BTC',
      'Dip buyers (US) sold 2 BTC',
      'Unset Co (UNSET) sold 2 BTC',
      'Blank Co (BLNK) sold 2 BTC',
      'Staged Exchange (STGD) sold 2 BTC',
      'Prefixed Co (PFXT) sold 2 BTC',
    ]) {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.actors = tickerActors;
      tabs.movers![0]!.long_text = note;
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, `${note}: ${errorText(result.errors)}`);
      assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 1);
    }
  });

  it('fails closed on oversized or too-deep nested-bracket input', async () => {
    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = `${'('.repeat(64)}Tesla${')'.repeat(64)} sold 2 BTC`;
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, false);
      assert.match(errorText(result.errors), /too long or complex to check/);
      assert.doesNotMatch(errorText(result.errors), /personal portfolio\/trading data/);
      assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);
    }

    {
      const { conn } = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.long_text = `${'Tesla sold 2 BTC. '.repeat(8000)}`;
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, false);
      assert.match(errorText(result.errors), /too long or complex to check/);
      assert.doesNotMatch(errorText(result.errors), /personal portfolio\/trading data/);
    }
  });
});

describe('v3 sheet fetch', () => {
  it('fetches only the seven public tabs', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'text/csv' },
        text: async () => 'id\n',
      } as unknown as Response;
    }) as typeof fetch;
    const tabs = await fetchV3SheetTabs('abcdefghij', fetchImpl);
    assert.deepEqual(Object.keys(tabs), [...V3_TAB_NAMES]);
    assert.equal(calls.some((url) => url.includes('staging_shinycoin_events')), false);
  });

  it('rejects a bad sheet id', async () => {
    await assert.rejects(fetchV3SheetTabs('short'), SheetInputError);
  });
});

describe('v3 CSV directory load', () => {
  it('loads CSV text through loadV3Sheet', async () => {
    const { conn } = await openMemoryDb();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-'));
    const tabs = {
      actors: 'id,name,entity_type,staging,staging_note,ticker\nact-fed,Federal Reserve,regulator,,,\n',
      movers: 'id,start_at,short_text,long_text,type,staging,staging_note\nm1,2026-12-01T10:00:00Z,Headline,Details,announcement,,\n',
    };
    for (const [name, csv] of Object.entries(tabs)) {
      fs.writeFileSync(path.join(dir, `${name}.csv`), csv);
    }
    const result = await loadV3Sheet(conn, { tabs });
    assert.equal(result.success, true, errorText(result.errors));
    assert.equal(result.counts.movers, 1);
    assert.equal(result.counts.actors, 4);
  });
});

describe('v3 loader validation branches', () => {
  it('rejects invalid timestamps, staging, enums, urls, and missing fields', () => {
    const cases: Array<{ data: V3TabData; match: RegExp }> = [
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, start_at: '2026-12-01T10:00:00' }] },
        match: /strict UTC ISO/,
      },
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, start_at: 'not-a-dateZ' }] },
        match: /Invalid timestamp/,
      },
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, staging: 'live' }] },
        match: /staging/,
      },
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, start_variance: '5x' }] },
        match: /Invalid variance/,
      },
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, end_at: '2026-12-01T09:00:00Z' }] },
        match: /end_at cannot be before start_at/,
      },
      {
        data: { ...baseTabs(), movers: [{ ...baseTabs().movers![0]!, potential_impact: 'massive' }] },
        match: /potential_impact/,
      },
      {
        data: { ...baseTabs(), actors: [{ id: 'act-fed', name: 'Federal Reserve', entity_type: 'spaceship' }] },
        match: /entity_type/,
      },
      {
        data: { ...baseTabs(), actors: [{ id: 'act-fed', name: 'Federal Reserve', entity_type: 'organization', tags: 'nope' }] },
        match: /Unknown actor tag/,
      },
      {
        data: { ...baseTabs(), actors: [{ id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'sure' }] },
        match: /credibility/,
      },
      {
        data: {
          ...baseTabs(),
          actors: [
            { id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator' },
            { id: 'act-fed', name: 'Federal Reserve 2', entity_type: 'regulator' },
          ],
        },
        match: /Duplicate actor id/,
      },
      {
        data: { ...baseTabs(), price_move: [{ ...baseTabs().price_move![0]!, bounce_back: 'maybe' }] },
        match: /bounce_back/,
      },
      {
        data: { ...baseTabs(), event_groups: [{ id: 'g1', short_text: 'Group', start_at: '2026-12-02T00:00:00Z', end_at: '2026-12-01T00:00:00Z' }] },
        match: /end_at cannot be before start_at/,
      },
      {
        data: { ...baseTabs(), sources: [{ id: 'src-001', target_id: 'm1', target_type: 'planet', url: 'https://example.com' }] },
        match: /target_type/,
      },
      {
        data: { ...baseTabs(), sources: [{ id: 'src-001', target_id: 'm1', target_type: 'mover', url: 'ftp://example.com' }] },
        match: /http/,
      },
      {
        data: { ...baseTabs(), sources: [{ id: 'src-001', target_id: 'm1', target_type: 'mover', url: 'https://not a url' }] },
        match: /Invalid URL/,
      },
      {
        data: { ...baseTabs(), sources: [{ id: 'src-001', target_id: 'm1', target_type: 'mover', url: 'https://example.com', source_type: 'podcast' }] },
        match: /source_type/,
      },
      {
        data: { ...baseTabs(), verified: [{ ...baseTabs().verified![0]!, conclusion: 'maybe' }] },
        match: /conclusion/,
      },
      {
        data: { ...baseTabs(), verified: [{ ...baseTabs().verified![0]!, confidence: '101' }] },
        match: /confidence/,
      },
      {
        data: { ...baseTabs(), links: [{ ...baseTabs().links![0]!, skew: 'sideways' }] },
        match: /skew/,
      },
      {
        data: { ...baseTabs(), links: [{ ...baseTabs().links![0]!, confidence: '150' }] },
        match: /confidence/,
      },
      {
        data: { ...baseTabs(), links: [{ ...baseTabs().links![1]!, to_type: 'source' }] },
        match: /to_type|involves/,
      },
      {
        data: {
          ...baseTabs(),
          movers: [
            baseTabs().movers![0]!,
            {
              id: 'm2',
              start_at: '2026-12-02T10:00:00Z',
              short_text: 'Second',
              long_text: 'Second event',
              type: 'announcement',
            },
          ],
          links: [{
            id: 'bad-member',
            from_id: 'act-fed',
            from_type: 'actor',
            to_id: 'g1',
            to_type: 'event_group',
            type: 'member_of',
          }],
        },
        match: /member_of/,
      },
      {
        data: {
          ...baseTabs(),
          links: [{
            id: 'bad-involve',
            from_id: 'pm1',
            from_type: 'price_move',
            to_id: 'act-fed',
            to_type: 'actor',
            type: 'involves',
          }],
        },
        match: /involves/,
      },
      {
        data: {
          ...baseTabs(),
          links: [{
            id: 'bad-anticipate',
            from_id: 'act-fed',
            from_type: 'actor',
            to_id: 'm1',
            to_type: 'mover',
            type: 'in_anticipation_of',
          }],
        },
        match: /in_anticipation_of/,
      },
      {
        data: {
          ...baseTabs(),
          links: [{
            id: 'reversed-anticipate',
            from_id: 'm1',
            from_type: 'mover',
            to_id: 'pm1',
            to_type: 'price_move',
            type: 'in_anticipation_of',
          }],
        },
        match: /in_anticipation_of/,
      },
    ];

    for (const testCase of cases) {
      const parsed = parseV3Tabs(testCase.data);
      assert.equal(parsed.batch, null, testCase.match.source);
      assert.match(errorText(parsed.errors), testCase.match);
    }
  });

  it('maps organization to organisation and loads a verified-target citation', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.actors![0]!.entity_type = 'organization';
    tabs.sources!.push({
      id: 'src-ver',
      target_id: 'm1',
      target_type: 'verified',
      url: 'https://example.com/verified-note',
      title: 'Verified citation',
      published_at: '2026-12-01T12:30:00Z',
    });
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, errorText(result.errors));
    const actor = (await rows(conn, `SELECT entity_type FROM actors WHERE id = 'act-fed'`))[0]!;
    assert.equal(actor.entity_type, 'organisation');
    const cite = (await rows(conn, `SELECT from_id, from_type, context_title FROM edges WHERE id = 'cite-src-ver'`))[0]!;
    assert.equal(cite.from_id, 'ver-m1');
    assert.equal(cite.from_type, 'verified');
    assert.equal(cite.context_title, 'Verified citation');
  });

  it('reports post-write orphans, missing movers, and live edges to deleted rows', async () => {
    const { conn } = await openMemoryDb();
    const loaded = await loadV3Tabs(conn, baseTabs());
    assert.equal(loaded.success, true, errorText(loaded.errors));

    await conn.run(`UPDATE movers SET created_by = 'act-missing' WHERE id = 'm1'`);
    await conn.run(`UPDATE movers SET updated_by = 'act-missing-2' WHERE id = 'm1'`);
    await conn.run(`UPDATE movers SET verified_by = 'act-missing-3' WHERE id = 'm1'`);
    await conn.run(`DELETE FROM movers WHERE id = 'm1'`);
    const missing = await validateLoadedV3Database(conn);
    assert.match(errorText(missing), /does not exist in actors|does not exist in movers|Orphan edge/);

    const { conn: conn2 } = await openMemoryDb();
    const loaded2 = await loadV3Tabs(conn2, baseTabs());
    assert.equal(loaded2.success, true, errorText(loaded2.errors));
    await conn2.run(`UPDATE movers SET staging = 'delete' WHERE id = 'm1'`);
    const live = await validateLoadedV3Database(conn2);
    assert.match(errorText(live), /Live edge .* staging='delete'/);
  });

  it('rejects unknown cascade node types', async () => {
    const { conn } = await openMemoryDb();
    await assert.rejects(cascadeSoftDelete(conn, 'planet' as never, 'm1'), /Unknown node type/);
    await assert.rejects(cascadeHardDelete(conn, 'planet' as never, 'm1'), /Unknown node type/);
  });
});

describe('v3 sheet fetch errors', () => {
  function fakeFetch(
    handler: (url: string) => {
      ok: boolean;
      status: number;
      url?: string;
      headers?: { get(name: string): string | null };
      text: () => Promise<string>;
    }
  ): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return handler(url) as unknown as Response;
    }) as typeof fetch;
  }

  it('rejects non-200, HTML sign-in, redirects, and network errors', async () => {
    await assert.rejects(
      fetchV3SheetTabs('abcdefghij', fakeFetch(() => ({ ok: false, status: 403, text: async () => 'no' }))),
      /HTTP 403/
    );
    await assert.rejects(
      fetchV3SheetTabs(
        'abcdefghij',
        fakeFetch(() => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          text: async () => '<html>sign in</html>',
        }))
      ),
      /HTML sign-in page/
    );
    await assert.rejects(
      fetchV3SheetTabs(
        'abcdefghij',
        fakeFetch(() => ({
          ok: true,
          status: 200,
          url: 'https://accounts.google.com/ServiceLogin',
          headers: { get: () => 'text/html' },
          text: async () => '<html>sign in</html>',
        }))
      ),
      /redirected away/
    );
    await assert.rejects(
      fetchV3SheetTabs('abcdefghij', fakeFetch(() => {
        throw new Error('socket hang up');
      })),
      /socket hang up/
    );
  });

  it('loads a fetched sheet and requires sheetId or tabs', async () => {
    const { conn } = await openMemoryDb();
    const fetchImpl = fakeFetch((url) => {
      const tab = new URL(url).searchParams.get('sheet');
      const csv = tab === 'movers'
        ? 'id,start_at,short_text,long_text,type,staging,staging_note\nm1,2026-12-01T10:00:00Z,Headline,Details,announcement,,\n'
        : tab === 'actors'
          ? 'id,name,entity_type,staging,staging_note,ticker\nact-fed,Federal Reserve,regulator,,,\n'
          : 'id\n';
      return { ok: true, status: 200, url, headers: { get: () => 'text/csv' }, text: async () => csv };
    });
    const result = await loadV3Sheet(conn, { sheetId: 'abcdefghij', fetchImpl, dryRun: true });
    assert.equal(result.success, true, errorText(result.errors));
    assert.equal(result.counts.movers, 1);
    await assert.rejects(loadV3Sheet(conn, {}), /Provide sheetId or tabs/);
  });
});

describe('v3 movers who_benefits and is_commentary', () => {
  it('loads blank columns as NULL / false and accepts commentary flags case-insensitively', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers = [
      { ...baseTabs().movers![0]! },
      { ...baseTabs().movers![0]!, id: 'm-blank', who_benefits: '  ', is_commentary: '' },
      {
        ...baseTabs().movers![0]!,
        id: 'm-yes',
        short_text: 'Desk note',
        who_benefits: ' short sellers ',
        is_commentary: 'YES',
      },
      { ...baseTabs().movers![0]!, id: 'm-true', short_text: 'True flag', is_commentary: 'True' },
      { ...baseTabs().movers![0]!, id: 'm-one', short_text: 'One flag', is_commentary: '1' },
      { ...baseTabs().movers![0]!, id: 'm-no', short_text: 'No flag', is_commentary: 'No' },
      { ...baseTabs().movers![0]!, id: 'm-false', short_text: 'False flag', is_commentary: 'FALSE' },
      { ...baseTabs().movers![0]!, id: 'm-zero', short_text: 'Zero flag', is_commentary: '0' },
      { ...baseTabs().movers![0]!, id: 'm-bool', short_text: 'Bool flag', is_commentary: true },
      { ...baseTabs().movers![0]!, id: 'm-num1', short_text: 'Numeric one', is_commentary: 1 },
      { ...baseTabs().movers![0]!, id: 'm-num0', short_text: 'Numeric zero', is_commentary: 0 },
      { ...baseTabs().movers![0]!, id: 'm-boolf', short_text: 'Bool false', is_commentary: false },
    ];
    const result = await loadV3Tabs(conn, tabs, { loadedAt: new Date('2026-12-19T00:00:00Z') });
    assert.equal(result.success, true, errorText(result.errors));
    const loaded = await rows(
      conn,
      `SELECT id, who_benefits, is_commentary FROM movers ORDER BY id`
    );
    const byId = Object.fromEntries(loaded.map((row) => [String(row.id), row]));
    assert.equal(byId['m1']?.who_benefits ?? null, null);
    assert.equal(byId['m1']?.is_commentary, false);
    assert.equal(byId['m-blank']?.who_benefits ?? null, null);
    assert.equal(byId['m-blank']?.is_commentary, false);
    assert.equal(byId['m-yes']?.who_benefits, 'short sellers');
    assert.equal(byId['m-yes']?.is_commentary, true);
    assert.equal(byId['m-true']?.is_commentary, true);
    assert.equal(byId['m-one']?.is_commentary, true);
    assert.equal(byId['m-no']?.is_commentary, false);
    assert.equal(byId['m-false']?.is_commentary, false);
    assert.equal(byId['m-zero']?.is_commentary, false);
    assert.equal(byId['m-bool']?.is_commentary, true);
    assert.equal(byId['m-num1']?.is_commentary, true);
    assert.equal(byId['m-num0']?.is_commentary, false);
    assert.equal(byId['m-boolf']?.is_commentary, false);
  });

  it('rejects an unknown is_commentary value', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.is_commentary = 'maybe';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /is_commentary/);
  });
});

describe('v3 movers is_forecast', () => {
  it('loads blank is_forecast as false and accepts flags case-insensitively', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers = [
      { ...baseTabs().movers![0]! },
      { ...baseTabs().movers![0]!, id: 'm-blank', short_text: 'Blank forecast', is_forecast: '' },
      { ...baseTabs().movers![0]!, id: 'm-yes', short_text: 'Yes forecast', is_forecast: 'YES' },
      { ...baseTabs().movers![0]!, id: 'm-true', short_text: 'True forecast', is_forecast: 'True' },
      { ...baseTabs().movers![0]!, id: 'm-one', short_text: 'One forecast', is_forecast: '1' },
      { ...baseTabs().movers![0]!, id: 'm-no', short_text: 'No forecast', is_forecast: 'No' },
      { ...baseTabs().movers![0]!, id: 'm-false', short_text: 'False forecast', is_forecast: 'FALSE' },
      { ...baseTabs().movers![0]!, id: 'm-zero', short_text: 'Zero forecast', is_forecast: '0' },
    ];
    const result = await loadV3Tabs(conn, tabs, { loadedAt: new Date('2026-12-19T00:00:00Z') });
    assert.equal(result.success, true, errorText(result.errors));
    const loaded = await rows(conn, `SELECT id, is_forecast FROM movers ORDER BY id`);
    const byId = Object.fromEntries(loaded.map((row) => [String(row.id), row]));
    assert.equal(byId['m1']?.is_forecast, false);
    assert.equal(byId['m-blank']?.is_forecast, false);
    assert.equal(byId['m-yes']?.is_forecast, true);
    assert.equal(byId['m-true']?.is_forecast, true);
    assert.equal(byId['m-one']?.is_forecast, true);
    assert.equal(byId['m-no']?.is_forecast, false);
    assert.equal(byId['m-false']?.is_forecast, false);
    assert.equal(byId['m-zero']?.is_forecast, false);
  });

  it('rejects an unknown is_forecast value', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.is_forecast = 'maybe';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(errorText(result.errors), /is_forecast/);
  });

  it('skips blank sheet rows and reports the skip count on dry-run', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers = [
      ...tabs.movers!,
      { id: '', start_at: '  ', short_text: '', long_text: '', type: '', created_by: '', staging: '', staging_note: '' },
      { id: '  ', start_at: '', short_text: '   ', long_text: '', type: '', is_commentary: 'FALSE', is_forecast: 'false' },
    ];
    tabs.actors = [
      ...tabs.actors!,
      { id: '', name: '  ', entity_type: '', created_by: '', staging: '', staging_note: '' },
    ];
    const dry = await loadV3Tabs(conn, tabs, { dryRun: true });
    assert.equal(dry.success, true, errorText(dry.errors));
    assert.equal(dry.skippedBlankRows, 3);
    assert.equal(dry.counts.movers, 1);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 0);

    const loaded = await loadV3Tabs(conn, tabs);
    assert.equal(loaded.success, true, errorText(loaded.errors));
    assert.equal(loaded.skippedBlankRows, 3);
    assert.equal(loaded.counts.movers, 1);
    assert.equal(Number((await rows(conn, `SELECT count(*) AS n FROM movers`))[0]?.n), 1);
  });

  it('treats default-false boolean and numeric flags as blank', () => {
    assert.equal(isBlankRow({ id: '', is_commentary: false, is_forecast: 0 }), true);
    assert.equal(isBlankRow({ id: '', is_commentary: true }), false);
    assert.equal(isBlankRow({ id: 'm1' }), false);
  });

  it('still fails a partial row that is not blank', async () => {
    const { conn } = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers = [
      ...tabs.movers!,
      { id: '', start_at: '', short_text: 'Has a headline', long_text: '', type: '', created_by: '' },
    ];
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.equal(result.skippedBlankRows, 0);
    assert.match(errorText(result.errors), /Required field "id" is missing or empty/);
  });
});
