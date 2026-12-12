import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMeta, readPackageVersion, resolveBuildVersion, withMeta } from '../server/build-meta.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

function dataset(overrides: Partial<MarketGraphDataset> = {}): MarketGraphDataset {
  return {
    version: 16,
    updatedAt: '2026-12-12T10:00:00.000Z',
    events: [],
    edges: [],
    entityProfiles: [],
    entityRelations: [],
    prices: [],
    sync: {
      sourceName: 'test',
      feedUrl: null,
      autoRefreshMinutes: 60,
      lastSyncedAt: null,
      lastSyncStatus: 'idle',
    },
    ...overrides,
  };
}

describe('resolveBuildVersion', () => {
  it('is just v<version> when the deploy exposes no build id', () => {
    assert.equal(resolveBuildVersion({}, '1.2.3'), 'v1.2.3');
  });

  it('prefers BUILD_SHA, then SHORT_SHA, then K_REVISION', () => {
    const env = { BUILD_SHA: 'abcdef1234567890', SHORT_SHA: 'zzzzzzz', K_REVISION: 'svc-00001-abc' };
    assert.equal(resolveBuildVersion(env, '1.0.0'), 'v1.0.0+abcdef1');
    assert.equal(resolveBuildVersion({ SHORT_SHA: '9f8e7d6', K_REVISION: 'svc-00001-abc' }, '1.0.0'), 'v1.0.0+9f8e7d6');
    assert.equal(resolveBuildVersion({ K_REVISION: 'svc-00001-abc' }, '1.0.0'), 'v1.0.0+svc-00001-abc');
  });

  it('strips the Cloud Run service prefix and unsafe characters', () => {
    assert.equal(
      resolveBuildVersion({ K_REVISION: 'marketmoverstimeline-00012-xyz', K_SERVICE: 'marketmoverstimeline' }, '1.0.0'),
      'v1.0.0+00012-xyz'
    );
    assert.equal(resolveBuildVersion({ BUILD_SHA: '  <b>x</b> ' }, '1.0.0'), 'v1.0.0+bxb');
    assert.equal(resolveBuildVersion({ BUILD_SHA: '   ' }, '1.0.0'), 'v1.0.0');
  });
});

describe('readPackageVersion', () => {
  it('reads package.json and falls back to 0.0.0', () => {
    assert.match(readPackageVersion(), /^\d+\.\d+\.\d+/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-pkg-'));
    try {
      assert.equal(readPackageVersion(path.join(dir, 'missing.json')), '0.0.0');
      const noVersion = path.join(dir, 'p.json');
      fs.writeFileSync(noVersion, '{}');
      assert.equal(readPackageVersion(noVersion), '0.0.0');
      fs.writeFileSync(noVersion, '{"version":"4.5.6"}');
      assert.equal(readPackageVersion(noVersion), '4.5.6');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildMeta', () => {
  it('uses the later of the last feed sync and the dataset update', () => {
    const synced = dataset({
      sync: { ...dataset().sync, lastSyncedAt: '2026-12-12T12:00:00.000Z', lastSyncStatus: 'ok' },
    });
    const meta = buildMeta({ dataset: synced, pricesFetchedAt: null, schemaVersion: 16, env: {}, packageVersion: '1.0.0' });
    assert.deepEqual(meta, {
      eventsSyncedAt: '2026-12-12T12:00:00.000Z',
      pricesFetchedAt: null,
      schemaVersion: 16,
      buildVersion: 'v1.0.0',
    });
    const edited = dataset({ updatedAt: '2026-12-13T01:00:00.000Z', sync: synced.sync });
    assert.equal(
      buildMeta({ dataset: edited, pricesFetchedAt: '2026-12-13T02:00:00Z', schemaVersion: 16, env: {} }).eventsSyncedAt,
      '2026-12-13T01:00:00.000Z'
    );
  });

  it('normalizes the price time and tolerates unparseable timestamps', () => {
    const bad = dataset({ updatedAt: 'not-a-date' });
    const meta = buildMeta({ dataset: bad, pricesFetchedAt: 'also-bad', schemaVersion: 16, env: {} });
    assert.equal(meta.pricesFetchedAt, null);
    assert.equal(meta.eventsSyncedAt, '1970-01-01T00:00:00.000Z');
    const ok = buildMeta({ dataset: dataset(), pricesFetchedAt: '2026-12-12T09:30:00+11:00', schemaVersion: 16, env: {} });
    assert.equal(ok.pricesFetchedAt, '2026-12-11T22:30:00.000Z');
  });

  it('withMeta keeps every dataset field and adds meta', () => {
    const base = dataset();
    const out = withMeta({ dataset: base, pricesFetchedAt: null, schemaVersion: 16, env: {}, packageVersion: '1.0.0' });
    assert.deepEqual({ ...out, meta: undefined }, { ...base, meta: undefined });
    assert.equal(out.meta?.schemaVersion, 16);
    assert.equal(base.meta, undefined);
  });
});
