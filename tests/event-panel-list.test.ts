import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEventPanelSections,
  dayPlotEventIds,
  eventPanelChangePct,
  windowCoveringEvents,
} from '../src/lib/event-panel-list.js';
import type { MarketEventNode } from '../src/types/market-graph.js';

function event(partial: Partial<MarketEventNode> & Pick<MarketEventNode, 'id' | 'timestampMs' | 'title'>): MarketEventNode {
  return {
    date: '2026-12-21',
    displayTimeUtc: '',
    displayTimeAedt: '',
    displayTimeEt: '',
    status: 'occurred',
    confidence: 'fact',
    category: 'Macro & Liquidity',
    rawCategory: 'macro',
    kind: 'event',
    impactDirection: 'negative',
    severity: 'high',
    btcPriceAtTime: null,
    btcMove1hPct: null,
    btcMove24hPct: null,
    actorRaw: '',
    summary: partial.title,
    whoBenefits: '',
    perceivedImpactPathway: '',
    actorSkews: [],
    priceMoves: [],
    entities: [],
    sources: [],
    addedBy: 'sheet',
    createdAt: '',
    shortLabel: partial.title,
    ...partial,
  };
}

describe('event panel list', () => {
  it('reads the linked price-move percent before the 24h BTC move', () => {
    assert.equal(
      eventPanelChangePct({
        priceMoves: [{ id: 'pm', ticker: 'COIN', priceDeltaPct: 4.2, bounceBack: null }],
        btcMove24hPct: -1,
      }),
      4.2
    );
    assert.equal(eventPanelChangePct({ priceMoves: [], btcMove24hPct: -8.5 }), -8.5);
  });

  it('nests group members under one header on the latest member day', () => {
    const quiet = event({
      id: 'm-now-quiet',
      title: 'Quiet ETF outflow print',
      timestampMs: Date.UTC(2026, 11, 22, 16, 0, 0),
    });
    const coin = event({
      id: 'm-coin',
      title: 'Coinbase (COIN) custody window',
      timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
    });
    const solo = event({
      id: 'm-now',
      title: 'Latest session print',
      timestampMs: Date.UTC(2026, 11, 22, 11, 0, 0),
    });
    const sections = buildEventPanelSections(
      [quiet, coin, solo],
      [{ id: 'g-land', shortText: 'Quiet print and Coinbase', memberIds: ['m-now-quiet', 'm-coin'] }]
    );
    assert.equal(sections[0]?.day, '2026-12-22');
    assert.equal(sections[0]?.eventCount, 2);
    const group = sections[0]?.items.find((item) => item.kind === 'group');
    assert.equal(group?.kind, 'group');
    if (group?.kind === 'group') {
      assert.equal(group.triggerCount, 2);
      assert.deepEqual(
        group.children.map((child) => child.id),
        ['m-now-quiet', 'm-coin']
      );
    }
    assert.equal(
      sections[0]?.items.some((item) => item.kind === 'event' && item.event.id === 'm-now'),
      true
    );
  });

  it('plots every group member and standalone row when a day is selected', () => {
    const quiet = event({
      id: 'm-now-quiet',
      title: 'Quiet ETF outflow print',
      timestampMs: Date.UTC(2026, 11, 22, 16, 0, 0),
    });
    const coin = event({
      id: 'm-coin',
      title: 'Coinbase (COIN) custody window',
      timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
    });
    const solo = event({
      id: 'm-now',
      title: 'Latest session print',
      timestampMs: Date.UTC(2026, 11, 22, 11, 0, 0),
    });
    const sections = buildEventPanelSections(
      [quiet, coin, solo],
      [{ id: 'g-land', shortText: 'Quiet print and Coinbase', memberIds: ['m-now-quiet', 'm-coin'] }]
    );
    const day = sections.find((section) => section.day === '2026-12-22');
    assert.ok(day);
    assert.deepEqual(dayPlotEventIds(day).sort(), ['m-coin', 'm-now', 'm-now-quiet']);
  });

  it('covers every child timestamp with a padded window', () => {
    const window = windowCoveringEvents(
      [{ timestampMs: 1_000 }, { timestampMs: 5_000 }],
      100
    );
    assert.deepEqual(window, { minMs: 900, maxMs: 5_100 });
  });
});
