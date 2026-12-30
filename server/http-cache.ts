/**
 * HTTP caching and gzip for public JSON reads.
 * Google frontends rewrite Cache-Control to private when they set GAESA, so
 * CDN headers carry the public policy through to Cloudflare.
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type http from 'node:http';

export const GRAPH_CACHE_CONTROL = 'public, max-age=15, stale-while-revalidate=120';
export const V3_READ_CACHE_CONTROL = 'public, max-age=15, stale-while-revalidate=120';

export function payloadEtag(payload: string | Buffer): string {
  return `"${crypto.createHash('sha1').update(payload).digest('hex')}"`;
}

export function acceptsGzip(req?: http.IncomingMessage): boolean {
  const header = req?.headers['accept-encoding'];
  if (typeof header !== 'string') return false;
  return /\bgzip\b/i.test(header);
}

export function etagMatches(req: http.IncomingMessage | undefined, etag: string): boolean {
  const header = req?.headers['if-none-match'];
  if (typeof header !== 'string' || !header.trim()) return false;
  return header.split(',').some((part) => part.trim() === etag || part.trim() === `W/${etag}`);
}

export function publicCacheHeaders(cacheControl: string, etag?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': cacheControl,
    'CDN-Cache-Control': cacheControl,
    'Cloudflare-CDN-Cache-Control': cacheControl,
  };
  if (etag) headers.ETag = etag;
  return headers;
}

export function gzipIfAccepted(
  req: http.IncomingMessage | undefined,
  payload: Buffer
): { body: Buffer; encoding?: 'gzip' } {
  if (!acceptsGzip(req) || payload.length < 256) return { body: payload };
  return { body: zlib.gzipSync(payload), encoding: 'gzip' };
}
