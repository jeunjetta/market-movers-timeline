import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFullNetworkGraph,
  discoverPotentialRelationships,
  easternDateKey,
  eventEasternDate,
  formatAxisDate,
  formatBtcPrice,
  formatEventTime,
  formatPct,
  formatShortDate,
  ledgerCsvTimes,
  getDatasetSummaryStats,
  getEventPriceWindow,
  interpolateBtcPrice,
  isEventMatchingSignal,
  isHiddenByCommentaryFilter,
  matchesEventSearch,
  matchesStorylineLens,
  parseIsoDateMs,
  traceCausalChain,
  entityNodeId,
  type SignalFilterMode,
} from '../src/lib/graph-analytics.js';
import type { MarketEventNode, MarketGraphDataset, MarketGraphEdge, PricePoint } from '../src/types/market-graph.js';
import { makeEvent } from './helpers.js';

const AMBIGUOUS_AXIS = /^[A-Z][a-z]{2} \d{1,2}, \d{2}$/;

function event(
  partial: Omit<Partial<MarketEventNode>, 'severity'> & {
    id: string;
    title?: string;
    date?: string;
    severity?: unknown;
  }
): MarketEventNode {
  return makeEvent({
    title: partial.title ?? partial.id,
    date: partial.date ?? '2026-12-04',
    ...partial,
  });
}

describe('formatAxisDate', () => {
  it('never prints an ambiguous two-digit year with a comma', () => {
    const samples = [
      formatAxisDate(Date.UTC(2021, 1, 7, 15, 45), 2),
      formatAxisDate(Date.UTC(2021, 1, 7, 15, 45), 10),
      formatAxisDate(Date.UTC(2021, 1, 7, 15, 45), 200),
      formatAxisDate(Date.UTC(2026, 1, 7, 8, 30), 4),
      formatAxisDate(Date.UTC(2026, 1, 7, 8, 30), 180),
      formatAxisDate(Date.UTC(2026, 8, 1), 181),
      formatAxisDate(Date.UTC(2027, 1, 7), 90),
      formatAxisDate(Date.UTC(2100, 1, 7), 30),
    ];
    for (const label of samples) {
      assert.doesNotMatch(label, AMBIGUOUS_AXIS);
      assert.equal(label.includes(', 21'), false);
    }
    assert.equal(formatAxisDate(Date.UTC(2026, 1, 7, 8, 30), 4), 'Feb 7 03:00');
    assert.equal(formatAxisDate(Date.UTC(2026, 1, 7, 8, 30), 5), 'Feb 7');
    assert.equal(formatAxisDate(Date.UTC(2026, 1, 7), 180), 'Feb 6');
    assert.equal(formatAxisDate(Date.UTC(2026, 8, 1), 181), "Aug '26");
    assert.equal(formatAxisDate(Date.UTC(2021, 1, 7, 15), 10), "Feb 7 '21");
    assert.equal(formatAxisDate(Date.UTC(2021, 1, 7), 400), "Feb '21");
    assert.equal(formatAxisDate(Date.UTC(2027, 1, 7), 90), "Feb 6 '27");
    assert.equal(formatAxisDate(Date.UTC(2100, 1, 7), 30), "Feb 6 '00");
    assert.equal(formatAxisDate(Number.NaN, 4), '');
  });

  it('formats axis labels in US Eastern across DST boundaries', () => {
    // 2026-03-08 spring forward: 01:30 EST, then 03:30 EDT (02:30 does not exist).
    assert.equal(formatAxisDate(Date.parse('2026-03-08T06:30:00.000Z'), 2), 'Mar 8 01:00');
    assert.equal(formatAxisDate(Date.parse('2026-03-08T07:30:00.000Z'), 2), 'Mar 8 03:00');
    // 2026-11-01 fall back: 01:30 occurs twice, first as EDT then as EST.
    assert.equal(formatAxisDate(Date.parse('2026-11-01T05:30:00.000Z'), 2), 'Nov 1 01:00');
    assert.equal(formatAxisDate(Date.parse('2026-11-01T06:30:00.000Z'), 2), 'Nov 1 01:00');
    assert.equal(easternDateKey(Date.parse('2026-03-08T04:30:00.000Z')), '2026-03-07');
    assert.equal(easternDateKey(Date.parse('2026-11-01T04:30:00.000Z')), '2026-11-01');
    assert.equal(easternDateKey(Number.NaN), '');
  });
});

