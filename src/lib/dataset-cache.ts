/**
 * Repeat-visit cache for the public timeline dataset.
 * First paint can reuse the last full payload, then the client revalidates
 * with ETag / `updatedAt` and merges the fresh copy.
 */

import type { MarketGraphDataset } from '../types/market-graph.js';

export const DATASET_CACHE_KEY = 'mmt.dataset.v1';

export interface DatasetCacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface CachedDatasetRecord {
  etag: string | null;
  updatedAt: string;
  dataset: MarketGraphDataset;
}

function defaultStorage(): DatasetCacheStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isDataset(value: unknown): value is MarketGraphDataset {
  if (!value || typeof value !== 'object') return false;
  const dataset = value as Partial<MarketGraphDataset>;
  return Array.isArray(dataset.events) && Array.isArray(dataset.prices) && typeof dataset.updatedAt === 'string';
}

export function readDatasetCache(
  storage: DatasetCacheStorage | null = defaultStorage()
): CachedDatasetRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(DATASET_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedDatasetRecord>;
    if (!parsed || typeof parsed.updatedAt !== 'string' || !isDataset(parsed.dataset)) return null;
    return {
      etag: typeof parsed.etag === 'string' ? parsed.etag : null,
      updatedAt: parsed.updatedAt,
      dataset: parsed.dataset,
    };
  } catch {
    return null;
  }
}

export function writeDatasetCache(
  dataset: MarketGraphDataset,
  etag: string | null = null,
  storage: DatasetCacheStorage | null = defaultStorage()
): void {
  if (!storage) return;
  if (dataset.detail === 'summary') return;
  try {
    const record: CachedDatasetRecord = {
      etag,
      updatedAt: dataset.updatedAt,
      dataset,
    };
    storage.setItem(DATASET_CACHE_KEY, JSON.stringify(record));
  } catch {
    // Quota or private-mode failures leave the next visit on the network path.
  }
}

export function clearDatasetCache(storage: DatasetCacheStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(DATASET_CACHE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/** Keep the cached dataset when the server says nothing changed. */
export function mergeDatasetDelta(
  cached: MarketGraphDataset | null,
  incoming: MarketGraphDataset | { unchanged: true; updatedAt: string }
): MarketGraphDataset | null {
  if ('unchanged' in incoming && incoming.unchanged) {
    if (cached && cached.updatedAt === incoming.updatedAt) return cached;
    return cached;
  }
  return incoming as MarketGraphDataset;
}
