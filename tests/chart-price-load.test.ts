import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chartPriceLoadState } from '../src/lib/chart-price-load.js';

describe('chart price load state', () => {
  it('stays loading until both hourly and daily fetches finish', () => {
    assert.equal(chartPriceLoadState(null, null, 0), 'loading');
    assert.equal(chartPriceLoadState([], null, 0), 'loading');
    assert.equal(chartPriceLoadState(null, [], 0), 'loading');
  });

  it('keeps a fallback plot ready while the ticker fetch is still in flight', () => {
    assert.equal(chartPriceLoadState(null, null, 12), 'ready');
  });

  it('shows empty only after a completed fetch with zero bars', () => {
    assert.equal(chartPriceLoadState([], [], 0), 'empty');
    assert.equal(chartPriceLoadState([{ tsMs: 1 }], [], 4), 'ready');
  });
});
