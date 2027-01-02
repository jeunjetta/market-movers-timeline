import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { MarketGraphDataset, MarketGraphMeta } from '../src/types/market-graph.js';
import { encodeTestAuthToken } from '../server/auth.js';
import type { researchMarketEventOnline } from '../server/market-research.js';
import { clearSiteDatasetCache } from '../server/site-dataset.js';
import { openMinimalV3Store } from './v3-memory-store.js';

function authHeaders(role: 'visitor' | 'operator' = 'visitor'): Record<string, string> {
  return {
    Authorization: `Bearer ${encodeTestAuthToken({
      userId: role === 'operator' ? 'user_operator' : 'user_visitor',
      email: role === 'operator' ? 'operator@example.com' : 'visitor@example.com',
      name: role === 'operator' ? 'Operator' : 'Visitor',
      category: 'macro-fed',
      role,
    })}`,
    'Content-Type': 'application/json',
  };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-api-'));
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer, V3_SCHEMA_VERSION } = await import('../server/index.js');

describe('market HTTP API', () => {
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
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function graph(): Promise<MarketGraphDataset> {
    const res = await fetch(`${base}/api/market/graph`);
    assert.equal(res.status, 200);
    return (await res.json()) as MarketGraphDataset;
  }

  it('reports health, the graph, and a browser page', async () => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as { ok: boolean; environment: string; buildVersion: string };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.environment, 'test');
    assert.match(healthBody.buildVersion, /^v\d+\.\d+\.\d+/);
    const deep = (await (await fetch(`${base}/api/health?deep=1`)).json()) as {
      ok: boolean;
      hasApiKey: boolean;
      marketEventsCount: number;
      model: string;
    };
    assert.equal(deep.ok, true);
    assert.equal(deep.hasApiKey, false);
    assert.equal(deep.model, 'gemini-4-neon');
    assert.equal(deep.marketEventsCount, 2);

    const dataset = await graph();
    assert.deepEqual(
      dataset.events.map((event) => event.id),
      ['m-left', 'm-right']
    );
    assert.ok(Array.isArray(dataset.prices));

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const sitemap = await fetch(`${base}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type') ?? '', /application\/xml/);
    assert.match(await sitemap.text(), /<loc>https:\/\/marketmoverstimeline\.com\/<\/loc>/);
    const unknown = await fetch(`${base}/api/not-a-route`);
    assert.equal(unknown.status, 404);
  });

  function assertMeta(meta: MarketGraphMeta | undefined): asserts meta is MarketGraphMeta {
    assert.ok(meta, 'response carries meta');
    assert.ok(Number.isFinite(Date.parse(meta.eventsSyncedAt)));
    assert.equal(new Date(meta.eventsSyncedAt).toISOString(), meta.eventsSyncedAt);
    assert.equal(meta.schemaVersion, V3_SCHEMA_VERSION);
    assert.match(meta.buildVersion, /^v\d+\.\d+\.\d+/);
    assert.ok(meta.pricesFetchedAt === null || Number.isFinite(Date.parse(meta.pricesFetchedAt)));
  }

  it('adds meta to /api/health?deep=1 and /api/market/graph without changing existing fields', async () => {
    const health = (await (await fetch(`${base}/api/health?deep=1`)).json()) as {
      ok: boolean;
      status: string;
      model: string;
      hasApiKey: boolean;
      marketEventsCount: number;
      meta?: MarketGraphMeta;
    };
    assert.equal(health.ok, true);
    assert.equal(health.status, 'ok');
    assert.equal(health.model, 'gemini-4-neon');
    assert.equal(health.hasApiKey, false);
    assert.equal(health.marketEventsCount, 2);
    assertMeta(health.meta);

    const dataset = await graph();
    for (const key of ['version', 'updatedAt', 'events', 'edges', 'entityProfiles', 'entityRelations', 'prices', 'sync']) {
      assert.ok(key in dataset, `still serves ${key}`);
    }
    assertMeta(dataset.meta);
    assert.equal(health.meta.schemaVersion, dataset.meta.schemaVersion);
    assert.equal(health.meta.buildVersion, dataset.meta.buildVersion);
    assert.equal(health.meta.pricesFetchedAt, dataset.meta.pricesFetchedAt);
    assert.ok(
      Math.abs(Date.parse(health.meta.eventsSyncedAt) - Date.parse(dataset.meta.eventsSyncedAt)) < 10_000
    );
  });

  it('streams init then update events that carry meta, so the UI refreshes live', async () => {
    const received: Array<{ name: string; dataset: MarketGraphDataset }> = [];
    let buffer = '';
    const req = http.get(`${base}/api/market/stream`);
    const waitFor = (count: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for SSE events')), 5000);
        const tick = setInterval(() => {
          if (received.length >= count) {
            clearTimeout(timer);
            clearInterval(tick);
            resolve();
          }
        }, 10);
      });
    req.on('response', (res) => {
      assert.match(res.headers['content-type'] ?? '', /text\/event-stream/);
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let split = buffer.indexOf('\n\n');
        while (split !== -1) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (name && data) received.push({ name, dataset: JSON.parse(data) as MarketGraphDataset });
          split = buffer.indexOf('\n\n');
        }
      });
    });
    try {
      await waitFor(1);
      assert.equal(received[0]?.name, 'init');
      assert.equal(received[0]?.dataset.events.some((event) => event.id === 'm-left'), true);
      assertMeta(received[0]?.dataset.meta);
      assert.equal(received.some((entry) => entry.name === 'update'), false);
      assert.equal(received.some((entry) => entry.name === 'graph-updated'), false);
    } finally {
      req.destroy();
    }
  });

  it('sends one SSE update when v3 changes and none while the payload is unchanged', async () => {
    assert.ok(v3);
    const pollServer = createAskHttpServer({ dbStore: v3.store, streamPollMs: 40 });
    await new Promise<void>((resolve) => pollServer.listen(0, '127.0.0.1', resolve));
    const port = (pollServer.address() as { port: number }).port;
    const names: string[] = [];
    let sawNewMover = false;
    const req = http.get(`http://127.0.0.1:${port}/api/market/stream`);
    const waitFor = (ready: () => boolean) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for SSE')), 3000);
        const tick = setInterval(() => {
          if (!ready()) return;
          clearTimeout(timer);
          clearInterval(tick);
          resolve();
        }, 10);
      });
    req.on('response', (res) => {
      res.setEncoding('utf8');
      let buffer = '';
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let split = buffer.indexOf('\n\n');
        while (split !== -1) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1];
          if (name) {
            names.push(name);
            if (name === 'update' && block.includes('m-sse')) sawNewMover = true;
          }
          split = buffer.indexOf('\n\n');
        }
      });
    });
    try {
      await waitFor(() => names.includes('init'));
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(names.includes('update'), false);

      const conn = await v3.instance.connect();
      await conn.run(
        `INSERT INTO movers (id, start_at, short_text, long_text, type, potential_impact, is_commentary, created_by)
         VALUES ('m-sse', '2026-12-03T10:00:00Z', 'Stream headline', 'Stream body', 'announcement', 'low', false, 'Market Hound')`
      );
      conn.closeSync();

      await waitFor(() => sawNewMover);
      const updates = names.filter((name) => name === 'update').length;
      assert.equal(updates, 1);
      await new Promise((resolve) => setTimeout(resolve, 130));
      assert.equal(names.filter((name) => name === 'update').length, updates);
    } finally {
      req.destroy();
      const conn = await v3.instance.connect();
      await conn.run(`DELETE FROM movers WHERE id = 'm-sse'`);
      conn.closeSync();
      await new Promise<void>((resolve) => pollServer.close(() => resolve()));
      clearSiteDatasetCache(v3!.store);
    }
  });

  it('allows the studio origin and the configured app origin', async () => {
    const studio = await fetch(`${base}/api/health`, { headers: { Origin: 'https://preview.ai.studio' } });
    assert.equal(studio.headers.get('access-control-allow-origin'), 'https://preview.ai.studio');

    const denied = await fetch(`${base}/api/health`, { headers: { Origin: 'http://evil.example' } });
    assert.equal(denied.headers.get('access-control-allow-origin'), null);

    process.env.APP_URL = 'https://marketmoverstimeline.com';
    try {
      const app = await fetch(`${base}/api/market/graph`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://marketmoverstimeline.com' },
      });
      assert.equal(app.status, 204);
      assert.equal(app.headers.get('access-control-allow-origin'), 'https://marketmoverstimeline.com');
    } finally {
      delete process.env.APP_URL;
    }

    const malformed = await fetch(`${base}/api/health`, { headers: { Origin: 'not a url' } });
    assert.equal(malformed.headers.get('access-control-allow-origin'), null);
  });

  it('queues an event proposal and a removal without changing the published graph', async () => {
    const seed = await graph();
    const before = seed.events.length;
    const created = await fetch(`${base}/api/market/events`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        title: 'Flat payload catalyst',
        date: '2026-12-12',
        btcMove24hPct: -2.5,
        email: 'spoofed@example.com',
        links: [
          {
            targetEventId: seed.events[0]!.id,
            direction: 'incoming',
            type: 'amplified',
            label: 'After the anchor',
          },
        ],
      }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { queued: boolean; submission: { id: string; email: string } };
    assert.equal(createdBody.queued, true);
    assert.equal(createdBody.submission.email, 'visitor@example.com');
    assert.equal((await graph()).events.length, before);
    assert.equal((await graph()).events.some((event) => event.title === 'Flat payload catalyst'), false);

    const missing = await fetch(`${base}/api/market/events`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ title: 'No date' }),
    });
    assert.equal(missing.status, 400);

    const broken = await fetch(`${base}/api/market/events`, {
      method: 'POST',
      headers: authHeaders(),
      body: '{',
    });
    assert.equal(broken.status, 400);

    const anchor = seed.events[0]!;
    const removed = await fetch(`${base}/api/market/events/${encodeURIComponent(anchor.id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    assert.equal(removed.status, 201);
    const removedBody = (await removed.json()) as { queued: boolean };
    assert.equal(removedBody.queued, true);
    assert.equal((await graph()).events.some((event) => event.id === anchor.id), true);

    const blank = await fetch(`${base}/api/market/events/`, { method: 'DELETE', headers: authHeaders() });
    assert.equal(blank.status, 400);
  });

  it('creates and deletes edges and entity relations', async () => {
    const seed = await graph();
    const [left, right] = seed.events;
    assert.ok(left && right);
    const edgeCount = seed.edges.length;
    const edge = await fetch(`${base}/api/market/edges`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ source: left.id, target: right.id, type: 'triggered', label: 'API link', strength: 3 }),
    });
    assert.equal(edge.status, 201);
    const edgeBody = (await edge.json()) as { queued: boolean; submission: { id: string; kind: string } };
    assert.equal(edgeBody.queued, true);
    assert.equal(edgeBody.submission.kind, 'causal_link');
    assert.equal((await graph()).edges.length, edgeCount);

    const same = await fetch(`${base}/api/market/edges`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ source: left.id, target: left.id, type: 'triggered', label: 'self' }),
    });
    assert.equal(same.status, 400);

    const deleted = await fetch(`${base}/api/market/edges/${encodeURIComponent(edgeBody.submission.id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    assert.equal(deleted.status, 201);

    const relationCount = seed.entityRelations.length;
    const relation = await fetch(`${base}/api/market/entity-relations`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        sourceEntity: 'Ada Analyst',
        targetEntity: 'Example Desk',
        type: 'affiliated_with',
        label: 'Covers',
        sourceType: 'person',
      }),
    });
    assert.equal(relation.status, 201);
    const relationBody = (await relation.json()) as { queued: boolean; submission: { id: string } };
    assert.equal(relationBody.queued, true);
    assert.equal((await graph()).entityRelations.length, relationCount);
    const removed = await fetch(
      `${base}/api/market/entity-relations/${encodeURIComponent(relationBody.submission.id)}`,
      { method: 'DELETE', headers: authHeaders() }
    );
    assert.equal(removed.status, 201);

    const identical = await fetch(`${base}/api/market/entity-relations`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ sourceEntity: 'Same', targetEntity: 'same', type: 'competes_with', label: 'nope' }),
    });
    assert.equal(identical.status, 400);
  });

  it('returns 404 for retired JSON import and reset writes', async () => {
    const imported = await fetch(`${base}/api/market/import`, {
      method: 'POST',
      headers: authHeaders('operator'),
      body: JSON.stringify({ fileName: 'empty.csv' }),
    });
    assert.equal(imported.status, 404);
    const reset = await fetch(`${base}/api/market/reset`, {
      method: 'POST',
      headers: authHeaders('operator'),
    });
    assert.equal(reset.status, 404);
  });

  it('refuses research without a key and streams dataset updates', async () => {
    const research = await fetch(`${base}/api/market/research`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ query: 'What moved BTC?' }),
    });
    assert.equal(research.status, 403);
    const emptyQuery = await fetch(`${base}/api/market/research`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ query: '   ' }),
    });
    assert.equal(emptyQuery.status, 400);

    const stream = await fetch(`${base}/api/market/stream`);
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let buf = '';
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000;
      while (!buf.includes(needle) && Date.now() < deadline) {
        const next = await reader.read();
        if (next.done) break;
        buf += decoder.decode(next.value);
      }
    };
    try {
      await readUntil('event: init');
      assert.equal(buf.includes('event: init'), true);
      assert.equal(buf.includes('m-left'), true);
      assert.equal(buf.includes('event: update'), false);
    } finally {
      await reader.cancel();
    }
  });
});

