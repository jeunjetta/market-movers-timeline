import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeRealCandlesWithSheetPrices } from '../server/btc-price-feed.js';

describe('mergeRealCandlesWithSheetPrices', () => {
  it('replaces an exact timestamp, drops cheap quotes, and keeps nearby candles', () => {
    const candleTs = Date.UTC(2026, 11, 4, 18, 0);
    const merged = mergeRealCandlesWithSheetPrices(
      [
        { date: '2026-12-04', timestampMs: candleTs, btc: 60000 },
        { date: '2026-12-04', timestampMs: candleTs + 60 * 60 * 1000, btc: 59000 },
      ],
      [
        { date: '2026-12-04', timestampMs: candleTs, btc: 61000, eventId: 'exact' },
        { date: '2026-12-04', timestampMs: candleTs + 4 * 60 * 1000, btc: 60500, eventId: 'nearby' },
        { date: '2026-12-04', timestampMs: candleTs + 2 * 60 * 1000, btc: 999, eventId: 'cheap' },
      ]
    );
    assert.deepEqual(
      merged.map((point) => point.btc),
      [61000, 60500, 59000]
    );
    assert.equal(merged[0]?.eventId, 'exact');
    assert.equal(mergeRealCandlesWithSheetPrices([], [{ date: '2026-12-04', timestampMs: 10, btc: 1000 }]).length, 0);
  });
});
