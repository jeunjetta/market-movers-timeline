import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import * as XLSX from 'xlsx';
import type { MarketEventNode } from '../src/types/market-graph.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-seed-'));
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');

const { parseEventsSheetRows, parseSpreadsheetDateTime, normalizeCategory, buildSeedDataset } =
  await import('../server/seed-market-data.js');
const { marketGraphStore } = await import('../server/market-graph-store.js');

const PRIOR_CLOSE =
  'BTC price at the time (Coinbase; 1m open 11–17 Nov, else prior 1h close)';

function row(partial: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'BTC move after 1h price snapshot': '99',
    'Coinbase move after 24h prior': '50',
    Event: 'Observed desk print',
    'Date/Time (UTC)': 'Thu 10 Sep 2026 12:15',
    'Date/Time (AEDT, UTC+11)': 'Thu 10 Sep 2026 23:15',
    'Date/Time (US Eastern, New York)': 'Thu 10 Sep 2026 08:15',
    Category: 'stocks',
    'Actor / player': 'Market',
    'Who benefits / their competing solution': '—',
    [PRIOR_CLOSE]: '$65,432.10',
    'BTC move after 1h (%)': '-2.50%',
    '24h delta (session)': '-8.10%',
    'Source link': 'https://www.example.com/story',
    'More sources': 'https://www.example.com/story | Reuters note',
    Confidence: 'Fact: exchange print',
    ...partial,
  };
}

function find(events: MarketEventNode[], snippet: string): MarketEventNode {
  const match = events.find((event) => event.summary.includes(snippet));
  assert.ok(match, `expected an event containing ${snippet}`);
  return match;
}

describe('parseSpreadsheetDateTime and normalizeCategory', () => {
  it('parses spreadsheet clocks, date-only rows, ISO dates, and rejects blanks', () => {
    const timed = parseSpreadsheetDateTime('Thu 10 Sep 2026 12:15');
    assert.deepEqual(timed, { date: '2026-09-10', timestampMs: Date.UTC(2026, 8, 10, 12, 15) });

    const approx = parseSpreadsheetDateTime('Tue 01 Sep 2026 ~08:00');
    assert.equal(approx?.date, '2026-09-01');
    assert.equal(approx?.timestampMs, Date.UTC(2026, 8, 1, 8, 0));

    const dateOnly = parseSpreadsheetDateTime('Fri 27 Nov 2026 (date only)');
    assert.equal(dateOnly?.timestampMs, Date.UTC(2026, 10, 27, 12, 0));

    const iso = parseSpreadsheetDateTime('noted on 2026-12-04 after the close');
    assert.equal(iso?.date, '2026-12-04');
    assert.equal(iso?.timestampMs, Date.UTC(2026, 11, 4, 12, 0));

    const gmt = parseSpreadsheetDateTime('10 September 2026 15:00:00 GMT');
    assert.equal(gmt?.timestampMs, Date.parse('10 September 2026 15:00:00 GMT'));

    assert.equal(parseSpreadsheetDateTime(''), null);
    assert.equal(parseSpreadsheetDateTime('not a date'), null);
  });

  it('maps known categories and falls back from loose labels', () => {
    assert.equal(normalizeCategory('regulation'), 'policy-regulation');
    assert.equal(normalizeCategory('ETF flows'), 'etf-flows');
    assert.equal(normalizeCategory('exchange hack'), 'hack');
    assert.equal(normalizeCategory('macro surprise'), 'macro-fed');
    assert.equal(normalizeCategory('liquidation cascade'), 'market-liquidation');
    assert.equal(normalizeCategory('policy draft'), 'policy-regulation');
    assert.equal(normalizeCategory('single stock'), 'stocks');
    assert.equal(normalizeCategory('IPO window'), 'ipo');
    assert.equal(normalizeCategory(''), 'macro-fed');
    assert.equal(normalizeCategory('derivatives'), 'derivatives');
  });
});

