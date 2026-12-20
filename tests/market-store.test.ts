import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import * as XLSX from 'xlsx';
import type { MarketEventNode, RelationType } from '../src/types/market-graph.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-store-'));
const dataFile = path.join(tempDir, 'market_graph.json');
const cacheFile = path.join(tempDir, 'btc_candles_cache.json');
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = dataFile;
process.env.BTC_CANDLES_CACHE_FILE = cacheFile;

const sentinel: MarketEventNode = {
  id: 'sentinel-kept',
  kind: 'event',
  title: 'Sentinel kept across boot',
  shortLabel: 'Sentinel kept',
  date: '2026-12-01',
  timestampMs: Date.UTC(2026, 11, 1, 15),
  displayTimeUtc: '2026-12-01 15:00 UTC',
  displayTimeAedt: '2026-12-02 02:00 AEDT',
  displayTimeEt: '2026-12-01 10:00 ET',
  status: 'occurred',
  confidence: 'fact',
  category: 'hack',
  rawCategory: 'hack',
  impactDirection: 'negative',
  severity: 'high',
  btcPriceAtTime: 50000,
  btcMove1hPct: -1.5,
  btcMove24hPct: -4.25,
  actorRaw: 'Binance',
  summary: 'Sentinel kept across boot',
  perceivedImpactPathway: '',
  actorSkews: [],
  priceMoves: [],
  entities: ['Binance'],
  sources: [],
  addedBy: 'user',
  createdAt: '2026-12-01T00:00:00.000Z',
};

fs.writeFileSync(
  dataFile,
  JSON.stringify({
    version: 17,
    updatedAt: '2026-12-01T00:00:00.000Z',
    events: [sentinel],
    edges: [
      { id: 'dangling', source: 'sentinel-kept', target: 'missing-event', type: 'preceded', label: 'nope', strength: 1 },
    ],
    entityProfiles: [],
    entityRelations: [],
    prices: [{ date: '2026-12-01', timestampMs: sentinel.timestampMs, btc: 50000, eventId: sentinel.id }],
    sync: {
      sourceName: 'kept-file',
      feedUrl: null,
      autoRefreshMinutes: 60,
      lastSyncedAt: null,
      lastSyncStatus: 'idle',
    },
  })
);

const { marketGraphStore } = await import('../server/market-graph-store.js');
const { mergeRealCandlesWithSheetPrices } = await import('../server/btc-price-feed.js');
const booted = marketGraphStore.getDataset();

function csv(rows: string[]): string {
  return [
    'Event,Date/Time (UTC),Category,Actor / player,BTC Price,BTC move after 1h,BTC move after 24h,Confidence',
    ...rows,
  ].join('\n');
}

describe('store boot', () => {
  it('keeps a current-schema file and drops edges whose endpoints are gone', () => {
    assert.equal(booted.sync.sourceName, 'kept-file');
    assert.equal(booted.events.length, 1);
    assert.equal(booted.events[0]?.id, 'sentinel-kept');
    assert.equal(booted.events[0]?.btcMove24hPct, -4.25);
    assert.equal(booted.edges.length, 0);
    assert.ok(booted.version >= 17);
    assert.equal('whoBenefits' in (booted.events[0] ?? {}), false);
    assert.equal('isCommentary' in (booted.events[0] ?? {}), false);
  });
});

