import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchChartWindow } from '../src/lib/chart-search-window.js';

const DAY = 86400 * 1000;
const liveCutoffMs = Date.UTC(2026, 11, 14, 16, 0, 0);
const upcomingStartMs = Date.UTC(2026, 11, 15);
const liveEndMs = liveCutoffMs + 6 * 60 * 60 * 1000;
const bounds = { liveCutoffMs, upcomingStartMs, liveEndMs };

describe('searchChartWindow', () => {
  it('returns null when nothing matches', () => {
    assert.equal(searchChartWindow([], bounds), null);
  });

  it('pads historical matches and keeps a late match inside the live range', () => {
    const start = Date.UTC(2026, 11, 4, 18, 0, 0);
    const end = start + 28 * 60 * 1000;
    const pad = Math.max(2 * DAY, (end - start) * 0.14);
    assert.deepEqual(searchChartWindow([{ timestampMs: start }, { timestampMs: end }], bounds), {
      minMs: start - pad,
      maxMs: end + pad,
    });

    const nearEnd = searchChartWindow([{ timestampMs: liveCutoffMs }], bounds);
    assert.equal(nearEnd?.minMs, liveCutoffMs - 2 * DAY);
    assert.equal(nearEnd?.maxMs, liveEndMs);
  });

  it('keeps upcoming matches after the live cutoff', () => {
    const event = Date.UTC(2027, 1, 9, 15, 0, 0);
    assert.deepEqual(searchChartWindow([{ timestampMs: event }], bounds), {
      minMs: event - 5 * DAY,
      maxMs: event + 5 * DAY,
    });

    const soon = Date.UTC(2026, 11, 14, 20, 0, 0);
    const close = searchChartWindow([{ timestampMs: soon }], bounds);
    assert.equal(close?.minMs, upcomingStartMs);
    assert.equal(close?.maxMs, soon + 5 * DAY);
  });

  it('pads a mixed historical and upcoming set on both sides', () => {
    const start = Date.UTC(2026, 11, 4, 18, 0, 0);
    const end = Date.UTC(2027, 1, 9, 15, 0, 0);
    const pad = Math.max(2 * DAY, (end - start) * 0.14);
    assert.deepEqual(searchChartWindow([{ timestampMs: end }, { timestampMs: start }], bounds), {
      minMs: start - pad,
      maxMs: end + pad,
    });
  });
});