describe('parseEventsSheetRows', () => {
  const parsed = parseEventsSheetRows([
    row(),
    row({
      Event: 'Tom Lee says the desk is only watching',
      'BTC move after 1h (%)': '+0.20%',
      '24h delta (session)': '+0.40%',
      Confidence: 'Speculation',
      Category: 'stocks',
    }),
    row({
      Event: 'Martin Shkreli repeats the 41,679 rumor',
      'BTC move after 1h (%)': '-1.00%',
      '24h delta (session)': '-1.20%',
      Confidence: 'Speculation',
    }),
    row({
      Event: 'WATCH: weekend analogue — unproven',
      'BTC move after 1h (%)': '—',
      '24h delta (session)': '-',
    }),
    row({
      Event: 'SCHEDULED: Digital euro trilogue',
      'BTC move after 1h (%)': '',
      '24h delta (session)': '',
    }),
    row({
      Event: 'SCHEDULED: FOMC decision and dot plot',
      'BTC move after 1h (%)': '',
      '24h delta (session)': '',
      Category: 'macro-fed',
    }),
    row({
      Event: 'HYPOTHESIS: forced selling into the open',
      'BTC move after 1h (%)': '-3.00%',
      '24h delta (session)': '-1.00%',
    }),
    row({
      Event: 'ESTIMATED: inventory window',
      'BTC move after 1h (%)': '+0.10%',
      '24h delta (session)': '+0.20%',
      Confidence: 'Reported',
    }),
    row({
      Event: 'Desk note on quiet flows',
      'BTC move after 1h (%)': '+0.20%',
      '24h delta (session)': '+0.40%',
      Confidence: 'Speculation: unverified blog',
    }),
    row({
      Event: 'Tom Lee says the bounce failed',
      'BTC move after 1h (%)': '-1.00%',
      '24h delta (session)': '−8.00%',
    }),
    row({
      Event: 'Binance hot wallets drained by Lazarus',
      Category: 'hack',
      'Actor / player': 'North Korea (Lazarus) / Binance',
      'BTC move after 1h (%)': '-0.40%',
      '24h delta (session)': '-1.10%',
      'Who benefits / their competing solution': 'Hackers drain exchange inventory',
    }),
    row({
      Event: 'Placeholder quote',
      [PRIOR_CLOSE]: '500',
      'BTC move after 1h (%)': '+0.10%',
      '24h delta (session)': '+0.10%',
    }),
    row({
      Event: '',
      'Date/Time (UTC)': 'Thu 10 Sep 2026 12:15',
    }),
    row({
      Event: 'Missing clock',
      'Date/Time (UTC)': '',
      'Date/Time (AEDT, UTC+11)': '',
      'Date/Time (US Eastern, New York)': '',
    }),
    row({
      Event: 'Plus and unicode minus print',
      'Date/Time (UTC)': '2026-09-11',
      'BTC move after 1h (%)': '+0.45%',
      '24h delta (session)': '–1.25%',
      [PRIOR_CLOSE]: '78610',
    }),
  ]);

  it('reads percent strings and ignores prior-close headers that mention 1h or 24h', () => {
    const shock = find(parsed.events, 'Observed desk print');
    assert.equal(shock.btcMove1hPct, -2.5);
    assert.equal(shock.btcMove24hPct, -8.1);
    assert.equal(shock.btcPriceAtTime, 65432.1);
    assert.notEqual(shock.btcMove1hPct, 99);
    assert.notEqual(shock.btcMove24hPct, 50);
    assert.ok(Math.abs(shock.btcMove1hPct!) < 100);

    const signed = find(parsed.events, 'Plus and unicode minus print');
    assert.equal(signed.btcMove1hPct, 0.45);
    assert.equal(signed.btcMove24hPct, -1.25);
    assert.equal(signed.btcPriceAtTime, 78610);
    assert.equal(signed.timestampMs, Date.UTC(2026, 8, 11, 12, 0));
  });

  it('tags commentary without hiding real shocks', () => {
    assert.equal(find(parsed.events, 'Tom Lee says the desk').isCommentary, true);
    assert.equal(find(parsed.events, 'Tom Lee says the desk').severity, 1);
    assert.equal(find(parsed.events, '41,679 rumor').isCommentary, false);
    assert.equal(find(parsed.events, 'WATCH:').isCommentary, true);
    assert.equal(find(parsed.events, 'WATCH:').btcMove1hPct, null);
    assert.equal(find(parsed.events, 'Digital euro').isCommentary, true);
    assert.equal(find(parsed.events, 'Digital euro').status, 'scheduled');
    assert.equal(find(parsed.events, 'FOMC decision').isCommentary, false);
    assert.equal(find(parsed.events, 'FOMC decision').status, 'scheduled');
    assert.equal(find(parsed.events, 'HYPOTHESIS:').isCommentary, false);
    assert.equal(find(parsed.events, 'HYPOTHESIS:').status, 'hypothesis');
    assert.equal(find(parsed.events, 'ESTIMATED:').isCommentary, false);
    assert.equal(find(parsed.events, 'ESTIMATED:').status, 'estimated');
    assert.equal(find(parsed.events, 'quiet flows').isCommentary, true);
    assert.equal(find(parsed.events, 'bounce failed').isCommentary, false);
    assert.equal(find(parsed.events, 'Observed desk print').isCommentary, false);
    assert.equal(find(parsed.events, 'Observed desk print').impactDirection, 'negative');
    assert.equal(find(parsed.events, 'Observed desk print').severity, 5);
  });

  it('keeps hack severity, entities, deduped sources, and drops sub-$1,000 quotes from the curve', () => {
    const hack = find(parsed.events, 'Binance hot wallets');
    assert.equal(hack.category, 'hack');
    assert.equal(hack.severity, 4);
    assert.ok(hack.entities.includes('Binance'));
    assert.ok(hack.entities.includes('North Korea (Lazarus)'));
    assert.equal(hack.impactDirection, 'negative');

    const shock = find(parsed.events, 'Observed desk print');
    assert.equal(shock.sources.length, 2);
    assert.equal(shock.sources[0]?.title, 'example.com');
    assert.equal(shock.sources[0]?.url, 'https://www.example.com/story');
    assert.equal(shock.sources[1]?.title, 'Reuters note');
    assert.equal(shock.displayTimeEt, 'Thu 10 Sep 2026 08:15');
    assert.equal(shock.confidence, 'fact');
    assert.match(shock.confidenceNote ?? '', /exchange print/);

    assert.equal(parsed.events.some((event) => event.summary === 'Missing clock'), false);
    assert.ok(parsed.prices.every((point) => point.btc > 1000));
    assert.equal(
      parsed.prices.some((point) => point.eventId === find(parsed.events, 'Placeholder quote').id),
      false
    );
    assert.equal(find(parsed.events, 'Placeholder quote').btcPriceAtTime, 500);

    const times = parsed.events.map((event) => event.timestampMs);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
  });

  it('uses formatted percent text from workbooks read with raw: false', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Event', 'Date/Time (UTC)', 'Category', PRIOR_CLOSE, 'BTC move after 1h', 'BTC move after 24h', 'Confidence'],
      ['Formatted shock', 'Thu 04 Dec 2026 21:00', 'market-liquidation', 41679, -0.081, 0.205, 'Fact'],
    ]);
    sheet['E2']!.z = '0.00%';
    sheet['F2']!.z = '0.00%';

    const formatted = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
    const numeric = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: true });
    const fromFormatted = parseEventsSheetRows(formatted).events[0]!;
    const fromNumeric = parseEventsSheetRows(numeric).events[0]!;

    assert.equal(formatted[0]!['BTC move after 1h'], '-8.10%');
    assert.equal(fromFormatted.btcMove1hPct, -8.1);
    assert.equal(fromFormatted.btcMove24hPct, 20.5);
    assert.equal(fromFormatted.btcPriceAtTime, 41679);
    assert.ok(Math.abs(fromNumeric.btcMove1hPct!) < 1);
    assert.notEqual(fromFormatted.btcMove1hPct, fromNumeric.btcMove1hPct);
  });
});

