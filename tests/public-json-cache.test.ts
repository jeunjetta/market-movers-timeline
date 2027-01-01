import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  clearPreparedJsonCache,
  prepareJson,
  preparedJsonCacheSize,
  readPreparedJson,
  writePreparedJson,
} from '../server/public-json-cache.js';

describe('prepared public JSON cache (#226)', () => {
  afterEach(() => {
    clearPreparedJsonCache();
  });

  it('reuses a prepared body until its TTL ends', () => {
    const prepared = prepareJson('{"ok":true}', 'summary:abc');
    writePreparedJson('graph:summary', prepared, 1_000, 5_000);
    const hit = readPreparedJson('graph:summary', 2_000);
    assert.equal(hit?.json, '{"ok":true}');
    assert.equal(hit?.etag, prepared.etag);
    assert.ok((hit?.gzip.length ?? 0) > 0);
    assert.equal(readPreparedJson('graph:summary', 6_000), null);
    assert.equal(preparedJsonCacheSize(), 0);
  });

  it('does not store a response when the TTL is zero', () => {
    writePreparedJson('prices:q', prepareJson('{"series":[]}'), 1_000, 0);
    assert.equal(readPreparedJson('prices:q', 1_000), null);
  });
});
