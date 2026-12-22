import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_CHART_WINDOW_DAYS,
  chartWindowIncludingEvent,
  defaultChartWindow,
} from '../src/lib/chart-default-window.js';
import { addEasternDays, easternDayStart, easternParts } from '../src/lib/et-ticks.js';

const DAY = 86_400_000;

describe('defaultChartWindow', () => {
  it('covers today ±7 US Eastern calendar days from a fixed winter clock', () => {
    // 22 Dec 2026 08:46 EST
    const nowMs = Date.UTC(2026, 11, 22, 13, 46, 0);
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

  it('moves with the clock instead of staying on one month', () => {
    const december = defaultChartWindow(Date.UTC(2026, 11, 22, 17, 0, 0));
    const january = defaultChartWindow(Date.UTC(2027, 0, 5, 17, 0, 0));
    assert.ok(january.minMs > december.minMs);
    assert.ok(january.maxMs > december.maxMs);
  });
});

describe('chartWindowIncludingEvent', () => {
  const base = defaultChartWindow(Date.UTC(2026, 11, 22, 13, 46, 0));

  it('leaves the default window alone when the event is already inside it', () => {
    const inside = Date.UTC(2026, 11, 22, 16, 0, 0);
    assert.deepEqual(chartWindowIncludingEvent(base, inside), base);
  });

  it('expands the past edge so a deep-linked earlier event stays visible', () => {
    const earlier = Date.UTC(2026, 11, 3, 16, 0, 0);
    const next = chartWindowIncludingEvent(base, earlier);
    assert.equal(next.minMs, earlier - 2 * DAY);
    assert.equal(next.maxMs, base.maxMs);
    assert.ok(next.minMs < earlier && earlier < next.maxMs);
  });

  it('expands the future edge for a later deep-linked event', () => {
    const later = Date.UTC(2027, 1, 9, 15, 0, 0);
    const next = chartWindowIncludingEvent(base, later);
    assert.equal(next.minMs, base.minMs);
    assert.equal(next.maxMs, later + 2 * DAY);
  });

  it('ignores a non-finite event timestamp', () => {
    assert.deepEqual(chartWindowIncludingEvent(base, Number.NaN), base);
  });
});
