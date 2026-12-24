import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_CHART_WINDOW_DAYS,
  chartWindowIncludingEvent,
  defaultChartWindow,
  defaultLandingEventId,
  formatChartWindowEtLabel,
  latestEventIdInWindow,
  selectionChartWindow,
} from '../src/lib/chart-default-window.js';
import { addEasternDays, easternDayStart, easternParts } from '../src/lib/et-ticks.js';

const DAY = 86_400_000;
/** 22 Dec 2026 08:46 EST — fixed clock for landing-window tests. */
const CLOCK_MS = Date.UTC(2026, 11, 22, 13, 46, 0);

describe('defaultChartWindow', () => {
  it('covers today ±7 US Eastern calendar days from a fixed winter clock', () => {
    const nowMs = CLOCK_MS;
    const window = defaultChartWindow(nowMs);
    const start = easternParts(window.minMs);
    const end = easternParts(window.maxMs);

    assert.equal(DEFAULT_CHART_WINDOW_DAYS, 7);
    assert.equal(window.minMs, easternDayStart(addEasternDays(nowMs, -7)));
    assert.equal(window.maxMs, addEasternDays(nowMs, 8) - 1);
    assert.deepEqual(start, { year: 2026, month: 12, day: 15, hour: 0, minute: 0, zone: 'EST' });
    assert.equal(end?.year, 2026);
    assert.equal(end?.month, 12);
    assert.equal(end?.day, 29);
    assert.equal(end?.zone, 'EST');
    assert.ok(window.minMs < nowMs && nowMs < window.maxMs);
    assert.ok(window.maxMs - window.minMs > 14 * DAY);
    assert.ok(window.maxMs - window.minMs < 16 * DAY);
  });

  it('uses the current Eastern date in summer, not a hard-coded month', () => {
    // 4 Jul 2026 12:00 EDT
    const nowMs = Date.UTC(2026, 6, 4, 16, 0, 0);
    const window = defaultChartWindow(nowMs);
    const start = easternParts(window.minMs);
    const end = easternParts(window.maxMs);

    assert.deepEqual(start, { year: 2026, month: 6, day: 27, hour: 0, minute: 0, zone: 'EDT' });
    assert.equal(end?.month, 7);
    assert.equal(end?.day, 11);
    assert.equal(end?.zone, 'EDT');
    assert.notEqual(window.minMs, Date.UTC(2026, 8, 1));
  });

  it('labels the window from the frozen clock in US Eastern, not a hard-coded month', () => {
    const winter = defaultChartWindow(Date.UTC(2026, 11, 22, 13, 46, 0));
    const summer = defaultChartWindow(Date.UTC(2026, 6, 4, 16, 0, 0));
    assert.equal(formatChartWindowEtLabel(winter), '15 Dec – 29 Dec 2026 ET');
    assert.equal(formatChartWindowEtLabel(summer), '27 Jun – 11 Jul 2026 ET');
    assert.equal(formatChartWindowEtLabel({ minMs: Number.NaN, maxMs: Number.NaN }), 'US Eastern window');
  });

  it('keeps a year-crossing window readable in ET', () => {
    const window = defaultChartWindow(Date.UTC(2026, 11, 31, 17, 0, 0));
    assert.equal(formatChartWindowEtLabel(window), '24 Dec 2026 – 7 Jan 2027 ET');
  });

  it('moves with the clock instead of staying on one month', () => {
    const december = defaultChartWindow(Date.UTC(2026, 11, 22, 17, 0, 0));
    const january = defaultChartWindow(Date.UTC(2027, 0, 5, 17, 0, 0));
    assert.ok(january.minMs > december.minMs);
    assert.ok(january.maxMs > december.maxMs);
  });
});

describe('chartWindowIncludingEvent', () => {
  const base = defaultChartWindow(CLOCK_MS);

  it('leaves the default window alone when the event is already inside it', () => {
    const inside = Date.UTC(2026, 11, 22, 16, 0, 0);
    assert.deepEqual(chartWindowIncludingEvent(base, inside), base);
  });

  it('centres a ±7 day window on an earlier deep-linked v3 mov- event', () => {
    const earlier = Date.UTC(2026, 9, 14, 12, 30, 0); // mov-20261014-us-sept-cpi-0
    const next = chartWindowIncludingEvent(base, earlier);
    const centred = defaultChartWindow(earlier);
    const start = easternParts(next.minMs);
    const end = easternParts(next.maxMs);

    assert.deepEqual(next, centred);
    assert.ok(next.minMs < earlier && earlier < next.maxMs);
    assert.equal(start?.month, 10);
    assert.equal(start?.day, 7);
    assert.equal(end?.month, 10);
    assert.equal(end?.day, 21);
    assert.ok(Math.abs(earlier - (next.minMs + next.maxMs) / 2) < 2 * DAY);
    assert.ok(next.maxMs < base.minMs);
    assert.ok(next.maxMs - next.minMs < 16 * DAY);
  });

  it('centres a ±7 day window on a later deep-linked event', () => {
    const later = Date.UTC(2027, 0, 8, 15, 0, 0);
    const next = chartWindowIncludingEvent(base, later);
    assert.deepEqual(next, defaultChartWindow(later));
    assert.ok(next.minMs > base.maxMs);
    assert.ok(later >= next.minMs && later <= next.maxMs);
    assert.ok(Math.abs(later - (next.minMs + next.maxMs) / 2) < 2 * DAY);
  });

  it('ignores a non-finite event timestamp', () => {
    assert.deepEqual(chartWindowIncludingEvent(base, Number.NaN), base);
  });
});

