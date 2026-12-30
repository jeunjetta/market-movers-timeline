import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DATASET_CACHE_KEY,
  clearDatasetCache,
  mergeDatasetDelta,
  readDatasetCache,
  writeDatasetCache,
  type DatasetCacheStorage,
} from '../src/lib/dataset-cache.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

class MemoryStorage implements DatasetCacheStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function dataset(updatedAt: string, detail?: 'summary' | 'full'): MarketGraphDataset {
  return {
    version: 18,
    updatedAt,
    detail,
    events: [],
    edges: [],
    entityProfiles: [],
    entityRelations: [],
    prices: [],
    sync: {
      sourceName: 'v3',
      feedUrl: null,
      autoRefreshMinutes: 0,
      lastSyncedAt: null,
      lastSyncStatus: 'idle',
    },
  };
}

describe('client dataset cache and delta merge (#191)', () => {
  it('round-trips a full dataset and ignores a coarse summary write', () => {
    const storage = new MemoryStorage();
    writeDatasetCache(dataset('2026-12-30T00:00:00.000Z', 'summary'), '"abc"', storage);
    assert.equal(readDatasetCache(storage), null);

    writeDatasetCache(dataset('2026-12-30T01:00:00.000Z', 'full'), '"etag-1"', storage);
    const cached = readDatasetCache(storage);
    assert.equal(cached?.updatedAt, '2026-12-30T01:00:00.000Z');
    assert.equal(cached?.etag, '"etag-1"');
    assert.equal(storage.getItem(DATASET_CACHE_KEY)?.includes('etag-1'), true);
  });

  it('keeps the cached dataset when the server reports unchanged', () => {
    const cached = dataset('2026-12-30T01:00:00.000Z', 'full');
    const merged = mergeDatasetDelta(cached, { unchanged: true, updatedAt: cached.updatedAt });
    assert.equal(merged, cached);
    const fresh = dataset('2026-12-30T02:00:00.000Z', 'full');
    assert.equal(mergeDatasetDelta(cached, fresh)?.updatedAt, fresh.updatedAt);
  });

  it('returns null for corrupt cache records', () => {
    const storage = new MemoryStorage();
    storage.setItem(DATASET_CACHE_KEY, '{not json');
    assert.equal(readDatasetCache(storage), null);
    storage.setItem(DATASET_CACHE_KEY, JSON.stringify({ updatedAt: 'x', dataset: { events: [] } }));
    assert.equal(readDatasetCache(storage), null);
  });

  it('clears a stored record and keeps cache when unchanged even if the clock moved', () => {
    const storage = new MemoryStorage();
    writeDatasetCache(dataset('2026-12-30T01:00:00.000Z', 'full'), '"etag-1"', storage);
    clearDatasetCache(storage);
    assert.equal(readDatasetCache(storage), null);
    const cached = dataset('2026-12-30T01:00:00.000Z', 'full');
    assert.equal(
      mergeDatasetDelta(cached, { unchanged: true, updatedAt: '2026-12-30T02:00:00.000Z' }),
      cached
    );
  });
});
