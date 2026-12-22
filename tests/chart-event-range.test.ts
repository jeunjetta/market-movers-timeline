import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapV3ToDataset } from '../src/lib/v3-dataset-map.js';

describe('v3 range events on the dataset', () => {
  it('keeps end_at as endTimestampMs and does not turn price_move rows into events', () => {
    const start = Date.parse('2026-12-20T15:00:00Z');
    const end = Date.parse('2026-12-20T18:00:00Z');
    const dataset = mapV3ToDataset({
      movers: [
        {
          id: 'm-range',
          start_at: start,
          end_at: end,
          short_text: 'Maintenance window',
          long_text: 'A much longer description that must stay off the chart label',
          type: 'announcement',
        },
        {
          id: 'm-point',
          start_at: start + 3_600_000,
          end_at: start + 3_600_000,
          short_text: 'Point print',
          long_text: 'Point print details',
          type: 'announcement',
        },
      ],
      priceMoves: [
        {
          id: 'pm-1',
          ticker: 'BTC-USD',
          price_delta_pct: -2.5,
        },
      ],
      edges: [
        {
          id: 'e-move',
          from_id: 'pm-1',
          from_type: 'price_move',
          to_id: 'm-range',
          to_type: 'mover',
          type: 'triggered_by',
        },
      ],
      actors: [],
      sources: [],
      verified: [],
      eventGroups: [],
      priceBars: [{ tsMs: start, close: 90_000 }],
      nowMs: end + 3_600_000,
    });

    const range = dataset.events.find((event) => event.id === 'm-range');
    const point = dataset.events.find((event) => event.id === 'm-point');
    assert.equal(range?.title, 'Maintenance window');
    assert.equal(range?.endTimestampMs, end);
    assert.equal(point?.endTimestampMs, null);
    assert.equal(dataset.events.some((event) => event.id === 'pm-1'), false);
    assert.equal(range?.priceMoves[0]?.id, 'pm-1');
  });
});
