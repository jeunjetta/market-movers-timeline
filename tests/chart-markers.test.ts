import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  eventChartAriaLabel,
  eventChartLabel,
  eventIsFuture,
  mapEventsToChartGraphics,
  snapMarkerTimeMs,
} from '../src/lib/chart-markers.js';

const T0 = Date.UTC(2026, 11, 20, 16, 0, 0);
const HOUR = 3_600_000;

describe('eventChartLabel', () => {
  it('uses short text and never the long summary', () => {
    assert.equal(
      eventChartLabel({
        id: 'm-1',
        title: 'NSA statement',
        summary: 'NSA/CISA/ONCD joint statement on post-quantum cryptography and a much longer note',
        timestampMs: T0,
      }),
      'NSA statement'
    );
  });

  it('falls back to shortLabel when title is blank', () => {
    assert.equal(
      eventChartLabel({ id: 'm-1', title: '  ', shortLabel: 'Desk note', timestampMs: T0 }),
      'Desk note'
    );
  });

  it('truncates long text at a word boundary when short text is missing', () => {
    const summary =
      'Desk note inside the default chart window covering the latest Coinbase session and the next scheduled catalyst';
    const label = eventChartLabel({
      id: 'm-1',
      title: '  ',
      shortLabel: '',
      summary,
      timestampMs: T0,
    });
    assert.equal(label.endsWith('…'), true);
    assert.equal(summary.startsWith(label.slice(0, -1)), true);
    assert.equal(label.includes('catalyst'), false);
  });
});

describe('mapEventsToChartGraphics', () => {
  const window = { minMs: T0 - HOUR, maxMs: T0 + 6 * HOUR };

  it('maps a point event to a marker with the short label', () => {
    const graphics = mapEventsToChartGraphics(
      [{ id: 'm-nsa', title: 'NSA statement', summary: 'Long text that must not appear', timestampMs: T0 }],
      window.minMs,
      window.maxMs
    );
    assert.deepEqual(graphics.markers, [
      { eventId: 'm-nsa', timeMs: T0, label: 'NSA statement', future: false, expected: false },
    ]);
    assert.deepEqual(graphics.bands, []);
  });

  it('maps a range event to a see-through band and a start marker', () => {
    const graphics = mapEventsToChartGraphics(
      [
        {
          id: 'm-range',
          title: 'Maintenance window',
          timestampMs: T0,
          endTimestampMs: T0 + 3 * HOUR,
        },
      ],
      window.minMs,
      window.maxMs
    );
    assert.equal(graphics.markers[0]!.eventId, 'm-range');
    assert.deepEqual(graphics.bands, [
      {
        eventId: 'm-range',
        startMs: T0,
        endMs: T0 + 3 * HOUR,
        label: 'Maintenance window',
      },
    ]);
  });

  it('treats a missing or equal end time as a point event', () => {
    const graphics = mapEventsToChartGraphics(
      [
        { id: 'a', title: 'Point', timestampMs: T0, endTimestampMs: T0 },
        { id: 'b', title: 'Open', timestampMs: T0 + HOUR, endTimestampMs: null },
      ],
      window.minMs,
      window.maxMs
    );
    assert.equal(graphics.markers.length, 2);
    assert.equal(graphics.bands.length, 0);
  });

  it('drops events outside the window and events with no short text', () => {
    const graphics = mapEventsToChartGraphics(
      [
        { id: 'out', title: 'Earlier', timestampMs: T0 - 10 * HOUR },
        { id: 'blank', title: ' ', timestampMs: T0 },
      ],
      window.minMs,
      window.maxMs
    );
    assert.deepEqual(graphics, { markers: [], bands: [] });
  });

  it('returns empty graphics for an inverted window', () => {
    assert.deepEqual(mapEventsToChartGraphics([{ id: 'a', title: 'A', timestampMs: T0 }], T0 + 1, T0), {
      markers: [],
      bands: [],
    });
  });

  it('keeps a range that starts before the window when the end still overlaps', () => {
    const graphics = mapEventsToChartGraphics(
      [{ id: 'span', title: 'Span', timestampMs: T0 - 4 * HOUR, endTimestampMs: T0 + HOUR }],
      window.minMs,
      window.maxMs
    );
    assert.equal(graphics.markers[0]!.eventId, 'span');
    assert.equal(graphics.bands[0]!.startMs, window.minMs);
    assert.equal(graphics.bands[0]!.endMs, T0 + HOUR);
  });

  it('skips events with a missing id or a non-finite start', () => {
    const graphics = mapEventsToChartGraphics(
      [
        { id: '', title: 'No id', timestampMs: T0 },
        { id: 'bad', title: 'Bad time', timestampMs: Number.NaN },
      ],
      window.minMs,
      window.maxMs
    );
    assert.deepEqual(graphics, { markers: [], bands: [] });
  });
});

describe('future chart markers', () => {
  it('flags a future event and marks a future forecast Expected', () => {
    const nowMs = T0;
    const graphics = mapEventsToChartGraphics(
      [
        { id: 'past', title: 'Happened', timestampMs: T0 - HOUR },
        { id: 'soon', title: 'Scheduled catalyst', timestampMs: T0 + HOUR },
        { id: 'call', title: 'BTC close above the prior week high', timestampMs: T0 + 2 * HOUR, isForecast: true },
      ],
      T0 - 2 * HOUR,
      T0 + 3 * HOUR,
      nowMs
    );
    assert.equal(graphics.markers.find((marker) => marker.eventId === 'past')?.future, false);
    assert.equal(graphics.markers.find((marker) => marker.eventId === 'soon')?.future, true);
    assert.equal(graphics.markers.find((marker) => marker.eventId === 'soon')?.expected, false);
    assert.equal(graphics.markers.find((marker) => marker.eventId === 'call')?.expected, true);
    assert.equal(graphics.markers.find((marker) => marker.eventId === 'call')?.label, 'BTC close above the prior week high');
  });

  it('keeps movers text verbatim and adds Expected only on the aria label', () => {
    assert.equal(eventIsFuture(T0 + 1, T0), true);
    assert.equal(eventIsFuture(T0, T0), false);
    assert.equal(
      eventChartAriaLabel(
        { id: 'call', title: 'BTC close above the prior week high', timestampMs: T0 + HOUR, isForecast: true },
        T0
      ),
      'BTC close above the prior week high, Expected'
    );
    assert.equal(
      eventChartAriaLabel({ id: 'past', title: 'Outcome pending', timestampMs: T0 - HOUR, isForecast: true }, T0),
      'Outcome pending'
    );
  });
});

describe('snapMarkerTimeMs', () => {
  it('snaps to the nearest bar and prefers the earlier bar on a tie', () => {
    assert.equal(snapMarkerTimeMs(T0 + 10, [T0, T0 + HOUR]), T0);
    assert.equal(snapMarkerTimeMs(T0 + HOUR / 2, [T0, T0 + HOUR]), T0);
    assert.equal(snapMarkerTimeMs(T0, []), null);
  });
});
