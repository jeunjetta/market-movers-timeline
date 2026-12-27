import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isGreenOrTeal, isOrangeOrYellow } from '../src/lib/chrome-palette.js';
import {
  consumeMarketGraphPrefetch,
  resetMarketGraphPrefetch,
  shouldConnectDatasetStream,
  startMarketGraphPrefetch,
  type GraphFetcher,
} from '../src/lib/initial-load.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sampleDataset(version = 3): MarketGraphDataset {
  return {
    version,
    updatedAt: '2026-12-27T00:00:00.000Z',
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

describe('initial-load prefetch and shell (#191)', () => {
  afterEach(() => {
    resetMarketGraphPrefetch();
  });

  it('starts one boot prefetch, consumes it once, and fetches fresh afterwards', async () => {
    let calls = 0;
    const fetcher: GraphFetcher = async (url) => {
      calls += 1;
      assert.equal(url, '/api/market/graph');
      return { ok: true, status: 200, json: async () => sampleDataset(calls) };
    };

    startMarketGraphPrefetch(fetcher);
    startMarketGraphPrefetch(fetcher);
    assert.equal(calls, 1);

    const first = await consumeMarketGraphPrefetch(fetcher);
    assert.equal(first.version, 1);
    assert.equal(calls, 1);

    const second = await consumeMarketGraphPrefetch(fetcher);
    assert.equal(second.version, 2);
    assert.equal(calls, 2);
  });

  it('propagates HTTP and network errors cleanly without unhandled rejections', async () => {
    const httpErrorFetcher: GraphFetcher = async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'v3 dataset unavailable' }),
    });
    startMarketGraphPrefetch(httpErrorFetcher);
    await assert.rejects(() => consumeMarketGraphPrefetch(httpErrorFetcher), /HTTP 503/);

    const networkErrorFetcher: GraphFetcher = async () => {
      throw new Error('offline');
    };
    startMarketGraphPrefetch(networkErrorFetcher);
    await assert.rejects(() => consumeMarketGraphPrefetch(networkErrorFetcher), /offline/);

    const nonErrorFetcher: GraphFetcher = async () => {
      throw 'boom';
    };
    await assert.rejects(() => consumeMarketGraphPrefetch(nonErrorFetcher), /Unable to load market graph/);
  });

  it('connects SSE only after initial loading finishes', () => {
    assert.equal(shouldConnectDatasetStream(true), false);
    assert.equal(shouldConnectDatasetStream(false), true);
  });

  it('renders an instant dark-gunmetal loading shell inside #root in index.html', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const rootBlock = html.match(/<div id="root">([\s\S]*?)<\/div>\s*<script/)?.[1] ?? '';
    assert.ok(rootBlock.includes('Market Movers Timeline'));
    assert.ok(rootBlock.includes('Loading market timeline and entity graph...'));
    const hexes = rootBlock.match(/#[0-9A-Fa-f]{6}/g) ?? [];
    assert.ok(hexes.length > 0);
    for (const hex of hexes) {
      assert.equal(isGreenOrTeal(hex), false, `index.html shell hex ${hex} must not be green/teal`);
      assert.equal(isOrangeOrYellow(hex), false, `index.html shell hex ${hex} must not be orange/yellow`);
    }
  });
});
