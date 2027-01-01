import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { isGreenOrTeal, isOrangeOrYellow } from '../src/lib/chrome-palette.js';
import { clearDatasetCache, writeDatasetCache } from '../src/lib/dataset-cache.js';
import {
  consumeMarketGraphPrefetch,
  datasetStreamUrl,
  fetchFullMarketGraph,
  peekCachedMarketGraph,
  rememberFullMarketGraph,
  resetMarketGraphPrefetch,
  shouldConnectDatasetStream,
  startMarketGraphPrefetch,
  type GraphFetcher,
} from '../src/lib/initial-load.js';
import { landingHourlyPricesPath } from '../src/lib/landing-price-request.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class MemoryStorage {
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

if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage() });
}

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
    clearDatasetCache();
  });

  it('starts one boot prefetch, consumes it once, and fetches fresh afterwards', async () => {
    let calls = 0;
    const fetcher: GraphFetcher = async (url) => {
      calls += 1;
      assert.equal(url, '/api/market/graph?detail=summary');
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

  it('connects SSE only after the full graph is in memory', () => {
    const full = { ...sampleDataset(3), detail: 'full' as const };
    const summary = { ...sampleDataset(3), detail: 'summary' as const };
    assert.equal(shouldConnectDatasetStream(true, full), false);
    assert.equal(shouldConnectDatasetStream(false, null), false);
    assert.equal(shouldConnectDatasetStream(false, summary), false);
    assert.equal(shouldConnectDatasetStream(false, full), true);
  });

  it('fetches the full graph after the coarse payload and builds a delta stream URL', async () => {
    const fetcher: GraphFetcher = async (url) => {
      assert.equal(url, '/api/market/graph');
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name === 'etag' ? '"full"' : null) },
        json: async () => ({ ...sampleDataset(9), detail: 'full' }),
      };
    };
    const full = await fetchFullMarketGraph(fetcher);
    assert.equal(full.version, 9);
    assert.match(datasetStreamUrl(full.updatedAt, full), /\/api\/market\/stream\?/);
    assert.equal(datasetStreamUrl(null), '/api/market/stream');
  });

  it('reuses a cached full graph on HTTP 304 and remembers later full payloads', async () => {
    const cached = { ...sampleDataset(4), detail: 'full' as const };
    writeDatasetCache(cached, '"cached"');
    const fetcher: GraphFetcher = async (_url, init) => {
      assert.equal(init?.headers?.['If-None-Match'], '"cached"');
      return { ok: true, status: 304, json: async () => ({}) };
    };
    const full = await fetchFullMarketGraph(fetcher);
    assert.equal(full.version, 4);
    rememberFullMarketGraph(full);
    assert.equal(peekCachedMarketGraph()?.version, 4);
    rememberFullMarketGraph({ ...sampleDataset(5), detail: 'summary' });
    assert.equal(peekCachedMarketGraph()?.version, 4);
  });

  it('rejects a 304 when no cached graph is available', async () => {
    const fetcher: GraphFetcher = async () => ({ ok: true, status: 304, json: async () => ({}) });
    await assert.rejects(() => fetchFullMarketGraph(fetcher), /HTTP 304/);
  });

  it('preloads the coarse graph request from index.html', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(html, /rel="preload"[^>]*href="\/api\/market\/graph\?detail=summary"/);
    assert.match(html, /\/api\/market\/prices\?tickers=BTC-USD&from=/);
    assert.match(html, /interval=1h/);
  });

  it('builds the same landing BTC hourly preload URL as landingHourlyPricesPath', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const script = html.match(
      /<script>\s*(\(function \(\) \{[\s\S]*?document\.head\.appendChild\(link\);\s*\}\)\(\);)\s*<\/script>/
    )?.[1];
    assert.ok(script);
    const clocks = [
      Date.parse('2027-01-01T15:00:00Z'),
      Date.parse('2026-03-08T12:00:00Z'),
      Date.parse('2026-11-01T12:00:00Z'),
    ];
    for (const nowMs of clocks) {
      let href = '';
      class FixedDate extends Date {
        static now(): number {
          return nowMs;
        }
      }
      vm.runInNewContext(script, {
        Date: FixedDate,
        Intl,
        document: {
          createElement: () => ({ rel: '', href: '', as: '', crossOrigin: '' }),
          head: {
            appendChild: (link: { href: string }) => {
              href = link.href;
            },
          },
        },
      });
      assert.equal(href, landingHourlyPricesPath(nowMs));
    }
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
