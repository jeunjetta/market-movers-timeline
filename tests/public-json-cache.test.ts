import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  PREPARED_JSON_CACHE_LIMIT,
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

  it('drops expired entries on write and stays within the entry cap', () => {
    writePreparedJson('prices:old', prepareJson('{"series":[1]}'), 1_000, 100);
    writePreparedJson('prices:fresh', prepareJson('{"series":[2]}'), 1_200, 5_000);
    assert.equal(readPreparedJson('prices:old', 1_200), null);
    assert.equal(preparedJsonCacheSize(), 1);

    const prepared = prepareJson('{"ok":true}');
    for (let i = 0; i < PREPARED_JSON_CACHE_LIMIT + 25; i += 1) {
      writePreparedJson(`prices:${i}`, prepared, 2_000, 5_000);
    }
    assert.equal(preparedJsonCacheSize(), PREPARED_JSON_CACHE_LIMIT);
    assert.equal(readPreparedJson('prices:0', 2_000), null);
    assert.equal(readPreparedJson(`prices:${PREPARED_JSON_CACHE_LIMIT + 24}`, 2_000)?.json, '{"ok":true}');
  });
});