describe('bundled seed workbook', () => {
  it('loads the public timeline in percent points, with commentary split and attached causal edges', () => {
    const dataset = buildSeedDataset();
    assert.ok(dataset.events.length > 150);
    assert.equal(new Set(dataset.events.map((event) => event.id)).size, dataset.events.length);

    let max24 = 0;
    const eventIds = new Set(dataset.events.map((event) => event.id));
    for (const event of dataset.events) {
      assert.match(event.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Number.isFinite(event.timestampMs));
      if (event.btcMove1hPct !== null) assert.ok(Math.abs(event.btcMove1hPct) <= 40);
      if (event.btcMove24hPct !== null) {
        assert.ok(Math.abs(event.btcMove24hPct) <= 40);
        max24 = Math.max(max24, Math.abs(event.btcMove24hPct));
      }
      if (event.btcPriceAtTime !== null) assert.ok(event.btcPriceAtTime > 1000);
    }
    assert.ok(max24 >= 5, 'expected real percent moves, not raw Excel ratios');

    const times = dataset.events.map((event) => event.timestampMs);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
    assert.ok(dataset.events.some((event) => event.isCommentary === true));
    assert.ok(dataset.events.some((event) => event.isCommentary !== true));
    assert.ok(
      dataset.events
        .filter((event) => event.status === 'scheduled' && /fomc/i.test(event.summary))
        .every((event) => event.isCommentary === false)
    );
    assert.ok(dataset.edges.length > 10);
    assert.ok(dataset.edges.every((edge) => eventIds.has(edge.source) && eventIds.has(edge.target)));
    assert.ok(dataset.entityProfiles.length > 50);
    assert.ok(dataset.prices.length > 0);
    assert.ok(dataset.prices.every((point) => point.btc > 1000));
  });
});

