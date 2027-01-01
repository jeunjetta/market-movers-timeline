/**
 * In-memory prepared JSON for public graph and price reads.
 * A repeat request for the same data version reuses the serialized body,
 * gzip bytes, and ETag instead of rebuilding them.
 * The map is capped so public price query strings cannot grow memory without limit.
 */

import zlib from 'node:zlib';
import { payloadEtag } from './http-cache.js';

export interface PreparedJson {
  json: string;
  gzip: Buffer;
  etag: string;
}

interface CacheEntry extends PreparedJson {
  expiresAtMs: number;
}

/** Oldest entries drop once the prepared cache reaches this many keys. */
export const PREPARED_JSON_CACHE_LIMIT = 128;

const entries = new Map<string, CacheEntry>();

export function prepareJson(json: string, etagSeed?: string): PreparedJson {
  return {
    json,
    gzip: zlib.gzipSync(Buffer.from(json, 'utf8')),
    etag: payloadEtag(etagSeed ?? json),
  };
}

function dropExpired(nowMs: number): void {
  for (const [key, entry] of entries) {
    if (entry.expiresAtMs <= nowMs) entries.delete(key);
  }
}

function dropOldest(): void {
  const oldest = entries.keys().next().value;
  if (oldest !== undefined) entries.delete(oldest);
}

export function readPreparedJson(key: string, nowMs: number): PreparedJson | null {
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    entries.delete(key);
    return null;
  }
  entries.delete(key);
  entries.set(key, entry);
  return entry;
}

export function writePreparedJson(
  key: string,
  prepared: PreparedJson,
  nowMs: number,
  ttlMs: number
): void {
  if (ttlMs <= 0) return;
  dropExpired(nowMs);
  entries.delete(key);
  while (entries.size >= PREPARED_JSON_CACHE_LIMIT) dropOldest();
  entries.set(key, { ...prepared, expiresAtMs: nowMs + ttlMs });
}

export function clearPreparedJsonCache(): void {
  entries.clear();
}

/** Test helper: number of prepared responses still held. */
export function preparedJsonCacheSize(): number {
  return entries.size;
}
