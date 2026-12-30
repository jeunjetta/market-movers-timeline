import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GRAPH_CACHE_CONTROL,
  acceptsGzip,
  etagMatches,
  gzipIfAccepted,
  mergeVaryHeader,
  payloadEtag,
  publicCacheHeaders,
} from '../server/http-cache.js';
import type http from 'node:http';

function req(headers: Record<string, string>): http.IncomingMessage {
  return { headers } as http.IncomingMessage;
}

describe('public read HTTP cache helpers (#191)', () => {
  it('builds a quoted sha1 ETag and matches If-None-Match', () => {
    const etag = payloadEtag('{"ok":true}');
    assert.match(etag, /^"[0-9a-f]{40}"$/);
    assert.equal(etagMatches(req({ 'if-none-match': etag }), etag), true);
    assert.equal(etagMatches(req({ 'if-none-match': `"other"` }), etag), false);
  });

  it('gzips JSON when the client accepts gzip and the body is large enough', () => {
    const payload = Buffer.from('x'.repeat(400));
    const encoded = gzipIfAccepted(req({ 'accept-encoding': 'gzip, deflate' }), payload);
    assert.equal(encoded.encoding, 'gzip');
    assert.ok(encoded.body.length < payload.length);
    const identity = gzipIfAccepted(req({}), payload);
    assert.equal(identity.encoding, undefined);
    assert.equal(acceptsGzip(req({ 'accept-encoding': 'br' })), false);
  });

  it('merges Origin and Accept-Encoding on Vary', () => {
    assert.equal(mergeVaryHeader('Origin', 'Accept-Encoding'), 'Origin, Accept-Encoding');
    assert.equal(mergeVaryHeader(undefined, 'Accept-Encoding'), 'Accept-Encoding');
    assert.equal(mergeVaryHeader('Origin, Accept-Encoding', 'Accept-Encoding'), 'Origin, Accept-Encoding');
  });

  it('exposes CDN cache headers beside Cache-Control', () => {
    const headers = publicCacheHeaders(GRAPH_CACHE_CONTROL, '"abc"');
    assert.equal(headers['Cache-Control'], GRAPH_CACHE_CONTROL);
    assert.equal(headers['CDN-Cache-Control'], GRAPH_CACHE_CONTROL);
    assert.equal(headers['Cloudflare-CDN-Cache-Control'], GRAPH_CACHE_CONTROL);
    assert.equal(headers.ETag, '"abc"');
  });
});