describe('multi-sheet player and edge workbooks', () => {
  it('imports events, organisation links, and only edges whose endpoints resolve', () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ['Source', 'Target', 'Label'],
        ['evt-20261204-001', 'evt-20261205-002', 'Hack preceded the outflow'],
        ['missing-left', 'missing-right', 'Should not stick'],
      ]),
      'Edges'
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ['Name', 'Organisation', 'Acquaintances', 'Role'],
        ['Jensen Huang', 'Nvidia', 'Colette Kress, Dan Roberts', 'CEO'],
      ]),
      'Players'
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ['Event', 'Date/Time (UTC)', 'Category', 'Actor / player', 'BTC move after 1h', 'BTC move after 24h', PRIOR_CLOSE],
        ['Workbook hack print', 'Fri 04 Dec 2026 18:00', 'hack', 'Binance', '-8.10%', '-12.00%', '41679'],
        ['Workbook outflow print', 'Sat 05 Dec 2026 18:00', 'etf-flows', 'BlackRock IBIT', '-1.00%', '-3.40%', '40000'],
      ]),
      'Events'
    );

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const result = marketGraphStore.importFromBuffer('players.xlsx', buffer.toString('base64'), true, 'merge');

    assert.equal(result.addedEvents, 2);
    assert.equal(result.addedEdges, 1);
    assert.equal(result.addedEntityRelations, 3);

    const hack = result.dataset.events.find((event) => event.summary === 'Workbook hack print');
    const outflow = result.dataset.events.find((event) => event.summary === 'Workbook outflow print');
    assert.ok(hack && outflow);
    assert.equal(hack.btcMove1hPct, -8.1);
    assert.equal(hack.id, 'evt-20261204-001');
    assert.equal(outflow.id, 'evt-20261205-002');
    assert.ok(
      result.dataset.edges.some(
        (edge) => edge.source === hack.id && edge.target === outflow.id && /Hack preceded/.test(edge.label)
      )
    );
    assert.equal(
      result.dataset.edges.some((edge) => edge.source === 'missing-left'),
      false
    );

    const relations = result.dataset.entityRelations.filter((relation) => relation.sourceEntity === 'Jensen Huang');
    assert.ok(relations.some((relation) => relation.targetEntity === 'Nvidia' && relation.type === 'affiliated_with'));
    assert.ok(relations.some((relation) => relation.targetEntity === 'Colette Kress' && relation.type === 'acquaintance_of'));
    assert.ok(relations.some((relation) => relation.targetEntity === 'Dan Roberts' && relation.type === 'acquaintance_of'));
  });
});

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});
