/**
 * In-memory prepared JSON for public graph and price reads.
 * A repeat request for the same data version reuses the serialized body,
 * gzip bytes, and ETag instead of rebuilding them.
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

const entries = new Map<string, CacheEntry>();

export function prepareJson(json: string, etagSeed?: string): PreparedJson {
  return {
    json,
    gzip: zlib.gzipSync(Buffer.from(json, 'utf8')),
    etag: payloadEtag(etagSeed ?? json),
  };
}

export function readPreparedJson(key: string, nowMs: number): PreparedJson | null {
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    entries.delete(key);
    return null;
  }
  return entry;
}

export function writePreparedJson(
  key: string,
  prepared: PreparedJson,
  nowMs: number,
  ttlMs: number
): void {
  if (ttlMs <= 0) return;
  entries.set(key, { ...prepared, expiresAtMs: nowMs + ttlMs });
}

export function clearPreparedJsonCache(): void {
  entries.clear();
}

/** Test helper: number of prepared responses still held. */
export function preparedJsonCacheSize(): number {
  return entries.size;
}