describe('price and date formatting', () => {
  it('formats prices, percents, clocks, and ISO dates in UTC', () => {
    assert.equal(parseIsoDateMs('2026-02-07'), Date.UTC(2026, 1, 7));
    assert.equal(parseIsoDateMs('not-a-date'), 0);
    assert.equal(formatShortDate('2026-02-07'), 'Feb 7, 2026');
    assert.equal(formatShortDate('not-a-date'), 'not-a-date');

    const sample = event({ id: 'clock', displayTimeUtc: '', displayTimeAedt: '', displayTimeEt: 'shown ET' });
    assert.equal(formatEventTime(sample, 'ET'), 'shown ET');
    assert.match(formatEventTime(sample, 'AEDT'), /AEST|AEDT/);
    assert.equal(formatEventTime({ ...sample, displayTimeUtc: 'shown UTC' }, 'UTC'), 'shown UTC');

    const timed = event({
      id: 'csv',
      displayTimeUtc: '2026-12-04 12:00 UTC',
      displayTimeAedt: '2026-12-04 23:00 AEDT',
      displayTimeEt: '2026-12-04 07:00 EST',
    });
    assert.deepEqual(ledgerCsvTimes(timed, 'ET'), {
      selectedHeader: 'Date/time (US Eastern)',
      selected: '2026-12-04 07:00 EST',
      utc: '2026-12-04 12:00 UTC',
    });
    assert.equal(ledgerCsvTimes(timed, 'UTC').selectedHeader, 'Date/time (UTC)');
    assert.equal(ledgerCsvTimes(timed, 'UTC').selected, '2026-12-04 12:00 UTC');
    assert.equal(ledgerCsvTimes(timed, 'AEDT').selectedHeader, 'Date/time (AEDT)');
    assert.match(ledgerCsvTimes(timed, 'AEDT').selected, /AEDT/);
    assert.equal(eventEasternDate({ timestampMs: Date.parse('2026-12-04T02:00:00.000Z'), date: '2026-12-04' }), '2026-12-03');
    assert.equal(eventEasternDate({ timestampMs: Number.NaN, date: '2026-12-04' }), '2026-12-04');

    assert.equal(formatBtcPrice(null), '—');
    assert.equal(formatBtcPrice(0), '—');
    assert.equal(formatBtcPrice(1234.6), '$1,235');
    assert.equal(formatPct(null), '—');
    assert.equal(formatPct(Number.NaN), '—');
    assert.equal(formatPct(1.2), '+1.20%');
    assert.equal(formatPct(-0.5), '-0.50%');
    assert.equal(formatPct(0), '0.00%');
  });

  it('interpolates inside the curve and clamps outside it', () => {
    const hour = 3600 * 1000;
    const prices: PricePoint[] = [
      { date: '2026-12-01', timestampMs: 0, btc: 100 },
      { date: '2026-12-01', timestampMs: 0, btc: 50 },
      { date: '2026-12-02', timestampMs: 10 * hour, btc: 200 },
    ];
    assert.equal(interpolateBtcPrice([], 10), null);
    assert.equal(interpolateBtcPrice(prices, -5), 100);
    assert.equal(interpolateBtcPrice(prices, 11 * hour), 200);
    assert.equal(interpolateBtcPrice(prices, 0), 100);
    assert.equal(interpolateBtcPrice(prices, 5 * hour), 125);

    const window = getEventPriceWindow(prices, 5 * hour, 1, 1);
    assert.equal(window.basePrice, 125);
    assert.ok(window.points.some((point) => point.hourOffset === 0 && point.pctFromEvent === 0));
    const onCandle = getEventPriceWindow(
      [{ date: '2026-12-01', timestampMs: 5 * hour, btc: 125 }],
      5 * hour,
      1,
      1
    );
    assert.equal(onCandle.points.filter((point) => point.hourOffset === 0).length, 1);
    assert.equal(getEventPriceWindow([{ date: '2026-12-01', timestampMs: 0, btc: 0 }], 0).basePrice, null);
  });
});

describe('isHiddenByCommentaryFilter', () => {
  it('hides commentary movers only when the filter is on', () => {
    const commentary = makeEvent({
      id: 'c1',
      date: '2026-12-01',
      title: 'Desk note',
      isCommentary: true,
    });
    const mover = makeEvent({ id: 'm1', date: '2026-12-01', title: 'Fed hike' });
    assert.equal(isHiddenByCommentaryFilter(commentary, false), false);
    assert.equal(isHiddenByCommentaryFilter(commentary, true), true);
    assert.equal(isHiddenByCommentaryFilter(mover, true), false);
  });
});

