import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultChartWindow } from '../src/lib/chart-default-window.js';
import {
  eventsInChartWindow,
  includeSelectedWindowEvent,
  networkChartWindow,
  networkFocusEventId,
} from '../src/lib/graph-window.js';

/** 22 Dec 2026 12:00 EST — same clock family as the landing-window tests. */
const CLOCK_MS = Date.UTC(2026, 11, 22, 17, 0, 0);

const EVENTS = [
  { id: 'mov-20260910-ecb-raises-deposit-rate', timestampMs: Date.UTC(2026, 8, 10, 12, 15, 0) },
  { id: 'mov-20261029-lagarde-announces-she-will', timestampMs: Date.UTC(2026, 9, 29, 14, 3, 0) },
  { id: 'mov-20261216-desk-note', timestampMs: Date.UTC(2026, 11, 16, 15, 0, 0) },
  { id: 'mov-20261221-etf-outflow', timestampMs: Date.UTC(2026, 11, 21, 21, 0, 0) },
  { id: 'mov-20261223-pce', timestampMs: Date.UTC(2026, 11, 23, 13, 30, 0) },
];

describe('eventsInChartWindow', () => {
  it('keeps today ±7 ET events and drops Sep/Oct rows', () => {
    const window = defaultChartWindow(CLOCK_MS);
    const kept = eventsInChartWindow(EVENTS, window).map((event) => event.id);
    assert.deepEqual(kept, [
      'mov-20261216-desk-note',
      'mov-20261221-etf-outflow',
      'mov-20261223-pce',
    ]);
    assert.equal(kept.includes('mov-20260910-ecb-raises-deposit-rate'), false);
    assert.equal(kept.includes('mov-20261029-lagarde-announces-she-will'), false);
  });

  it('skips a non-finite timestamp', () => {
    const window = defaultChartWindow(CLOCK_MS);
    assert.deepEqual(
      eventsInChartWindow([{ id: 'bad', timestampMs: Number.NaN }], window),
      []
    );
  });
});

describe('includeSelectedWindowEvent', () => {
  const window = defaultChartWindow(CLOCK_MS);

  it('adds the selected latest-past row when Key Movers hid it', () => {
    const filtered = EVENTS.filter((event) => event.id !== 'mov-20261221-etf-outflow');
    const windowed = eventsInChartWindow(filtered, window);
    const next = includeSelectedWindowEvent(
      windowed,
      EVENTS,
      'mov-20261221-etf-outflow',
      window
    );
    assert.equal(next.some((event) => event.id === 'mov-20261221-etf-outflow'), true);
    assert.equal(next.some((event) => event.id === 'mov-20260910-ecb-raises-deposit-rate'), false);
  });

  it('leaves the list unchanged when the selection is already present or outside the window', () => {
    const windowed = eventsInChartWindow(EVENTS, window);
    assert.deepEqual(
      includeSelectedWindowEvent(windowed, EVENTS, 'mov-20261221-etf-outflow', window),
      windowed
    );
    assert.deepEqual(
      includeSelectedWindowEvent(windowed, EVENTS, 'mov-20260910-ecb-raises-deposit-rate', window),
      windowed
    );
    assert.deepEqual(includeSelectedWindowEvent(windowed, EVENTS, null, window), windowed);
    assert.deepEqual(includeSelectedWindowEvent(windowed, EVENTS, 'missing', window), windowed);
  });
});

describe('networkChartWindow', () => {
  const landing = defaultChartWindow(CLOCK_MS);

  it('matches the chart landing window on a plain / load', () => {
    assert.deepEqual(networkChartWindow(landing, EVENTS[3]!.timestampMs), landing);
    assert.deepEqual(networkChartWindow(landing, null), landing);
    assert.deepEqual(networkChartWindow(landing, Number.NaN), landing);
  });

  it('centres the same ±7 day span as the chart for a ?event= deep link', () => {
    const oct = Date.UTC(2026, 9, 14, 12, 30, 0);
    const next = networkChartWindow(landing, oct);
    assert.deepEqual(next, defaultChartWindow(oct));
    assert.ok(next.minMs < oct && oct < next.maxMs);
    assert.ok(next.maxMs < landing.minMs);
  });
});

describe('networkFocusEventId', () => {
  const window = defaultChartWindow(CLOCK_MS);
  const windowed = eventsInChartWindow(EVENTS, window);

  it('centres on the selected latest past event, never the Sep/Oct ECB rows', () => {
    assert.equal(
      networkFocusEventId(windowed, 'mov-20261221-etf-outflow', CLOCK_MS, window),
      'mov-20261221-etf-outflow'
    );
    assert.notEqual(
      networkFocusEventId(EVENTS, null, CLOCK_MS, window),
      'mov-20260910-ecb-raises-deposit-rate'
    );
    assert.equal(networkFocusEventId(EVENTS, null, CLOCK_MS, window), 'mov-20261221-etf-outflow');
  });

  it('uses the deep-linked event when it is the selection', () => {
    const octWindow = defaultChartWindow(Date.UTC(2026, 9, 14, 12, 30, 0));
    const octEvents = eventsInChartWindow(
      [
        ...EVENTS,
        { id: 'mov-20261014-us-sept-cpi-0', timestampMs: Date.UTC(2026, 9, 14, 12, 30, 0) },
      ],
      octWindow
    );
    assert.equal(
      networkFocusEventId(octEvents, 'mov-20261014-us-sept-cpi-0', CLOCK_MS, octWindow),
      'mov-20261014-us-sept-cpi-0'
    );
  });

  it('falls back to the earliest upcoming event, then nothing', () => {
    const upcoming = [{ id: 'mov-20261223-pce', timestampMs: Date.UTC(2026, 11, 23, 13, 30, 0) }];
    assert.equal(networkFocusEventId(upcoming, null, CLOCK_MS, window), 'mov-20261223-pce');
    assert.equal(networkFocusEventId([], null, CLOCK_MS, window), null);
    const tied = [
      { id: 'mov-a', timestampMs: Date.UTC(2026, 11, 21, 21, 0, 0) },
      { id: 'mov-b', timestampMs: Date.UTC(2026, 11, 21, 21, 0, 0) },
    ];
    assert.equal(networkFocusEventId(tied, 'missing', CLOCK_MS, window), 'mov-b');
  });
});
