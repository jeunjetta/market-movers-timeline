import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GRAPH_FULL_PATH,
  GRAPH_SUMMARY_PATH,
  datasetRevision,
  datasetRevisionId,
  graphPathForDetail,
  isSummaryDataset,
  toSummaryDataset,
} from '../src/lib/graph-summary.js';
import type { MarketEventNode, MarketGraphDataset } from '../src/types/market-graph.js';

function event(id: string): MarketEventNode {
  return {
    id,
    kind: 'event',
    title: 'BTC slips under 50k',
    shortLabel: 'BTC slips under 50k',
    date: '2026-12-16',
    timestampMs: 1,
    displayTimeUtc: '2026-12-16T00:00:00Z',
    displayTimeAedt: '16 Dec 2026',
    displayTimeEt: 'Dec 16, 2026 12:00 AM ET',
    status: 'confirmed',
    confidence: 'reported',
    category: 'market',
    rawCategory: 'market',
    impactDirection: 'negative',
    severity: 'high',
    btcPriceAtTime: 1,
    btcMove1hPct: 0,
    btcMove24hPct: 0,
    actorRaw: 'Market',
    summary: 'Long text stays on the coarse payload so search still matches.',
    whoBenefits: '',
    perceivedImpactPathway: '',
    actorSkews: [],
    priceMoves: [],
    entities: [],
    sources: [{ title: 'Coinbase', url: 'https://example.com/btc' }],
    addedBy: 'import',
    createdAt: '2026-12-16T00:00:00Z',
    latestVerification: null,
    verificationHistory: [
      {
        id: 'ver-1',
        verifierName: 'Market Hound',
        conclusion: 'confirmed',
        confidence: 80,
        verifiedAt: '2026-12-16T00:00:00Z',
        verifiedAtMs: 1,
        displayTimeEt: 'Dec 16, 2026 12:00 AM ET',
        shortText: 'BTC slips under 50k',
      },
    ],
  };
}

function dataset(): MarketGraphDataset {
  return {
    version: 18,
    updatedAt: '2026-12-30T00:00:00.000Z',
    events: [event('mov-1')],
    edges: [],
    entityProfiles: [],
    entityRelations: [],
    prices: [
      { date: '2026-11-01', timestampMs: Date.parse('2026-11-01T00:00:00Z'), btc: 40000 },
      { date: '2026-12-16', timestampMs: Date.parse('2026-12-16T15:00:00Z'), btc: 50000 },
    ],
    sync: {
      sourceName: 'v3',
      feedUrl: null,
      autoRefreshMinutes: 0,
      lastSyncedAt: null,
      lastSyncStatus: 'idle',
    },
  };
}

describe('coarse graph summary (#191)', () => {
  it('keeps landing fields and drops sources plus verification history', () => {
    const summary = toSummaryDataset(dataset(), Date.parse('2026-12-16T18:00:00Z'));
    assert.equal(summary.detail, 'summary');
    assert.equal(isSummaryDataset(summary), true);
    assert.equal(summary.events[0]?.title, 'BTC slips under 50k');
    assert.equal(summary.events[0]?.summary.includes('search still matches'), true);
    assert.deepEqual(summary.events[0]?.sources, []);
    assert.deepEqual(summary.events[0]?.verificationHistory, []);
    assert.equal(summary.events[0]?.latestVerification, null);
    assert.equal(summary.events[0]?.whoBenefits, '');
    assert.equal(summary.events[0]?.perceivedImpactPathway, '');
    assert.deepEqual(summary.events[0]?.actorSkews, []);
    assert.equal(summary.prices.length, 2);
    assert.equal(summary.events[0]?.displayTimeAedt, undefined);
    assert.equal(summary.events[0]?.createdAt, undefined);
    assert.equal(summary.events[0]?.displayTimeEt, 'Dec 16, 2026 12:00 AM ET');
    assert.equal(GRAPH_SUMMARY_PATH, '/api/market/graph?detail=summary');
  });

  it('keeps the landing-window curve and drops older summary prices', () => {
    const summary = toSummaryDataset(dataset(), Date.parse('2026-12-16T18:00:00Z'));
    assert.deepEqual(
      summary.prices.map((point) => point.date),
      ['2026-11-01', '2026-12-16']
    );
    const later = toSummaryDataset(
      {
        ...dataset(),
        prices: [
          { date: '2026-10-01', timestampMs: Date.parse('2026-10-01T00:00:00Z'), btc: 30000 },
          { date: '2026-11-01', timestampMs: Date.parse('2026-11-01T00:00:00Z'), btc: 40000 },
          { date: '2026-12-16', timestampMs: Date.parse('2026-12-16T15:00:00Z'), btc: 50000 },
        ],
      },
      Date.parse('2026-12-16T18:00:00Z')
    );
    assert.equal(later.prices.some((point) => point.date === '2026-10-01'), false);
    assert.equal(later.prices.some((point) => point.date === '2026-12-16'), true);
  });

  it('keeps the same revision when only the read clock changes', () => {
    const first = dataset();
    const second = { ...dataset(), updatedAt: '2026-12-30T01:00:00.000Z' };
    assert.equal(datasetRevision(first), datasetRevision(second));
    assert.equal(datasetRevisionId(first), datasetRevisionId(second));
    assert.equal(graphPathForDetail('summary'), GRAPH_SUMMARY_PATH);
    assert.equal(graphPathForDetail('full'), GRAPH_FULL_PATH);
  });
});