describe('isEventMatchingSignal', () => {
  const cases: Array<
    [
      string,
      Omit<Partial<MarketEventNode>, 'severity'> & { severity?: unknown },
      SignalFilterMode,
      boolean,
    ]
  > = [
    ['shocks reject a mid move', { severity: 'medium', btcMove24hPct: -6.99, btcMove1hPct: -3.19 }, 'shocks', false],
    ['shocks keep a 7% day', { severity: 3, btcMove24hPct: -7 }, 'shocks', true],
    ['shocks keep a 3.2% hour', { severity: 3, btcMove1hPct: 3.2 }, 'shocks', true],
    ['shocks keep severity 5', { severity: 5, btcMove24hPct: -0.1 }, 'shocks', true],
    ['scheduled severity 5 is a shock', { status: 'scheduled', severity: 5 }, 'shocks', true],
    ['scheduled medium impact is not a shock', { status: 'scheduled', severity: 'medium' }, 'shocks', false],
    ['scheduled severity 4 is a mover', { status: 'scheduled', severity: 4 }, 'movers', true],
    ['scheduled severity 3 is not a mover', { status: 'watch', severity: 3 }, 'movers', false],
    ['quiet occurred row is hidden', { severity: 3, btcMove24hPct: 3.19, btcMove1hPct: 1.49 }, 'movers', false],
    ['3.2% day is a mover', { severity: 2, btcMove24hPct: -3.2 }, 'movers', true],
    ['1.5% hour is a mover', { severity: 2, btcMove1hPct: -1.5 }, 'movers', true],
    ['severity 4 is a mover', { severity: 4 }, 'movers', true],
    ['hacks stay in movers', { category: 'hack', severity: 2 }, 'movers', true],
    ['security rows stay in movers', { category: 'security-regulation', severity: 2 }, 'movers', true],
    ['small hacks are not shocks', { category: 'hack', severity: 2, btcMove24hPct: -1 }, 'shocks', false],
  ];

  for (const [name, partial, mode, expected] of cases) {
    it(name, () => {
      assert.equal(isEventMatchingSignal(event({ id: name, ...partial }), mode), expected);
    });
  }
});

describe('matchesEventSearch', () => {
  const quantum = event({
    id: 'q',
    title: 'Joint cyber statement',
    summary: 'NSA/CISA warned that lattice post-quantum work had reached PQC review',
    actorRaw: 'NSA / CISA / ONCD',
    entities: ['NSA / CISA / ONCD'],
  });
  const rumor = event({
    id: 'rumor',
    title: 'Unverified proof rumor',
    summary: 'Martin Shkreli circulated a P=BQP claim',
    actorRaw: 'Martin Shkreli',
    entities: ['Martin Shkreli'],
  });
  const hack = event({
    id: 'hack',
    title: 'Hot wallet loss',
    summary: 'Lazarus drained Binance and moved coins through THORChain',
    entities: ['Binance', 'North Korea (Lazarus)'],
  });
  const payrolls = event({
    id: 'pay',
    title: 'Payrolls beat',
    summary: 'BLS payrolls and CPI stayed hot',
    entities: ['US BLS'],
  });

  it('expands cryptography, RSI, RSA, quantum, and AI hack onto the rows that use shorthand', () => {
    for (const query of ['cryptography', 'RSI', 'rsa', 'quantum', 'encryption', 'AI hack']) {
      assert.equal(matchesEventSearch(quantum, query), true, query);
    }
    assert.equal(matchesEventSearch(rumor, 'AI hack'), true);
    assert.equal(matchesEventSearch(rumor, 'hack'), false);
    assert.equal(matchesEventSearch(rumor, 'intel'), false);
    assert.equal(matchesEventSearch(quantum, 'intel earnings'), false);
    assert.equal(matchesEventSearch(payrolls, 'cryptography'), false);
    assert.equal(matchesEventSearch(hack, 'hack'), true);
    assert.equal(matchesEventSearch(hack, 'exploit'), true);
    assert.equal(matchesEventSearch(payrolls, 'fed'), true);
    assert.equal(matchesEventSearch(event({ id: 'direct', summary: 'Coinbase outage' }), 'coinbase'), true);
    assert.equal(
      matchesEventSearch(event({ id: 'and', summary: 'BlackRock recorded another outflow' }), 'blackrock outflow'),
      true
    );
    assert.equal(matchesEventSearch(payrolls, '   '), true);
    assert.equal(matchesEventSearch(payrolls, 'zebra creature'), false);
  });
});