describe('market graph mutations', () => {
  beforeEach(() => {
    marketGraphStore.resetToSeed();
  });

  it('adds, updates, and deletes events without duplicating their price points', () => {
    const seed = marketGraphStore.getDataset();
    const anchor = seed.events[0]!;
    const versionBefore = seed.version;
    const { event, dataset } = marketGraphStore.addEvent(
      {
        id: 'evt-unit-price',
        title: 'Desk added catalyst',
        date: '2026-12-12',
        btcPriceAtTime: '$42,000.4' as unknown as number,
        btcMove1hPct: '-1.25%' as unknown as number,
        btcMove24hPct: 0,
        severity: 0 as unknown as MarketEventNode['severity'],
        entities: [' Federal Reserve ', ''],
        summary: 'Desk added catalyst',
      },
      [
        { targetEventId: anchor.id, direction: 'incoming', type: 'triggered', label: 'After the anchor' },
        { targetEventId: anchor.id, direction: 'outgoing', type: 'not-a-type' as RelationType, label: '' },
        { targetEventId: 'missing-event', direction: 'outgoing', type: 'preceded', label: 'dangling' },
        { targetEventId: 'evt-unit-price', direction: 'outgoing', type: 'preceded', label: 'self' },
      ]
    );

    assert.equal(event.impactDirection, 'mixed');
    assert.equal(event.severity, 'unknown');
    assert.equal(event.btcPriceAtTime, 42000.4);
    assert.equal(event.btcMove1hPct, -1.25);
    assert.deepEqual(event.entities, ['Federal Reserve']);
    assert.ok(dataset.version > versionBefore);
    assert.equal(dataset.prices.filter((point) => point.eventId === event.id).length, 1);
    const incoming = dataset.edges.find((edge) => edge.target === event.id && edge.source === anchor.id);
    assert.equal(incoming?.type, 'triggered');
    const outgoing = dataset.edges.find((edge) => edge.source === event.id && edge.type === 'preceded');
    assert.equal(outgoing?.target, anchor.id);
    assert.equal(outgoing?.label, 'Connected market sequence');
    assert.equal(dataset.edges.some((edge) => edge.target === 'missing-event' || edge.source === 'missing-event'), false);

    const updated = marketGraphStore.addEvent({
      id: event.id,
      title: 'Desk added catalyst',
      date: '2026-12-12',
      btcPriceAtTime: 43000,
      btcMove24hPct: 2.5,
      impactDirection: 'negative',
    });
    assert.equal(updated.event.impactDirection, 'negative');
    assert.equal(updated.event.btcMove24hPct, 2.5);
    assert.equal(updated.dataset.prices.filter((point) => point.eventId === event.id).length, 1);
    assert.equal(updated.dataset.prices.find((point) => point.eventId === event.id)?.btc, 43000);

    const positive = marketGraphStore.addEvent({
      title: 'Positive print',
      date: '2026-12-13',
      btcMove24hPct: 1.5,
      btcPriceAtTime: 500,
      severity: 99 as unknown as MarketEventNode['severity'],
    });
    assert.equal(positive.event.impactDirection, 'positive');
    assert.equal(positive.event.severity, 'high');
    assert.equal(positive.event.displayTimeEt, 'Sun 13 Dec 2026 07:00 EST');

    const summer = marketGraphStore.addEvent({
      title: 'Summer clock',
      date: '2026-07-15',
      timestampMs: Date.UTC(2026, 6, 15, 16),
    });
    assert.equal(summer.event.displayTimeEt, 'Wed 15 Jul 2026 12:00 EDT');

    const badClock = marketGraphStore.addEvent({
      title: 'Out of range clock',
      date: '2026-12-13',
      timestampMs: 1e20,
    });
    assert.equal(badClock.event.timestampMs, Date.UTC(2026, 11, 13, 12));
    assert.equal(badClock.event.displayTimeEt, 'Sun 13 Dec 2026 07:00 EST');
    const nanClock = marketGraphStore.addEvent({
      title: 'NaN clock',
      date: '2026-12-13',
      timestampMs: Number.NaN,
    });
    assert.equal(nanClock.event.timestampMs, Date.UTC(2026, 11, 13, 12));
    assert.equal(positive.dataset.prices.some((point) => point.eventId === positive.event.id), false);

    const removed = marketGraphStore.deleteEvent(event.id);
    assert.equal(removed.events.some((item) => item.id === event.id), false);
    assert.equal(removed.edges.some((edge) => edge.source === event.id || edge.target === event.id), false);
    assert.equal(removed.prices.some((point) => point.eventId === event.id), false);
    assert.equal(marketGraphStore.deleteEvent('missing-event').events.length, removed.events.length);
  });

  it('rejects bad edges and keeps a single copy of a repeated relationship', () => {
    const [left, right] = marketGraphStore.getDataset().events;
    assert.ok(left && right);
    const version = marketGraphStore.getDataset().version;
    assert.throws(() => marketGraphStore.addEdge({ source: left.id, target: left.id, type: 'triggered', label: 'self' }), /distinct/);
    assert.throws(() => marketGraphStore.addEdge({ source: left.id, target: 'missing', type: 'triggered', label: 'nope' }), /existing/);
    assert.equal(marketGraphStore.getDataset().version, version);

    const once = marketGraphStore.addEdge({ source: left.id, target: right.id, type: 'amplified', label: 'Shared shock', strength: 3, notes: 'desk' });
    const twice = marketGraphStore.addEdge({ source: left.id, target: right.id, type: 'amplified', label: 'Shared shock' });
    const copies = twice.edges.filter((edge) => edge.source === left.id && edge.target === right.id && edge.type === 'amplified');
    assert.equal(copies.length, 1);
    assert.equal(once.edges.some((edge) => edge.notes === 'desk'), true);

    const without = marketGraphStore.deleteEdge(copies[0]!.id);
    assert.equal(without.edges.some((edge) => edge.id === copies[0]!.id), false);
  });

  it('adds entity relations once per type and creates missing profiles', () => {
    assert.throws(() => marketGraphStore.addEntityRelation({ sourceEntity: 'Nvidia', targetEntity: ' nvidia ', type: 'affiliated_with', label: 'self' }), /distinct/);
    const first = marketGraphStore.addEntityRelation({
      sourceEntity: 'Ada Analyst',
      targetEntity: 'Example Desk',
      type: 'affiliated_with',
      label: 'Covers the desk',
      sourceType: 'person',
      targetType: 'organisation',
    });
    const duplicate = marketGraphStore.addEntityRelation({
      sourceEntity: 'ada analyst',
      targetEntity: 'Example Desk',
      type: 'affiliated_with',
      label: 'again',
    });
    const otherType = marketGraphStore.addEntityRelation({
      sourceEntity: 'Ada Analyst',
      targetEntity: 'Example Desk',
      type: 'not-real' as 'acquaintance_of',
      label: '',
    });
    const pair = (dataset: { entityRelations: { id: string; sourceEntity: string; targetEntity: string; type: string; label: string }[] }) =>
      dataset.entityRelations.filter((relation) => relation.sourceEntity.toLowerCase() === 'ada analyst');
    assert.equal(pair(duplicate).filter((relation) => relation.type === 'affiliated_with').length, 1);
    assert.equal(pair(otherType).some((relation) => relation.type === 'acquaintance_of' && relation.label === 'Connected network entity'), true);
    assert.ok(first.entityProfiles.some((profile) => profile.name === 'Ada Analyst' && profile.entityType === 'person'));

    const created = pair(otherType).find((relation) => relation.type === 'acquaintance_of');
    const removed = marketGraphStore.deleteEntityRelation(created!.id);
    assert.equal(pair(removed).some((relation) => relation.type === 'acquaintance_of'), false);
  });

  it('dedupes CSV and XLSX imports on merge and replaces the dataset when asked', () => {
    const longA = 'Alpha catalyst sentence that runs long enough to truncate HERE extra one';
    const longB = 'Alpha catalyst sentence that runs long enough to truncate HERE extra two';
    const merged = marketGraphStore.importFromBuffer(
      'feed.csv',
      csv([
        `"${longA}",Fri 11 Dec 2026 15:00,hack,Binance,61000,-1.25%,-4.50%,Fact`,
        `"${longB}",Fri 11 Dec 2026 15:00,stocks,Nvidia,62000,+0.50%,+1.25%,Reported`,
        'Distinct catalyst,Sat 12 Dec 2026 15:00,etf,BlackRock,63000,-0.25%,-2.00%,Fact',
      ]),
      false,
      'merge'
    );
    const sameSlot = merged.dataset.events.filter((event) => event.date === '2026-12-11' && event.summary.startsWith('Alpha catalyst'));
    assert.equal(sameSlot.length, 1);
    assert.equal(sameSlot[0]?.summary, longB);
    assert.equal(sameSlot[0]?.btcMove1hPct, 0.5);
    assert.ok(merged.dataset.events.some((event) => event.summary === 'Distinct catalyst'));
    assert.ok(merged.dataset.events.length > 3);

    const sheet = XLSX.utils.aoa_to_sheet([
      ['Event', 'Date/Time (UTC)', 'Category', 'BTC Price', 'BTC move after 1h', 'BTC move after 24h'],
      ['Replace workbook row', 'Sun 13 Dec 2026 12:00', 'hack', 41000, -0.02, -0.05],
    ]);
    sheet['E2']!.z = '0.00%';
    sheet['F2']!.z = '0.00%';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Events');
    const replaced = marketGraphStore.importFromBuffer(
      'replace.xlsx',
      Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer).toString('base64'),
      true,
      'replace'
    );
    assert.equal(replaced.dataset.events.length, 1);
    assert.equal(replaced.dataset.events[0]?.summary, 'Replace workbook row');
    assert.equal(replaced.dataset.events[0]?.btcMove1hPct, -2);
    assert.equal(replaced.dataset.events[0]?.btcMove24hPct, -5);
    assert.equal(replaced.dataset.entityRelations.length, 0);
    assert.equal(replaced.dataset.sync.sourceName, 'replace.xlsx');

    const restored = marketGraphStore.resetToSeed();
    assert.ok(restored.events.length > 150);
    assert.ok(restored.entityRelations.length > 10);
  });

  it('preserves structured JSON moves and keeps both relation types between one pair', () => {
    const anchor = marketGraphStore.getDataset().events[0]!;
    const payload = {
      events: [
        {
          id: 'evt-structured',
          kind: 'event',
          title: 'Structured import keeps the 24h move',
          date: '2026-12-06',
          timestampMs: Date.UTC(2026, 11, 6, 18),
          status: 'occurred',
          confidence: 'fact',
          category: 'hack',
          impactDirection: 'negative',
          severity: 9,
          btcPriceAtTime: 41679,
          btcMove1hPct: -3.2,
          btcMove24hPct: -12.5,
          actorRaw: 'Binance',
          summary: 'Structured import keeps the 24h move',
          entities: ['Binance'],
          sources: [{ title: 'Desk' }],
          addedBy: 'import',
          createdAt: '2026-12-06T00:00:00.000Z',
        },
      ],
      edges: [
        { id: 'edge-structured', source: 'evt-structured', target: anchor.id, type: 'triggered', label: 'Linked', strength: 3 },
        { id: 'edge-dangling', source: 'evt-structured', target: 'missing-event', type: 'preceded', label: 'Drop me', strength: 1 },
        { source: 'evt-structured', target: anchor.id, type: 'amplified', label: 'No id A' },
        { source: 'evt-structured', target: anchor.id, type: 'mitigated', label: 'No id B' },
      ],
      prices: [
        { date: '2026-12-06', timestampMs: Date.UTC(2026, 11, 6, 18), btc: 41000, eventId: 'evt-structured' },
        { date: '2026-12-06', timestampMs: Date.UTC(2026, 11, 6, 18), btc: 41679, eventId: 'evt-structured' },
        { date: '2026-12-06', timestampMs: Date.UTC(2026, 11, 6, 19), btc: 20 },
      ],
      entityRelations: [
        { id: 'er-a', sourceEntity: 'Ada Analyst', targetEntity: 'Binance', type: 'affiliated_with', label: 'Covers' },
        { id: 'er-b', sourceEntity: 'Ada Analyst', targetEntity: 'Binance', type: 'competes_with', label: 'Also competes' },
        { sourceEntity: 'Ada Analyst', targetEntity: 'Ada Analyst', type: 'affiliated_with', label: 'self' },
        { sourceEntity: 'Coinbase', targetEntity: 'Binance', type: 'collaborates_with', label: 'One' },
        { sourceEntity: 'Coinbase', targetEntity: 'Binance', type: 'competes_with', label: 'Two' },
      ],
    };
    const imported = marketGraphStore.importFromBuffer('graph.json', JSON.stringify(payload), false, 'merge');
    const saved = imported.dataset.events.find((event) => event.id === 'evt-structured');
    assert.ok(saved);
    assert.equal(saved.btcMove24hPct, -12.5);
    assert.equal(saved.btcMove1hPct, -3.2);
    assert.equal(saved.severity, 'high');
    assert.equal(saved.displayTimeEt, 'Sun 6 Dec 2026 13:00 EST');
    assert.equal(imported.addedEdges, 3);
    assert.ok(imported.dataset.edges.some((edge) => edge.id === 'edge-structured'));
    assert.equal(imported.dataset.edges.some((edge) => edge.id === 'edge-dangling'), false);
    const generatedEdges = imported.dataset.edges.filter((edge) => edge.id.startsWith('edge-imp-') && edge.source === 'evt-structured');
    assert.deepEqual(
      generatedEdges.map((edge) => edge.id).sort(),
      generatedEdges.map((edge) => `edge-imp-${edge.source}-${edge.target}-${edge.type}`).sort()
    );
    assert.equal(new Set(generatedEdges.map((edge) => edge.id)).size, 2);
    assert.equal(imported.dataset.prices.find((point) => point.timestampMs === Date.UTC(2026, 11, 6, 18))?.btc, 41679);
    assert.equal(imported.dataset.prices.some((point) => point.btc === 20), false);
    const relations = imported.dataset.entityRelations.filter((relation) => relation.sourceEntity === 'Ada Analyst');
    assert.equal(relations.length, 2);
    const coinbase = imported.dataset.entityRelations.filter((relation) => relation.sourceEntity === 'Coinbase');
    assert.equal(coinbase.length, 2);
    assert.equal(new Set(coinbase.map((relation) => relation.id)).size, 2);
    assert.ok(coinbase.every((relation) => relation.id.endsWith(`-${relation.type}`)));

    const sheetJson = marketGraphStore.importFromBuffer(
      'rows.json',
      JSON.stringify([
        {
          Event: 'Sheet-shaped JSON row',
          'Date/Time (UTC)': 'Mon 07 Dec 2026 12:00',
          'BTC move after 1h': '-2.50%',
          'BTC move after 24h': '+1.75%',
          'BTC Price': '64000',
        },
      ]),
      false,
      'merge'
    );
    const sheetEvent = sheetJson.dataset.events.find((event) => event.summary === 'Sheet-shaped JSON row');
    assert.equal(sheetEvent?.btcMove1hPct, -2.5);
    assert.equal(sheetEvent?.btcMove24hPct, 1.75);
  });

  it('configures feeds, records a failed sync, and merges a healthy CSV feed', async () => {
    assert.throws(() => marketGraphStore.configureFeed('javascript:alert(1)', 15), /http/);
    const cleared = marketGraphStore.configureFeed(null, Number.NaN);
    assert.equal(cleared.sync.feedUrl, null);
    assert.equal(cleared.sync.autoRefreshMinutes, 60);
    await assert.rejects(() => marketGraphStore.syncNow(), /No feed URL/);

    const feed = http.createServer((req, res) => {
      if (req.url === '/down') {
        res.writeHead(500);
        res.end('nope');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/csv' });
      res.end(csv(['Feed catalyst,Mon 14 Dec 2026 16:00,macro,Federal Reserve,70000,-0.50%,-1.50%,Fact']));
    });
    await new Promise<void>((resolve) => feed.listen(0, '127.0.0.1', resolve));
    const address = feed.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;

    try {
      marketGraphStore.configureFeed(`${base}/down`, 5000);
      assert.equal(marketGraphStore.getDataset().sync.autoRefreshMinutes, 1440);
      const failed = await marketGraphStore.syncNow();
      assert.equal(failed.synced, false);
      assert.match(failed.message, /HTTP 500/);
      assert.equal(failed.dataset.sync.lastSyncStatus, 'error');
      assert.ok(failed.dataset.events.length > 100);

      marketGraphStore.configureFeed(`${base}/ok.csv`, 0);
      assert.equal(marketGraphStore.getDataset().sync.autoRefreshMinutes, 0);
      const synced = await marketGraphStore.syncNow();
      assert.equal(synced.synced, true);
      assert.match(synced.message, /Synced 1 events/);
      assert.ok(synced.dataset.events.some((event) => event.summary === 'Feed catalyst'));
      assert.equal(synced.dataset.sync.lastSyncStatus, 'ok');
    } finally {
      await new Promise<void>((resolve) => feed.close(() => resolve()));
    }
  });

  it('notifies listeners and keeps prices when the Coinbase refresh fails', async () => {
    let calls = 0;
    const fail = marketGraphStore.subscribe(() => {
      throw new Error('listener failed');
    });
    const ok = marketGraphStore.subscribe(() => {
      calls += 1;
    });
    marketGraphStore.addEvent({ title: 'Listener catalyst', date: '2026-12-15', btcMove24hPct: -2 });
    assert.ok(calls >= 1);
    fail();
    ok();

    const before = marketGraphStore.getDataset().prices.length;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    try {
      assert.equal(await marketGraphStore.refreshCoinbasePrices(), 0);
      assert.equal(marketGraphStore.getDataset().prices.length, before);
      assert.equal(marketGraphStore.getPricesFetchedAt(), null, 'a failed refresh is not recorded');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('records when the latest Coinbase price refresh succeeded', async () => {
    const originalFetch = globalThis.fetch;
    const startSec = Math.floor(Date.UTC(2026, 11, 1) / 1000);
    const candles = Array.from({ length: 30 }, (_, i) => [startSec + i * 3600, 1, 2, 1, 60000 + i, 5]);
    globalThis.fetch = (async () => new Response(JSON.stringify(candles), { status: 200 })) as typeof fetch;
    const startedAt = Date.now();
    try {
      assert.ok((await marketGraphStore.refreshCoinbasePrices()) >= 20);
      const fetchedAt = marketGraphStore.getPricesFetchedAt();
      assert.ok(fetchedAt);
      assert.ok(Date.parse(fetchedAt) >= startedAt);
      assert.ok(Date.parse(fetchedAt) <= Date.now());
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('mergeRealCandlesWithSheetPrices', () => {
  it('replaces an exact timestamp, drops cheap quotes, and keeps nearby candles', () => {
    const candleTs = Date.UTC(2026, 11, 4, 18, 0);
    const merged = mergeRealCandlesWithSheetPrices(
      [
        { date: '2026-12-04', timestampMs: candleTs, btc: 60000 },
        { date: '2026-12-04', timestampMs: candleTs + 60 * 60 * 1000, btc: 59000 },
      ],
      [
        { date: '2026-12-04', timestampMs: candleTs, btc: 61000, eventId: 'exact' },
        { date: '2026-12-04', timestampMs: candleTs + 4 * 60 * 1000, btc: 60500, eventId: 'nearby' },
        { date: '2026-12-04', timestampMs: candleTs + 2 * 60 * 1000, btc: 999, eventId: 'cheap' },
      ]
    );
    assert.deepEqual(
      merged.map((point) => point.btc),
      [61000, 60500, 59000]
    );
    assert.equal(merged[0]?.eventId, 'exact');
    assert.equal(mergeRealCandlesWithSheetPrices([], [{ date: '2026-12-04', timestampMs: 10, btc: 1000 }]).length, 0);
  });
});

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});