describe('selectionChartWindow', () => {
  it('keeps the page-load window when nothing is selected or the event is inside it', () => {
    const landing = defaultChartWindow(CLOCK_MS);
    assert.deepEqual(selectionChartWindow(CLOCK_MS, null), landing);
    assert.deepEqual(selectionChartWindow(CLOCK_MS, Date.UTC(2026, 11, 22, 16, 0, 0)), landing);
  });

  it('centres the same ±7 day span when a later selection sits outside the landing window', () => {
    const cpiMs = Date.UTC(2026, 9, 14, 12, 30, 0);
    const next = selectionChartWindow(CLOCK_MS, cpiMs);
    assert.deepEqual(next, defaultChartWindow(cpiMs));
    assert.ok(next.maxMs < defaultChartWindow(CLOCK_MS).minMs);
  });

  it('stretches the selection window to include an earlier linked cause', () => {
    const selectedMs = Date.UTC(2026, 11, 16, 12, 30, 0);
    const causeMs = Date.UTC(2026, 11, 1, 15, 0, 0);
    const next = selectionChartWindow(CLOCK_MS, selectedMs, [causeMs]);
    assert.ok(next.minMs <= causeMs);
    assert.ok(causeMs >= next.minMs && causeMs <= next.maxMs);
    assert.ok(selectedMs >= next.minMs && selectedMs <= next.maxMs);
  });
});

describe('defaultLandingEventId', () => {
  const window = defaultChartWindow(CLOCK_MS);
  const events = [
    { id: 'mov-20261203-nsa-cisa-oncd-joint', timestampMs: Date.UTC(2026, 11, 3, 16, 0, 0) },
    { id: 'mov-20261216-desk-note', timestampMs: Date.UTC(2026, 11, 16, 15, 0, 0) },
    { id: 'mov-20261222-session-print', timestampMs: Date.UTC(2026, 11, 22, 12, 0, 0) },
    { id: 'mov-20261222-at-clock', timestampMs: CLOCK_MS },
    { id: 'mov-20261224-scheduled-catalyst', timestampMs: Date.UTC(2026, 11, 24, 15, 0, 0) },
    { id: 'mov-20270108-future-print', timestampMs: Date.UTC(2027, 0, 8, 15, 0, 0) },
  ];

  it('selects the latest v3 mov- event at or before the frozen clock', () => {
    assert.equal(defaultLandingEventId(events, CLOCK_MS), 'mov-20261222-at-clock');
    assert.notEqual(defaultLandingEventId(events, CLOCK_MS), 'mov-20261224-scheduled-catalyst');
    assert.equal(latestEventIdInWindow(events, window), 'mov-20261224-scheduled-catalyst');
  });

  it('falls back to the earliest upcoming event when the window has no past events', () => {
    const upcomingOnly = [
      { id: 'mov-20261224-scheduled-catalyst', timestampMs: Date.UTC(2026, 11, 24, 15, 0, 0) },
      { id: 'mov-20261223-sooner', timestampMs: Date.UTC(2026, 11, 23, 15, 0, 0) },
      { id: 'mov-20270108-future-print', timestampMs: Date.UTC(2027, 0, 8, 15, 0, 0) },
    ];
    assert.equal(defaultLandingEventId(upcomingOnly, CLOCK_MS), 'mov-20261223-sooner');
  });

  it('does not select an event that sits outside the default window', () => {
    assert.notEqual(defaultLandingEventId(events, CLOCK_MS), 'mov-20261203-nsa-cisa-oncd-joint');
    assert.equal(
      latestEventIdInWindow(
        [{ id: 'mov-20261203-nsa-cisa-oncd-joint', timestampMs: Date.UTC(2026, 11, 3, 16, 0, 0) }],
        window
      ),
      null
    );
  });

  it('selects nothing when the default window is empty', () => {
    const emptyClock = Date.UTC(2030, 5, 15, 16, 0, 0);
    assert.equal(defaultLandingEventId(events, emptyClock), null);
    assert.equal(defaultLandingEventId([], CLOCK_MS), null);
  });

  it('skips a non-finite timestamp and keeps the higher id on a tie', () => {
    const tiedPast = [
      { id: 'mov-a', timestampMs: Date.UTC(2026, 11, 22, 12, 0, 0) },
      { id: 'mov-b', timestampMs: Date.UTC(2026, 11, 22, 12, 0, 0) },
      { id: 'mov-bad', timestampMs: Number.NaN },
    ];
    const tiedUpcoming = [
      { id: 'mov-c', timestampMs: Date.UTC(2026, 11, 23, 15, 0, 0) },
      { id: 'mov-d', timestampMs: Date.UTC(2026, 11, 23, 15, 0, 0) },
    ];
    assert.equal(latestEventIdInWindow(tiedPast, window), 'mov-b');
    assert.equal(defaultLandingEventId(tiedPast, CLOCK_MS), 'mov-b');
    assert.equal(defaultLandingEventId(tiedUpcoming, CLOCK_MS), 'mov-d');
  });
});