describe('storyline lenses and summary stats', () => {
  it('filters each lens and counts non-occurred rows as scheduled', () => {
    const scare = event({ id: 'scare', category: 'security-regulation', summary: 'routine filing' });
    const quantum = event({ id: 'q', summary: 'lattice cryptography review', category: 'stocks' });
    const quiet = event({ id: 'quiet', summary: 'ordinary listing', category: 'ipo', date: '2026-11-02' });
    const cascade = event({
      id: 'cascade',
      date: '2026-11-12',
      severity: 4,
      summary: 'deleveraging',
    });
    const earlyHack = event({ id: 'early', date: '2026-10-01', category: 'hack', severity: 5, summary: 'exploit' });
    const macro = event({ id: 'macro', category: 'macro-europe', summary: 'speech' });
    const yieldRow = event({ id: 'yield', category: 'stocks', summary: '10-year yield jumped' });
    const upcoming = event({ id: 'next', status: 'scheduled', summary: 'hearing' });

    assert.equal(matchesStorylineLens(quiet, 'all'), true);
    assert.equal(matchesStorylineLens(scare, 'crypto-ai-scare'), true);
    assert.equal(matchesStorylineLens(quantum, 'crypto-ai-scare'), true);
    assert.equal(matchesStorylineLens(quiet, 'crypto-ai-scare'), false);
    assert.equal(matchesStorylineLens(cascade, 'nov-cascade'), true);
    assert.equal(matchesStorylineLens(earlyHack, 'nov-cascade'), false);
    assert.equal(matchesStorylineLens(event({ id: 'small', date: '2026-11-12', severity: 2, summary: 'note' }), 'nov-cascade'), false);
    assert.equal(matchesStorylineLens(macro, 'macro-rates'), true);
    assert.equal(matchesStorylineLens(yieldRow, 'macro-rates'), true);
    assert.equal(matchesStorylineLens(quiet, 'macro-rates'), false);
    assert.equal(matchesStorylineLens(upcoming, 'upcoming'), true);
    assert.equal(matchesStorylineLens(quiet, 'upcoming'), false);

    const dataset = {
      events: [quiet, upcoming, event({ id: 'watch', status: 'watch', title: 'Watch row' })],
      edges: [{ id: 'e', source: 'quiet', target: 'upcoming', type: 'preceded', label: 'seq', strength: 1 }],
      entityProfiles: [{ name: 'Only Profile', entityType: 'person' }],
      entityRelations: [],
      prices: [],
      version: 1,
      updatedAt: '2026-12-01T00:00:00.000Z',
      sync: {
        sourceName: 'test',
        feedUrl: null,
        autoRefreshMinutes: 60,
        lastSyncedAt: null,
        lastSyncStatus: 'idle',
      },
    } satisfies MarketGraphDataset;
    const stats = getDatasetSummaryStats(dataset);
    assert.equal(stats.totalEvents, 3);
    assert.equal(stats.occurredEvents, 1);
    assert.equal(stats.scheduledEvents, 2);
    assert.equal(stats.totalLinks, 1);
    assert.equal(stats.uniqueDates, 2);
    assert.equal(stats.uniqueEntities, 1);
  });
});

describe('traceCausalChain', () => {
  const edges: MarketGraphEdge[] = [
    { id: 'ab', source: 'a', target: 'b', type: 'triggered', label: 'ab', strength: 3 },
    { id: 'ac', source: 'a', target: 'c', type: 'amplified', label: 'ac', strength: 2 },
    { id: 'bd', source: 'b', target: 'd', type: 'preceded', label: 'bd', strength: 2 },
    { id: 'cd', source: 'c', target: 'd', type: 'mitigated', label: 'cd', strength: 1 },
    { id: 'loop', source: 'b', target: 'a', type: 'triggered', label: 'loop', strength: 1 },
    { id: 'noise', source: 'a', target: 'b', type: 'involves', label: 'ignore', strength: 1 },
  ];

  it('walks causal ancestors and descendants and ignores non-causal edges', () => {
    const fromD = traceCausalChain('d', edges);
    assert.deepEqual([...fromD.upstreamIds].sort(), ['a', 'b', 'c']);
    assert.equal(fromD.downstreamIds.size, 0);
    assert.ok(fromD.chainEdgeIds.has('ab'));
    assert.ok(fromD.chainEdgeIds.has('cd'));
    assert.equal(fromD.chainEdgeIds.has('noise'), false);

    const fromA = traceCausalChain('a', edges);
    assert.ok(fromA.downstreamIds.has('d'));
    assert.ok(fromA.upstreamIds.has('b'));
    assert.ok(fromA.chainNodeIds.has('a'));
    assert.equal(traceCausalChain('missing', edges).chainNodeIds.size, 1);
  });
});

