import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { GRAPH_CACHE_CONTROL } from '../server/http-cache.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';
import { openMinimalV3Store } from './v3-memory-store.js';

process.env.NODE_ENV = 'test';

const { createAskHttpServer } = await import('../server/index.js');

describe('first-load graph cache, summary, and SSE delta (#191)', () => {
  let server: http.Server;
  let base = '';
  let v3: Awaited<ReturnType<typeof openMinimalV3Store>> | undefined;

  before(async () => {
    v3 = await openMinimalV3Store();
    server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
      dbStore: v3.store,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await v3?.store.close();
    try {
      v3?.instance.closeSync();
    } catch {
      /* store.close() may already have closed the shared instance */
    }
  });

  it('serves a cacheable full graph with ETag and 304 on If-None-Match', async () => {
    const first = await fetch(`${base}/api/market/graph`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), GRAPH_CACHE_CONTROL);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const body = (await first.json()) as MarketGraphDataset;
    assert.equal(body.detail, 'full');
    assert.ok(body.events.length > 0);

    const second = await fetch(`${base}/api/market/graph`, { headers: { 'If-None-Match': etag! } });
    assert.equal(second.status, 304);
  });

  it('keeps Origin and Accept-Encoding on Vary for a cross-origin cached graph', async () => {
    const headers = {
      Origin: 'https://preview.ai.studio',
      'Accept-Encoding': 'gzip',
    };
    const first = await fetch(`${base}/api/market/graph`, { headers });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('access-control-allow-origin'), 'https://preview.ai.studio');
    const vary = first.headers.get('vary') ?? '';
    assert.match(vary, /(?:^|,\s*)Origin(?:,|$)/i);
    assert.match(vary, /(?:^|,\s*)Accept-Encoding(?:,|$)/i);
    const etag = first.headers.get('etag');
    assert.ok(etag);

    const cached = await fetch(`${base}/api/market/graph`, {
      headers: { ...headers, 'If-None-Match': etag! },
    });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('access-control-allow-origin'), 'https://preview.ai.studio');
    const cachedVary = cached.headers.get('vary') ?? '';
    assert.match(cachedVary, /(?:^|,\s*)Origin(?:,|$)/i);
    assert.match(cachedVary, /(?:^|,\s*)Accept-Encoding(?:,|$)/i);
  });

  it('serves a coarse summary without sources or verification history', async () => {
    const full = (await (await fetch(`${base}/api/market/graph`)).json()) as MarketGraphDataset;
    const summaryRes = await fetch(`${base}/api/market/graph?detail=summary`);
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as MarketGraphDataset;
    assert.equal(summary.detail, 'summary');
    assert.equal(summary.events.length, full.events.length);
    assert.equal(summary.events[0]?.id, full.events[0]?.id);
    assert.deepEqual(summary.events[0]?.sources, []);
    assert.deepEqual(summary.events[0]?.verificationHistory, []);
    assert.equal(summary.events[0]?.latestVerification ?? null, null);
    assert.ok(summary.prices.length <= full.prices.length);
    assert.equal(summary.events[0]?.displayTimeAedt, undefined);
    assert.match(summaryRes.headers.get('cache-control') ?? '', /s-maxage=60/);
    const again = await fetch(`${base}/api/market/graph?detail=summary`);
    assert.equal(again.headers.get('etag'), summaryRes.headers.get('etag'));
  });

  it('gzips the graph when the client accepts gzip', async () => {
    const res = await fetch(`${base}/api/market/graph`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as MarketGraphDataset;
    assert.ok(Array.isArray(body.events));
  });

  it('skips the full SSE init payload when the client already has updatedAt', async () => {
    const graph = (await (await fetch(`${base}/api/market/graph`)).json()) as MarketGraphDataset;
    const { datasetRevisionId } = await import('../src/lib/graph-summary.js');
    const ac = new AbortController();
    const res = await fetch(
      `${base}/api/market/stream?rev=${encodeURIComponent(datasetRevisionId(graph))}`,
      {
      signal: ac.signal,
      headers: { Accept: 'text/event-stream' },
    });
    assert.equal(res.status, 200);
    const reader = res.body?.getReader();
    assert.ok(reader);
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    ac.abort();
    assert.match(text, /"unchanged":true/);
    assert.equal(text.includes('"events"'), false);
  });
});
