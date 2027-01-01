/**
 * T5: map live v3 rows onto MarketGraphDataset.
 * Fixture CSVs load through the #96 loader into in-memory DuckDB with db/schema-v3.sql.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import { DuckDbStore, type DuckDbStoreConfig, type InstanceLike } from '../server/duckdb-store.js';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';
import {
  btcMoveFromBars,
  citationSourceLabel,
  displayActorName,
  forecastDisplayCopy,
  mapV3ToDataset,
  showsExpectedBadge,
  OUTCOME_PENDING_TEXT,
  publicActorName,
  UNKNOWN_DISPLAY_NAME,
  verificationChecksForMover,
} from '../src/lib/v3-dataset-map.js';
import { compareVerificationLatest } from '../src/lib/verification-order.js';

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const stores: DuckDbStore[] = [];
const instances: DuckDBInstance[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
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
    'id,name,entity_type,created_by,staging,staging_note,ticker',
    'act-fed,Federal Reserve,regulator,Market Hound,,,',
    'act-oracle,Oracle,organisation,Market Hound,,,',
    'act-staged,Hidden desk,organisation,Market Hound,review,hold actor,',
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,potential_impact,perceived_impact_pathway,who_benefits,is_commentary,created_by,staging,staging_note',
    'm-move,2026-12-01T10:00:00Z,Linked drop,A linked BTC drop,announcement,low,ETF desks sold,short sellers,false,Market Hound,,mover note',
    'm-impact,2026-12-02T10:00:00Z,Impact only,No linked move,filing,medium,,,false,Market Hound,,',
    'm-null,2026-12-03T10:00:00Z,No impact,Missing impact and bars,announcement,,,,false,Market Hound,,',
    'm-rumor,2026-12-04T10:00:00Z,Desk rumor,A rumor row,Rumor,high,,bond holders,true,Market Hound,,',
    'm-speech,2026-12-05T10:00:00Z,Chair speech,A speech row,SPEECH,low,,,false,Market Hound,,',
    'm-staged,2026-12-06T10:00:00Z,Hidden mover,Staged body,announcement,high,,,false,Market Hound,review,hold mover',
  ].join('\n'),
  event_groups: [
    'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note',
    'g-live,December macro,Macro week,theme,2026-12-01T00:00:00Z,2026-12-07T00:00:00Z,Market Hound,,group note',
    'g-staged,Hidden group,Hidden body,theme,2026-12-01T00:00:00Z,2026-12-07T00:00:00Z,Market Hound,review,hold group',
  ].join('\n'),
  price_move: [
    'id,ticker,start_at,end_at,price_delta_pct,bounce_back,created_by,staging,staging_note',
    'pm-live,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,-6.2,partial,Market Hound,,move note',
    'pm-small,ETH-USD,2026-12-02T10:00:00Z,2026-12-02T11:00:00Z,1.4,no,Market Hound,,',
    'pm-staged,BTC-USD,2026-12-03T10:00:00Z,2026-12-03T11:00:00Z,-9,yes,Market Hound,review,hold move',
  ].join('\n'),
  verified: [
    'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note',
    'ver-old,m-move,40,pending,Older check,Older details,Market Hound,2026-12-01T12:00:00Z,Market Hound,,old note',
    'ver-new,m-move,90,confirmed,Latest check,Latest details,Market Hound,2026-12-02T12:00:00Z,Market Hound,,',
    'ver-staged,m-move,10,refuted,Staged check,Staged details,Market Hound,2026-12-03T12:00:00Z,Market Hound,review,hold check',
  ].join('\n'),
  links: [
    'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note',
    'e-move,pm-live,price_move,m-move,mover,triggered_by,,Market Hound,,',
    'e-small,pm-small,price_move,m-impact,mover,triggered_by,,Market Hound,,',
    'e-staged-move,pm-staged,price_move,m-null,mover,triggered_by,,Market Hound,,',
    'e-fed,m-move,mover,act-fed,actor,involves,negative,Market Hound,,',
    'e-staged-actor,m-move,mover,act-staged,actor,involves,mixed,Market Hound,,',
    'e-response,m-impact,mover,m-move,mover,in_response_to,,Market Hound,,',
    'e-ahead,m-move,mover,m-impact,mover,in_anticipation_of,,Market Hound,,',
    'e-other,m-rumor,mover,m-speech,mover,other,,Market Hound,,',
    'e-friends,m-null,mover,m-speech,mover,friend_of,,Market Hound,,',
    'e-to-staged,m-move,mover,m-staged,mover,in_response_to,,Market Hound,,',
    'e-ally,act-fed,actor,act-oracle,actor,friend_of,,Market Hound,,',
    'e-rival,act-oracle,actor,act-fed,actor,other,negative,Market Hound,,',
    'e-hidden-ally,act-fed,actor,act-staged,actor,friend_of,,Market Hound,,',
    'e-group,m-move,mover,g-live,event_group,member_of,,Market Hound,,',
    'e-staged-group,m-impact,mover,g-staged,event_group,member_of,,Market Hound,,',
    'e-review,m-impact,mover,act-fed,actor,involves,neutral,Market Hound,review,hold edge',
  ].join('\n'),
  sources: [
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,staging,staging_note',
    'src-live,m-move,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,,source note',
    'src-staged,m-move,mover,https://example.com/hidden,example.com,article,Hidden source,2026-12-01T10:00:00Z,Market Hound,review,hold source',
  ].join('\n'),
};

async function loadFixtureStore(): Promise<DuckDbStore> {
  const instance = await DuckDBInstance.create(':memory:');
  instances.push(instance);
  const setup = await instance.connect();
  await applyV3Schema(setup);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  setup.closeSync();
  assert.equal(loaded.success, true, loaded.errors.map((error) => error.message).join(' | '));

  const store = new DuckDbStore(memoryConfig, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  stores.push(store);
  assert.equal(await store.ready(), true);

  const moverMs = Date.parse('2026-12-01T10:00:00.000Z');
  const hour = 3_600_000;
  await store.upsertBars(
    'BTC-USD',
    '1h',
    {
      t: [moverMs, moverMs + hour, moverMs + 24 * hour],
      c: [100_000, 101_000, 98_000],
    },
    'fixture',
    moverMs
  );
  return store;
}

describe('v3 dataset map helpers', () => {
  it('hides email-like names', () => {
    assert.equal(publicActorName('Federal Reserve'), 'Federal Reserve');
    assert.equal(publicActorName('desk@example.com'), null);
    assert.equal(publicActorName('desk＠example.com'), null);
    assert.equal(publicActorName('desk [at] example.com'), null);
    assert.equal(publicActorName('  '), null);
    assert.equal(publicActorName(null), null);
  });

  it('falls back to Unknown and never to an id or email', () => {
    assert.equal(displayActorName('Market Hound'), 'Market Hound');
    assert.equal(displayActorName('Karin'), 'Karin');
    assert.equal(displayActorName(null), UNKNOWN_DISPLAY_NAME);
    assert.equal(displayActorName('desk@example.com'), UNKNOWN_DISPLAY_NAME);
    assert.equal(displayActorName('desk＠example.com'), UNKNOWN_DISPLAY_NAME);
    assert.equal(displayActorName('  Shiny Coin  '), 'Shiny Coin');
  });

  it('returns latest verification first, with conclusion and confidence', () => {
    const checks = verificationChecksForMover('m-move', [
      {
        id: 'ver-old',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: 40,
        verified_at: '2026-12-01T12:00:00Z',
        verified_by_name: 'Market Hound',
        short_text: 'Older check',
      },
      {
        id: 'ver-new',
        id_mover: 'm-move',
        conclusion: 'confirmed',
        confidence: 90,
        verified_at: '2026-12-02T12:00:00Z',
        verified_by_name: 'Karin',
        short_text: 'Latest check',
      },
      {
        id: 'ver-mail',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: 10,
        verified_at: '2026-12-01T11:00:00Z',
        verified_by_name: 'desk@example.com',
      },
      {
        id: 'ver-staged',
        id_mover: 'm-move',
        conclusion: 'refuted',
        confidence: 10,
        verified_at: '2026-12-03T12:00:00Z',
        verified_by_name: 'Hidden desk',
        staging: 'review',
      },
      {
        id: 'ver-bad-confidence',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: 140,
        verified_at: '2026-12-01T10:00:00Z',
        verified_by_name: 'Karin',
      },
    ]);
    assert.deepEqual(
      checks.map((check) => check.id),
      ['ver-new', 'ver-old', 'ver-mail']
    );
    assert.equal(checks[0]?.verifierName, 'Karin');
    assert.equal(checks[0]?.conclusion, 'confirmed');
    assert.equal(checks[0]?.confidence, 90);
    assert.equal(checks[0]?.verifiedAt, '2026-12-02T12:00:00Z');
    assert.match(checks[0]?.displayTimeEt ?? '', /(?:EST|EDT)/);
    assert.equal(checks[2]?.verifierName, UNKNOWN_DISPLAY_NAME);
    assert.equal(JSON.stringify(checks).includes('desk@example.com'), false);
    assert.equal(JSON.stringify(checks).includes('Hidden desk'), false);
  });

  it('breaks a verified_at tie with the higher id, the same way as the store lookup', () => {
    const tiedAt = Date.parse('2026-12-02T12:00:00Z');
    assert.equal(
      compareVerificationLatest(
        { id: 'ver-b', verifiedAtMs: tiedAt },
        { id: 'ver-a', verifiedAtMs: tiedAt }
      ) < 0,
      true
    );
    const checks = verificationChecksForMover('m-tie', [
      {
        id: 'ver-a',
        id_mover: 'm-tie',
        conclusion: 'pending',
        confidence: 40,
        verified_at: '2026-12-02T12:00:00Z',
        verified_by_name: 'Market Hound',
      },
      {
        id: 'ver-b',
        id_mover: 'm-tie',
        conclusion: 'confirmed',
        confidence: 90,
        verified_at: '2026-12-02T12:00:00Z',
        verified_by_name: 'Karin',
      },
    ]);
    assert.deepEqual(
      checks.map((check) => check.id),
      ['ver-b', 'ver-a']
    );
    assert.equal(checks[0]?.conclusion, 'confirmed');
  });

  it('drops a check whose confidence is missing or outside 0 to 100', () => {
    const checks = verificationChecksForMover('m-move', [
      {
        id: 'ver-ok',
        id_mover: 'm-move',
        conclusion: 'confirmed',
        confidence: 80,
        verified_at: '2026-12-02T12:00:00Z',
        verified_by_name: 'Karin',
      },
      {
        id: 'ver-missing',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: null,
        verified_at: '2026-12-02T11:00:00Z',
        verified_by_name: 'Karin',
      },
      {
        id: 'ver-nan',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: Number.NaN,
        verified_at: '2026-12-02T10:00:00Z',
        verified_by_name: 'Karin',
      },
      {
        id: 'ver-low',
        id_mover: 'm-move',
        conclusion: 'pending',
        confidence: -1,
        verified_at: '2026-12-02T09:00:00Z',
        verified_by_name: 'Karin',
      },
    ]);
    assert.deepEqual(
      checks.map((check) => check.id),
      ['ver-ok']
    );
  });

  it('returns null BTC moves when the horizon bar is missing', () => {
    const start = Date.parse('2026-12-01T10:00:00.000Z');
    const bars = [{ tsMs: start, close: 100 }];
    assert.equal(btcMoveFromBars(bars, start, 3_600_000), null);
    assert.equal(btcMoveFromBars([], start, 3_600_000), null);
    assert.equal(
      btcMoveFromBars(
        [
          { tsMs: start, close: 100 },
          { tsMs: start + 3_600_000, close: 110 },
        ],
        start,
        3_600_000
      ),
      10
    );
  });
});

describe('v3 dataset map from fixture CSVs', () => {
  it('maps live movers, annotations, groups, and verification without private fields', async () => {
    const store = await loadFixtureStore();
    const bars = await store.getBars(
      'BTC-USD',
      '1h',
      Date.parse('2026-12-01T00:00:00.000Z'),
      Date.parse('2026-12-03T00:00:00.000Z')
    );
    const dataset = mapV3ToDataset({
      movers: await store.getPublicMovers(100),
      priceMoves: await store.getPublicPriceMoves(),
      edges: await store.getPublicEdges(),
      actors: await store.getPublicActors(),
      sources: await store.getPublicSources(),
      verified: await store.getPublicVerified(),
      eventGroups: await store.getPublicEventGroups(),
      priceBars: bars.t.map((tsMs, index) => ({ tsMs, close: bars.c[index]! })),
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });

    const ids = dataset.events.map((event) => event.id);
    assert.deepEqual(ids, ['m-move', 'm-impact', 'm-null', 'm-rumor', 'm-speech']);
    assert.equal(dataset.events.some((event) => event.id.startsWith('pm-')), false);

    const moved = dataset.events.find((event) => event.id === 'm-move')!;
    assert.equal(moved.category, 'announcement');
    assert.equal(moved.rawCategory, 'announcement');
    assert.equal(moved.severity, 'low');
    assert.equal(moved.status, 'confirmed');
    assert.equal(moved.btcPriceAtTime, 100_000);
    assert.equal(moved.btcMove1hPct, 1);
    assert.equal(moved.btcMove24hPct, -2);
    assert.deepEqual(moved.priceMoves, [
      { id: 'pm-live', ticker: 'BTC-USD', priceDeltaPct: -6.2, bounceBack: 'partial' },
    ]);
    assert.equal(moved.perceivedImpactPathway, 'ETF desks sold');
    assert.equal(moved.whoBenefits, 'short sellers');
    assert.equal(moved.isCommentary, false);
    assert.deepEqual(moved.actorSkews, [{ name: 'Federal Reserve', skew: 'negative' }]);
    assert.deepEqual(moved.entities, ['Federal Reserve']);
    assert.equal(moved.sources[0]?.url, 'https://example.com/live');
    assert.match(moved.displayTimeAedt ?? '', /AEDT/);
    assert.equal(moved.createdByName, 'Market Hound');
    assert.equal(moved.latestVerification?.verifierName, 'Market Hound');
    assert.equal(moved.latestVerification?.conclusion, 'confirmed');
    assert.equal(moved.latestVerification?.confidence, 90);
    assert.deepEqual(
      moved.verificationHistory?.map((check) => check.id),
      ['ver-new', 'ver-old']
    );
    assert.equal(moved.verificationHistory?.[1]?.conclusion, 'pending');
    assert.equal(moved.verificationHistory?.[1]?.confidence, 40);
    assert.match(moved.latestVerification?.displayTimeEt ?? '', /(?:EST|EDT)/);

    const impact = dataset.events.find((event) => event.id === 'm-impact')!;
    assert.equal(impact.category, 'filing');
    assert.equal(impact.severity, 'medium');
    assert.equal(impact.status, 'unverified');
    assert.equal(impact.createdByName, 'Market Hound');
    assert.equal(impact.latestVerification, null);
    assert.deepEqual(impact.verificationHistory, []);
    assert.equal(impact.btcMove1hPct, null);
    assert.equal(impact.btcMove24hPct, null);
    assert.equal(impact.priceMoves[0]?.priceDeltaPct, 1.4);

    const missing = dataset.events.find((event) => event.id === 'm-null')!;
    assert.equal(missing.severity, 'unknown');
    assert.equal(missing.priceMoves.length, 0);
    assert.equal(missing.btcPriceAtTime, 98_000);
    assert.equal(missing.btcMove1hPct, null);
    assert.equal(missing.btcMove24hPct, null);

    assert.equal(dataset.events.find((event) => event.id === 'm-rumor')?.category, 'Rumor');
    assert.equal(dataset.events.find((event) => event.id === 'm-rumor')?.whoBenefits, 'bond holders');
    assert.equal(dataset.events.find((event) => event.id === 'm-rumor')?.isCommentary, true);
    assert.equal(dataset.events.find((event) => event.id === 'm-impact')?.whoBenefits, '');
    assert.equal(dataset.events.find((event) => event.id === 'm-impact')?.isCommentary, false);
    assert.equal(dataset.events.find((event) => event.id === 'm-speech')?.category, 'SPEECH');
    assert.deepEqual(dataset.eventGroups, [
      {
        id: 'g-live',
        shortText: 'December macro',
        memberIds: ['m-move'],
        startAtMs: Date.parse('2026-12-01T00:00:00Z'),
        endAtMs: Date.parse('2026-12-07T00:00:00Z'),
      },
    ]);
    assert.equal(dataset.events.length, 5);
    assert.equal(dataset.edges.length, 4);
    assert.deepEqual(
      dataset.edges.map((edge) => [edge.id, edge.type]),
      [
        ['e-ahead', 'in_anticipation_of'],
        ['e-friends', 'friend_of'],
        ['e-other', 'other'],
        ['e-response', 'in_response_to'],
      ]
    );
    assert.deepEqual(
      dataset.edges.map((edge) => edge.label),
      dataset.edges.map((edge) => edge.type)
    );
    assert.equal(dataset.entityRelations.length, 2);
    assert.deepEqual(
      dataset.entityRelations.map((relation) => [relation.id, relation.type, relation.label, relation.sourceEntity, relation.targetEntity]),
      [
        ['e-ally', 'friend_of', 'friend_of', 'Federal Reserve', 'Oracle'],
        ['e-rival', 'other', 'other', 'Oracle', 'Federal Reserve'],
      ]
    );
    assert.equal(dataset.prices.length, 5);

    const serialized = JSON.stringify(dataset);
    assert.equal(serialized.includes('e-to-staged'), false);
    assert.equal(serialized.includes('e-hidden-ally'), false);
    assert.equal(serialized.includes('staging_note'), false);
    assert.equal(serialized.includes('submitter_email'), false);
    assert.equal(serialized.includes('desk@example.com'), false);
    assert.equal(serialized.includes('hold mover'), false);
    assert.equal(serialized.includes('Hidden source'), false);
    assert.equal(serialized.includes('whoBenefits'), true);
    assert.equal(serialized.includes('isCommentary'), true);
    assert.equal(serialized.includes('created_by'), false);
    assert.equal(serialized.includes('verified_by'), false);
    assert.equal(serialized.includes('act-market-hound'), false);
  });

  it('drops staged rows even when a caller passes them in', () => {
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-live',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Live',
          long_text: 'Live body',
          type: 'announcement',
          potential_impact: null,
        },
        {
          id: 'm-hidden',
          start_at: '2026-12-01T11:00:00Z',
          short_text: 'Hidden',
          long_text: 'Hidden body',
          type: 'announcement',
          staging: 'review',
          staging_note: 'secret',
          submitter_email: 'visitor@example.com',
        },
      ],
      priceMoves: [],
      edges: [],
      actors: [],
      sources: [],
      verified: [],
      eventGroups: [],
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });
    assert.deepEqual(
      dataset.events.map((event) => event.id),
      ['m-live']
    );
    assert.equal(dataset.events[0]?.severity, 'unknown');
    assert.equal(dataset.events[0]?.whoBenefits, '');
    assert.equal(dataset.events[0]?.isCommentary, false);
    assert.equal(dataset.events[0]?.createdByName, UNKNOWN_DISPLAY_NAME);
    assert.equal(JSON.stringify(dataset).includes('visitor@example.com'), false);
    assert.equal(JSON.stringify(dataset).includes('secret'), false);
  });

  it('maps creator and verifier names, and hides email-like names', () => {
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-bot',
          start_at: '2026-12-02T10:00:00Z',
          short_text: 'Bot headline',
          long_text: 'Bot body',
          type: 'announcement',
          created_by_name: 'Market Hound',
        },
        {
          id: 'm-mail',
          start_at: '2026-12-03T10:00:00Z',
          short_text: 'Mail headline',
          long_text: 'Mail body',
          type: 'announcement',
          created_by_name: 'desk@example.com',
        },
        {
          id: 'm-null',
          start_at: '2026-12-04T10:00:00Z',
          short_text: 'Null headline',
          long_text: 'Null body',
          type: 'announcement',
          created_by_name: null,
        },
      ],
      priceMoves: [],
      edges: [],
      actors: [],
      sources: [],
      verified: [
        {
          id: 'ver-bot',
          id_mover: 'm-bot',
          conclusion: 'confirmed',
          confidence: 88,
          verified_at: '2026-12-02T15:00:00Z',
          verified_by_name: 'Shiny Coin',
          short_text: 'Bot check',
        },
        {
          id: 'ver-mail',
          id_mover: 'm-mail',
          conclusion: 'pending',
          confidence: 20,
          verified_at: '2026-12-03T15:00:00Z',
          verified_by_name: null,
        },
      ],
      eventGroups: [],
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });
    const bot = dataset.events.find((event) => event.id === 'm-bot')!;
    const mail = dataset.events.find((event) => event.id === 'm-mail')!;
    const missing = dataset.events.find((event) => event.id === 'm-null')!;
    assert.equal(bot.createdByName, 'Market Hound');
    assert.equal(bot.latestVerification?.verifierName, 'Shiny Coin');
    assert.equal(bot.latestVerification?.conclusion, 'confirmed');
    assert.equal(bot.latestVerification?.confidence, 88);
    assert.equal(mail.createdByName, UNKNOWN_DISPLAY_NAME);
    assert.equal(mail.latestVerification?.verifierName, UNKNOWN_DISPLAY_NAME);
    assert.equal(missing.createdByName, UNKNOWN_DISPLAY_NAME);
    const serialized = JSON.stringify(dataset);
    assert.equal(serialized.includes('desk@example.com'), false);
    assert.equal(serialized.includes('act-'), false);
  });

  it('keeps severity on potential_impact when a large linked move is present', () => {
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-low',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Low impact drop',
          long_text: 'A large drop with low impact',
          type: 'filing',
          potential_impact: 'low',
          perceived_impact_pathway: 'ETF desks sold',
        },
      ],
      priceMoves: [{ id: 'pm-big', ticker: 'BTC-USD', price_delta_pct: -8.5, bounce_back: 'yes' }],
      edges: [
        {
          id: 'e-big',
          from_id: 'pm-big',
          from_type: 'price_move',
          to_id: 'm-low',
          to_type: 'mover',
          type: 'triggered_by',
        },
        {
          id: 'e-skew',
          from_id: 'm-low',
          from_type: 'mover',
          to_id: 'act-fed',
          to_type: 'actor',
          type: 'involves',
          skew: 'negative',
        },
      ],
      actors: [{ id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator' }],
      sources: [],
      verified: [
        {
          id: 'ver-a',
          id_mover: 'm-low',
          conclusion: 'pending',
          confidence: 40,
          verified_at: '2026-12-01T12:00:00Z',
        },
        {
          id: 'ver-b',
          id_mover: 'm-low',
          conclusion: 'inconclusive',
          confidence: 55,
          verified_at: '2026-12-01T12:00:00Z',
        },
        {
          id: 'ver-bad',
          id_mover: 'm-low',
          conclusion: 'maybe',
          confidence: 10,
          verified_at: 'not-a-time',
        },
      ],
      eventGroups: [{ id: 'g-week', short_text: 'Macro week' }],
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });
    const event = dataset.events[0]!;
    assert.equal(event.severity, 'low');
    assert.equal(event.category, 'filing');
    assert.equal(event.status, 'inconclusive');
    assert.equal(event.perceivedImpactPathway, 'ETF desks sold');
    assert.deepEqual(event.actorSkews, [{ name: 'Federal Reserve', skew: 'negative' }]);
    assert.equal(event.priceMoves[0]?.priceDeltaPct, -8.5);
    assert.equal(event.btcMove1hPct, null);
    assert.equal(event.btcMove24hPct, null);
  });

  it('keeps live mover-to-mover causal edges and drops dangling ones', () => {
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-a',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Cause',
          long_text: 'Cause body',
          type: 'announcement',
          potential_impact: 'high',
        },
        {
          id: 'm-b',
          start_at: 'not-a-time',
          short_text: 'Bad clock',
          long_text: 'Dropped',
          type: 'announcement',
        },
        {
          id: 'm-c',
          start_at: '2026-12-02T10:00:00Z',
          short_text: 'Effect',
          long_text: 'Effect body',
          type: 'filing',
          potential_impact: 'medium',
        },
      ],
      priceMoves: [],
      edges: [
        {
          id: 'e-cause',
          from_id: 'm-c',
          from_type: 'mover',
          to_id: 'm-a',
          to_type: 'mover',
          type: 'in_response_to',
        },
        {
          id: 'e-ahead',
          from_id: 'm-a',
          from_type: 'mover',
          to_id: 'm-c',
          to_type: 'mover',
          type: 'in_anticipation_of',
        },
        {
          id: 'e-missing',
          from_id: 'm-a',
          from_type: 'mover',
          to_id: 'm-gone',
          to_type: 'mover',
          type: 'in_response_to',
        },
      ],
      actors: [],
      sources: [],
      verified: [],
      eventGroups: [],
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });
    assert.deepEqual(
      dataset.events.map((event) => event.id),
      ['m-a', 'm-c']
    );
    assert.deepEqual(
      dataset.edges.map((edge) => [edge.id, edge.type]),
      [
        ['e-cause', 'in_response_to'],
        ['e-ahead', 'in_anticipation_of'],
      ]
    );
  });

  it('counts live mover edges, actor relations, and price points, and hides a staged end', () => {
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-a',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Cause',
          long_text: 'Cause body',
          type: 'announcement',
          potential_impact: 'high',
        },
        {
          id: 'm-c',
          start_at: '2026-12-02T10:00:00Z',
          short_text: 'Effect',
          long_text: 'Effect body',
          type: 'filing',
          potential_impact: 'medium',
        },
        {
          id: 'm-staged',
          start_at: '2026-12-03T10:00:00Z',
          short_text: 'Hidden',
          long_text: 'Hidden body',
          type: 'announcement',
          staging: 'review',
        },
      ],
      priceMoves: [],
      edges: [
        { id: 'e-cause', from_id: 'm-c', from_type: 'mover', to_id: 'm-a', to_type: 'mover', type: 'in_response_to' },
        { id: 'e-ahead', from_id: 'm-a', from_type: 'mover', to_id: 'm-c', to_type: 'mover', type: 'in_anticipation_of' },
        { id: 'e-friends', from_id: 'm-a', from_type: 'mover', to_id: 'm-c', to_type: 'mover', type: 'friend_of' },
        { id: 'e-other', from_id: 'm-a', from_type: 'mover', to_id: 'm-c', to_type: 'mover', type: 'other' },
        { id: 'e-gone', from_id: 'm-a', from_type: 'mover', to_id: 'm-missing', to_type: 'mover', type: 'in_response_to' },
        { id: 'e-staged-end', from_id: 'm-a', from_type: 'mover', to_id: 'm-staged', to_type: 'mover', type: 'in_response_to' },
        { id: 'e-staged-edge', from_id: 'm-a', from_type: 'mover', to_id: 'm-c', to_type: 'mover', type: 'motivated_by', staging: 'review' },
        { id: 'e-ally', from_id: 'act-a', from_type: 'actor', to_id: 'act-b', to_type: 'actor', type: 'friend_of' },
        { id: 'e-motive', from_id: 'act-b', from_type: 'actor', to_id: 'act-a', to_type: 'actor', type: 'motivated_by' },
        { id: 'e-rival', from_id: 'act-a', from_type: 'actor', to_id: 'act-c', to_type: 'actor', type: 'other', skew: 'negative' },
        { id: 'e-hidden-actor', from_id: 'act-a', from_type: 'actor', to_id: 'act-hidden', to_type: 'actor', type: 'friend_of' },
        { id: 'e-involves', from_id: 'm-a', from_type: 'mover', to_id: 'act-a', to_type: 'actor', type: 'involves', skew: 'negative' },
        { id: 'e-actor-mover', from_id: 'act-b', from_type: 'actor', to_id: 'm-c', to_type: 'mover', type: 'in_response_to' },
      ],
      actors: [
        { id: 'act-a', name: 'Federal Reserve', entity_type: 'regulator' },
        { id: 'act-b', name: 'Oracle', entity_type: 'organisation' },
        { id: 'act-c', name: 'Coinbase', entity_type: 'organisation' },
        { id: 'act-hidden', name: 'Hidden desk', entity_type: 'organisation', staging: 'review' },
      ],
      sources: [],
      verified: [],
      eventGroups: [],
      priceBars: [{ tsMs: Date.parse('2026-12-01T10:00:00Z'), close: 100_000 }],
      nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
    });

    assert.equal(dataset.events.length, 2);
    assert.equal(dataset.edges.length, 4);
    assert.deepEqual(
      dataset.edges.map((edge) => [edge.id, edge.type]),
      [
        ['e-cause', 'in_response_to'],
        ['e-ahead', 'in_anticipation_of'],
        ['e-friends', 'friend_of'],
        ['e-other', 'other'],
      ]
    );
    assert.deepEqual(
      dataset.edges.map((edge) => edge.label),
      ['in_response_to', 'in_anticipation_of', 'friend_of', 'other']
    );
    assert.equal(dataset.entityRelations.length, 3);
    assert.deepEqual(
      dataset.entityRelations.map((relation) => [relation.id, relation.type, relation.label, relation.sourceEntity, relation.targetEntity]),
      [
        ['e-ally', 'friend_of', 'friend_of', 'Federal Reserve', 'Oracle'],
        ['e-motive', 'motivated_by', 'motivated_by', 'Oracle', 'Federal Reserve'],
        ['e-rival', 'other', 'other', 'Federal Reserve', 'Coinbase'],
      ]
    );
    assert.equal(dataset.prices.length, 2);
    assert.deepEqual(dataset.events[0]?.entities, ['Federal Reserve']);
    assert.deepEqual(dataset.events[1]?.entities, ['Oracle']);
    assert.equal(JSON.stringify(dataset).includes('Hidden desk'), false);
    assert.equal(JSON.stringify(dataset).includes('m-staged'), false);
    assert.equal(JSON.stringify(dataset).includes('e-gone'), false);
  });

  it('truncates long_text at a word boundary when short_text is missing', () => {
    const long =
      'Desk note inside the default chart window covering the latest Coinbase session and the next scheduled catalyst';
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-missing-short',
          start_at: '2026-12-01T10:00:00Z',
          short_text: '   ',
          long_text: long,
          type: 'announcement',
        },
      ],
      priceMoves: [],
      edges: [],
      actors: [],
      sources: [],
      verified: [],
      eventGroups: [],
      priceBars: [],
      nowMs: Date.parse('2026-12-02T00:00:00Z'),
    });
    const title = dataset.events[0]?.title ?? '';
    assert.equal(title.endsWith('…'), true);
    assert.equal(long.startsWith(title.slice(0, -1)), true);
    assert.equal(dataset.events[0]?.summary, long);
  });
});

describe('forecast display and per-citation source labels', () => {
  it('covers future, past verified, past unverified, and non-forecast copy', () => {
    const nowMs = Date.parse('2026-12-20T00:00:00Z');
    assert.deepEqual(
      forecastDisplayCopy({
        isForecast: true,
        startMs: Date.parse('2026-12-21T00:00:00Z'),
        nowMs,
        moverShort: 'SCHEDULED: Oracle earnings',
        moverLong: 'SCHEDULED: Oracle reports',
        hasVerified: false,
      }),
      { title: 'SCHEDULED: Oracle earnings', summary: 'SCHEDULED: Oracle reports' }
    );
    assert.deepEqual(
      forecastDisplayCopy({
        isForecast: true,
        startMs: Date.parse('2026-12-18T00:00:00Z'),
        nowMs,
        moverShort: 'SCHEDULED: Oracle earnings',
        moverLong: 'SCHEDULED: Oracle reports',
        verifiedShort: 'Oracle beat estimates',
        verifiedLong: 'Oracle reported higher cloud revenue.',
        hasVerified: true,
      }),
      { title: 'Oracle beat estimates', summary: 'Oracle reported higher cloud revenue.' }
    );
    assert.deepEqual(
      forecastDisplayCopy({
        isForecast: true,
        startMs: Date.parse('2026-12-18T00:00:00Z'),
        nowMs,
        moverShort: 'SCHEDULED: Micron earnings',
        moverLong: 'SCHEDULED: Micron reports',
        hasVerified: false,
      }),
      { title: OUTCOME_PENDING_TEXT, summary: OUTCOME_PENDING_TEXT }
    );
    assert.deepEqual(
      forecastDisplayCopy({
        isForecast: false,
        startMs: Date.parse('2026-12-18T00:00:00Z'),
        nowMs,
        moverShort: 'Fed holds rates',
        moverLong: 'The Fed held rates steady.',
        verifiedShort: 'Confirmed hold',
        verifiedLong: 'The hold was confirmed.',
        hasVerified: true,
      }),
      { title: 'Fed holds rates', summary: 'The Fed held rates steady.' }
    );
  });

  it('maps forecast rows onto the dataset with verified outcome text', () => {
    const nowMs = Date.parse('2026-12-20T12:00:00Z');
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-future',
          start_at: '2026-12-22T10:00:00Z',
          short_text: 'SCHEDULED: Future print',
          long_text: 'SCHEDULED: Future print details',
          type: 'data_release',
          is_forecast: true,
        },
        {
          id: 'm-oracle',
          start_at: '2026-12-18T10:00:00Z',
          short_text: 'SCHEDULED: Oracle earnings',
          long_text: 'SCHEDULED: Oracle reports',
          type: 'data_release',
          is_forecast: true,
        },
        {
          id: 'm-micron',
          start_at: '2026-12-18T11:00:00Z',
          short_text: 'SCHEDULED: Micron earnings',
          long_text: 'SCHEDULED: Micron reports',
          type: 'data_release',
          is_forecast: true,
        },
        {
          id: 'm-plain',
          start_at: '2026-12-18T09:00:00Z',
          short_text: 'Plain mover',
          long_text: 'Plain mover details',
          type: 'announcement',
          is_forecast: false,
        },
      ],
      priceMoves: [],
      edges: [],
      actors: [],
      sources: [],
      verified: [
        {
          id: 'ver-oracle',
          id_mover: 'm-oracle',
          conclusion: 'confirmed',
          confidence: 90,
          verified_at: '2026-12-18T16:00:00Z',
          verified_by_name: 'Market Hound',
          short_text: 'Oracle beat estimates',
          long_text: 'Oracle reported higher cloud revenue.',
        },
        {
          id: 'ver-plain',
          id_mover: 'm-plain',
          conclusion: 'confirmed',
          confidence: 80,
          verified_at: '2026-12-18T16:00:00Z',
          verified_by_name: 'Market Hound',
          short_text: 'Plain confirmed',
          long_text: 'Plain confirmed details',
        },
      ],
      eventGroups: [],
      priceBars: [],
      nowMs,
    });
    const future = dataset.events.find((event) => event.id === 'm-future')!;
    const oracle = dataset.events.find((event) => event.id === 'm-oracle')!;
    const micron = dataset.events.find((event) => event.id === 'm-micron')!;
    const plain = dataset.events.find((event) => event.id === 'm-plain')!;
    assert.equal(future.isForecast, true);
    assert.equal(future.title, 'SCHEDULED: Future print');
    assert.equal(future.summary, 'SCHEDULED: Future print details');
    assert.equal(oracle.isForecast, true);
    assert.equal(oracle.title, 'Oracle beat estimates');
    assert.equal(oracle.summary, 'Oracle reported higher cloud revenue.');
    assert.equal(micron.isForecast, true);
    assert.equal(micron.title, OUTCOME_PENDING_TEXT);
    assert.equal(micron.summary, OUTCOME_PENDING_TEXT);
    assert.equal(plain.isForecast, false);
    assert.equal(plain.title, 'Plain mover');
    assert.equal(plain.summary, 'Plain mover details');
    assert.equal(showsExpectedBadge(future.isForecast, future.timestampMs, nowMs), true);
    assert.equal(showsExpectedBadge(oracle.isForecast, oracle.timestampMs, nowMs), false);
    assert.equal(showsExpectedBadge(micron.isForecast, micron.timestampMs, nowMs), false);
    assert.equal(showsExpectedBadge(plain.isForecast, plain.timestampMs, nowMs), false);
    assert.equal(showsExpectedBadge(true, nowMs, nowMs), false);
    assert.equal(showsExpectedBadge(true, Number.NaN, nowMs), false);
  });

  it('uses each event citation title and falls back to the URL-shared label', () => {
    assert.equal(
      citationSourceLabel('Farside BTC ETF flow', {
        title: 'Other event label',
        publisher: 'farside.co.uk',
        url: 'https://farside.co.uk/btc',
      }),
      'Farside BTC ETF flow'
    );
    assert.equal(
      citationSourceLabel('  ', {
        title: 'Coinbase BTC candles',
        publisher: 'exchange.coinbase.com',
        url: 'https://api.exchange.coinbase.com',
      }),
      'Coinbase BTC candles'
    );
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-farside',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'ETF outflow',
          long_text: 'Spot BTC ETFs saw an outflow.',
          type: 'announcement',
        },
        {
          id: 'm-candles',
          start_at: '2026-12-02T10:00:00Z',
          short_text: 'Candle print',
          long_text: 'Coinbase printed a new hourly candle.',
          type: 'announcement',
        },
        {
          id: 'm-fallback',
          start_at: '2026-12-03T10:00:00Z',
          short_text: 'Fallback citation',
          long_text: 'This citation has no own title.',
          type: 'announcement',
        },
      ],
      priceMoves: [],
      edges: [
        {
          id: 'cite-src-213',
          from_id: 'm-farside',
          from_type: 'mover',
          to_id: 'src-213',
          to_type: 'source',
          type: 'cites',
          context_title: 'Farside BTC ETF flow',
        },
        {
          id: 'cite-src-362',
          from_id: 'm-candles',
          from_type: 'mover',
          to_id: 'src-213',
          to_type: 'source',
          type: 'cites',
          context_title: 'Coinbase BTC candles',
        },
        {
          id: 'cite-src-446',
          from_id: 'm-fallback',
          from_type: 'mover',
          to_id: 'src-213',
          to_type: 'source',
          type: 'cites',
          context_title: null,
        },
      ],
      actors: [],
      sources: [
        {
          id: 'src-213',
          url: 'https://farside.co.uk/btc',
          title: 'Lowest-id shared label',
          publisher: 'farside.co.uk',
        },
      ],
      verified: [],
      eventGroups: [],
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00Z'),
    });
    assert.equal(dataset.events.find((event) => event.id === 'm-farside')?.sources[0]?.title, 'Farside BTC ETF flow');
    assert.equal(dataset.events.find((event) => event.id === 'm-candles')?.sources[0]?.title, 'Coinbase BTC candles');
    assert.equal(dataset.events.find((event) => event.id === 'm-fallback')?.sources[0]?.title, 'Lowest-id shared label');
  });

  it('loads shared URLs through the v3 store and keeps each event citation label', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    instances.push(instance);
    const setup = await instance.connect();
    await applyV3Schema(setup);
    const loaded = await loadV3Sheet(setup, {
      tabs: {
        actors: 'id,name,entity_type,created_by,staging,staging_note\nact-fed,Federal Reserve,regulator,Market Hound,,',
        movers: [
          'id,start_at,short_text,long_text,type,is_forecast,created_by,staging,staging_note',
          'm-farside,2026-12-01T10:00:00Z,ETF outflow,Spot BTC ETFs saw an outflow.,announcement,false,Market Hound,,',
          'm-candles,2026-12-02T10:00:00Z,Candle print,Coinbase printed a new hourly candle.,announcement,false,Market Hound,,',
        ].join('\n'),
        sources: [
          'id,target_id,target_type,url,source_type,title,published_at,created_by,staging,staging_note',
          'src-213,m-farside,mover,https://farside.co.uk/btc,data_feed,Farside BTC ETF flow,2026-12-01T10:00:00Z,Market Hound,,',
          'src-362,m-candles,mover,https://farside.co.uk/btc,data_feed,Coinbase BTC candles,2026-12-02T10:00:00Z,Market Hound,,',
        ].join('\n'),
      },
    });
    setup.closeSync();
    assert.equal(loaded.success, true, loaded.errors.map((error) => error.message).join(' | '));
    const store = new DuckDbStore(memoryConfig, {
      createInstance: async () => instance as unknown as InstanceLike,
      warn: () => undefined,
    });
    stores.push(store);
    assert.equal(await store.ready(), true);
    const dataset = mapV3ToDataset({
      movers: await store.getAllPublicMovers(),
      priceMoves: await store.getPublicPriceMoves(),
      edges: await store.getPublicEdges(),
      actors: await store.getPublicActors(),
      sources: await store.getPublicSources(),
      verified: await store.getPublicVerified(),
      eventGroups: await store.getPublicEventGroups(),
      priceBars: [],
      nowMs: Date.parse('2026-12-10T00:00:00Z'),
    });
    assert.equal(dataset.events.find((event) => event.id === 'm-farside')?.sources[0]?.title, 'Farside BTC ETF flow');
    assert.equal(dataset.events.find((event) => event.id === 'm-candles')?.sources[0]?.title, 'Coinbase BTC candles');
    const sources = await store.getPublicSources();
    assert.equal(sources.length, 2);
    assert.deepEqual(
      sources.map((row) => [row.id, row.title]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ['src-213', 'Farside BTC ETF flow'],
        ['src-362', 'Coinbase BTC candles'],
      ]
    );
  });
});