describe('discoverPotentialRelationships', () => {
  function at(
    id: string,
    day: number,
    partial: Omit<Partial<MarketEventNode>, 'severity'> & { severity?: unknown } = {}
  ): MarketEventNode {
    return event({
      id,
      date: `2026-12-${String(day).padStart(2, '0')}`,
      timestampMs: Date.UTC(2026, 11, day, 12),
      severity: 4,
      entities: ['Nvidia'],
      impactDirection: 'negative',
      ...partial,
    });
  }

  it('suggests mitigated, amplified, and preceded links and skips known or weak pairs', () => {
    const earlier = at('down', 1, { impactDirection: 'negative', entities: ['Binance'] });
    const later = at('up', 3, { impactDirection: 'positive', entities: ['Binance', 'Coinbase'] });
    const far = at('far', 9, { entities: ['Binance'], impactDirection: 'negative' });
    const weak = at('weak', 2, { severity: 2, entities: ['Binance'], impactDirection: 'negative' });
    const marketOnlyA = at('m1', 1, { entities: ['Market'], severity: 5 });
    const marketOnlyB = at('m2', 2, { entities: ['Market'], severity: 5 });

    const mitigated = discoverPotentialRelationships(
      [earlier, later],
      []
    );
    assert.equal(mitigated.length, 1);
    assert.equal(mitigated[0]?.suggestedType, 'mitigated');
    assert.equal(mitigated[0]?.sourceEventId, 'up');
    assert.equal(mitigated[0]?.targetEventId, 'down');
    assert.equal(mitigated[0]?.confidence, 'high');
    assert.match(mitigated[0]?.reason ?? '', /2d apart/);

    const amplified = discoverPotentialRelationships(
      [earlier, at('near', 6, { entities: ['Binance'], impactDirection: 'negative' })],
      []
    );
    assert.equal(amplified[0]?.suggestedType, 'amplified');
    assert.equal(amplified[0]?.dayGap, 5);

    const preceded = discoverPotentialRelationships([earlier, far], []);
    assert.equal(preceded[0]?.suggestedType, 'preceded');
    assert.equal(preceded[0]?.confidence, 'medium');

    const high = discoverPotentialRelationships(
      [
        at('both', 1, { entities: ['Binance', 'Coinbase'] }),
        at('shared', 21, { entities: ['Binance', 'Coinbase'], impactDirection: 'negative' }),
      ],
      []
    );
    assert.equal(high[0]?.confidence, 'high');

    assert.equal(
      discoverPotentialRelationships(
        [at('quiet', 1, { severity: 2, entities: ['Binance'] }), weak],
        []
      ).length,
      0
    );
    assert.equal(discoverPotentialRelationships([marketOnlyA, marketOnlyB], []).length, 0);
    assert.equal(
      discoverPotentialRelationships(
        [earlier, later],
        [{ id: 'known', source: 'down', target: 'up', type: 'triggered', label: 'known', strength: 2 }]
      ).length,
      0
    );

    const sameDay = discoverPotentialRelationships(
      [at('a', 4, { timestampMs: Date.UTC(2026, 11, 4, 1) }), at('b', 4, { timestampMs: Date.UTC(2026, 11, 4, 8) })],
      []
    );
    assert.match(sameDay[0]?.reason ?? '', /same day/);
  });

  it('returns the six closest pairs and can focus on one event', () => {
    const events = Array.from({ length: 8 }, (_, index) => at(`n${index}`, index + 1));
    const discovered = discoverPotentialRelationships(events, []);
    assert.equal(discovered.length, 6);
    assert.ok(discovered.every((link) => link.confidence === 'high' && link.dayGap === 1));

    const focused = discoverPotentialRelationships(events, [], 'n7');
    assert.ok(focused.every((link) => link.sourceEventId === 'n7' || link.targetEventId === 'n7'));
    assert.equal(discoverPotentialRelationships(events, [], 'missing').length, 0);

    const chain = Array.from({ length: 40 }, (_, index) =>
      at(`d${index}`, 1, {
        id: `d${index}`,
        timestampMs: Date.UTC(2026, 11, 1, 12) + index * 86400 * 1000,
      })
    );
    const focusedChain = discoverPotentialRelationships(chain, [], 'd39');
    assert.ok(focusedChain.length > 0);
    assert.ok(focusedChain.every((link) => link.sourceEventId === 'd39' || link.targetEventId === 'd39'));
    assert.equal(
      focusedChain.some((link) => link.sourceEventId === 'd0' || link.targetEventId === 'd0'),
      false
    );
  });

  it('drops pairs more than 45 days apart', () => {
    const left = at('left', 1);
    const inside = at('inside', 1, {
      id: 'inside',
      timestampMs: Date.UTC(2026, 11, 1) + 45 * 86400 * 1000,
      entities: ['Nvidia'],
    });
    const outside = at('outside', 1, {
      id: 'outside',
      timestampMs: Date.UTC(2026, 11, 1) + 46 * 86400 * 1000,
      entities: ['Nvidia'],
    });
    assert.equal(discoverPotentialRelationships([left, inside], []).length, 1);
    assert.equal(discoverPotentialRelationships([left, outside], []).length, 0);
  });
});