describe('market research quota mapping', () => {
  let server: http.Server;
  let base = '';
  let v3: Awaited<ReturnType<typeof openMinimalV3Store>> | undefined;
  let researchImpl: typeof researchMarketEventOnline = async () => {
    throw new Error('research stub missing');
  };

  before(async () => {
    v3 = await openMinimalV3Store();
    server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: 'test-research-key',
        hasApiKey: true,
      },
      dbStore: v3.store,
      researchMarketEvent: (query, existingEvents, apiKey) => researchImpl(query, existingEvents, apiKey),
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

  it('returns HTTP 429 and a clear quota message when Gemini is exhausted', async () => {
    researchImpl = async () => {
      throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
    };
    const research = await fetch(`${base}/api/market/research`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ query: 'What moved BTC?' }),
    });
    assert.equal(research.status, 429);
    const body = (await research.json()) as { error: string };
    assert.equal(body.error, 'Research quota reached, try later.');
  });

  it('keeps a generic 500 for non-quota research failures', async () => {
    researchImpl = async () => {
      throw new Error('The web research model returned an empty response. Please try again.');
    };
    const research = await fetch(`${base}/api/market/research`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ query: 'What moved BTC?' }),
    });
    assert.equal(research.status, 500);
    const body = (await research.json()) as { error: string };
    assert.match(body.error, /empty response/);
  });
});