describe('buildFullNetworkGraph', () => {
  it('adds date and entity nodes and drops dangling causal edges', () => {
    const first = event({
      id: 'e1',
      date: '2026-12-03',
      entities: ['nvidia', '', 'Federal Reserve'],
      severity: 5,
    });
    const second = event({ id: 'e2', date: '2026-12-03', entities: ['Mystery Desk'] });
    const graph = buildFullNetworkGraph(
      [second, first],
      [
        { id: 'keep', source: 'e1', target: 'e2', type: 'triggered', label: 'kept', strength: 3 },
        { id: 'drop', source: 'e1', target: 'missing', type: 'preceded', label: 'dropped', strength: 1 },
      ],
      [
        { name: 'Nvidia', entityType: 'organisation', role: 'Chips' },
        { name: 'Federal Reserve', entityType: 'regulator', role: 'Central bank' },
      ],
      [
        { id: 'self', sourceEntity: 'Nvidia', targetEntity: 'Nvidia', type: 'collaborates_with', label: 'self' },
        { id: 'rel', sourceEntity: 'Nvidia', targetEntity: 'Federal Reserve', type: 'acquaintance_of', label: 'heard from' },
      ]
    );

    assert.equal(graph.dateNodes.length, 1);
    assert.equal(graph.dateNodes[0]?.eventCount, 2);
    assert.equal(graph.dateNodes[0]?.id, 'date:2026-12-03');

    const lateUtc = event({
      id: 'late',
      date: '2026-12-04',
      timestampMs: Date.parse('2026-12-04T02:00:00.000Z'),
      title: 'Late UTC evening',
    });
    const etGraph = buildFullNetworkGraph([lateUtc], [], [], []);
    assert.equal(etGraph.dateNodes[0]?.id, 'date:2026-12-03');
    assert.equal(etGraph.dateNodes[0]?.date, '2026-12-03');
    assert.equal(graph.edges.some((edge) => edge.id === 'drop'), false);
    assert.equal(graph.edges.some((edge) => edge.id === 'keep'), true);
    assert.equal(graph.edges.filter((edge) => edge.type === 'occurred_on').length, 2);

    const nvidia = graph.entityNodes.find((node) => node.name === 'Nvidia');
    assert.ok(nvidia);
    assert.equal(nvidia.role, 'Chips');
    assert.equal(nvidia.eventCount, 1);
    assert.equal(entityNodeId('NSA / CISA'), 'entity:nsa-cisa');
    const mystery = graph.entityNodes.find((node) => node.name === 'Mystery Desk');
    assert.equal(mystery?.entityType, 'organisation');
    assert.equal(graph.edges.some((edge) => edge.id === 'self'), false);
    assert.equal(graph.edges.some((edge) => edge.id === 'rel' && edge.strength === 2), true);
    assert.ok(graph.nodeMap.get('e1'));
  });
});
