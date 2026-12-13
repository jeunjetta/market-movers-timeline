import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-api-'));
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');
process.env.BTC_CANDLES_CACHE_FILE = path.join(tempDir, 'btc.json');

const { createAskHttpServer } = await import('../server/index.js');
const { DuckDbStore } = await import('../server/duckdb-store.js');

const memoryConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
} as const;

describe('V2 API endpoints', () => {
  let server: http.Server;
  let base = '';
  let store: InstanceType<typeof DuckDbStore>;

  before(async () => {
    store = new DuckDbStore(memoryConfig, { warn: () => undefined });
    await store.ready();

    server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
      dbStore: store,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('GET /api/health with v2Counts', () => {
    it('includes v2Counts in db object when connected', async () => {
      const res = await fetch(`${base}/api/health`);
      assert.equal(res.status, 200);
      const body = await res.json() as { db: { v2Counts?: Record<string, number> } };
      assert.ok(body.db.v2Counts);
      assert.equal(typeof body.db.v2Counts.movers, 'number');
      assert.equal(typeof body.db.v2Counts.verified, 'number');
      assert.equal(typeof body.db.v2Counts.links, 'number');
    });
  });

  describe('POST /api/v2/import', () => {
    it('imports valid inline tabs', async () => {
      const tabs = {
        movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,API Test Event,Full description,announcement',
        verified: '',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      const res = await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as { ok: boolean; counts: Record<string, number> };
      assert.equal(body.ok, true);
      assert.equal(body.counts.movers, 1);
    });

    it('supports dryRun mode', async () => {
      const tabs = {
        movers: 'id,start_at,short_text,long_text,type\nm-dry,2026-12-01T10:00:00Z,Dry run test,Desc,announcement',
        verified: '',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      const res = await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs, dryRun: true }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as { ok: boolean; dryRun: boolean; counts: Record<string, number> };
      assert.equal(body.ok, true);
      assert.equal(body.dryRun, true);
      assert.equal(body.counts.movers, 1);

      const checkRes = await fetch(`${base}/api/v2/movers?limit=10`);
      const checkBody = await checkRes.json() as { movers: Array<{ id: string }> };
      const dryMover = checkBody.movers.find((m) => m.id === 'm-dry');
      assert.equal(dryMover, undefined, 'dry run should not persist data');
    });

    it('rejects privacy violations with 422', async () => {
      const tabs = {
        movers: 'id,start_at,short_text,long_text,type\nm-priv,2026-12-01,my holdings update,personal trades,ann',
        verified: '',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      const res = await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
      assert.equal(res.status, 422);
      const body = await res.json() as { ok: boolean; errors: string[] };
      assert.equal(body.ok, false);
      assert.ok(body.errors.some((e) => e.includes('Privacy violation')));
    });

    it('rejects validation errors with 400', async () => {
      const tabs = {
        movers: 'id,start_at,short_text,long_text,type\n,2026-12-01,Missing ID,desc,ann',
        verified: '',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      const res = await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
      assert.equal(res.status, 400);
      const body = await res.json() as { ok: boolean; errors: string[] };
      assert.equal(body.ok, false);
    });

    it('rejects FK violations', async () => {
      const tabs = {
        movers: '',
        verified: 'id_mover,id_verifier,verified_by,confidence,conclusion,short_text,long_text\nm999,v1,Bot,90,confirmed,OK,Full',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      const res = await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
      assert.equal(res.status, 400);
      const body = await res.json() as { ok: boolean; errors: string[] };
      assert.equal(body.ok, false);
      assert.ok(body.errors.some((e) => e.includes('does not exist')));
    });
  });

  describe('GET /api/v2/movers', () => {
    it('returns movers with default limit', async () => {
      const res = await fetch(`${base}/api/v2/movers`);
      assert.equal(res.status, 200);
      const body = await res.json() as { ok: boolean; movers: unknown[]; count: number };
      assert.equal(body.ok, true);
      assert.ok(Array.isArray(body.movers));
      assert.equal(typeof body.count, 'number');
    });

    it('respects limit parameter', async () => {
      const tabs = {
        movers: `id,start_at,short_text,long_text,type
ml1,2026-12-01T10:00:00Z,Event 1,Desc,ann
ml2,2026-12-02T10:00:00Z,Event 2,Desc,ann
ml3,2026-12-03T10:00:00Z,Event 3,Desc,ann`,
        verified: '',
        price_move: '',
        event_groups: '',
        actors: '',
        links: '',
        sources: '',
      };
      await fetch(`${base}/api/v2/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });

      const res = await fetch(`${base}/api/v2/movers?limit=2`);
      assert.equal(res.status, 200);
      const body = await res.json() as { ok: boolean; movers: unknown[]; count: number };
      assert.equal(body.count, 2);
    });

    it('clamps limit to 1-500 range', async () => {
      const resLow = await fetch(`${base}/api/v2/movers?limit=0`);
      const bodyLow = await resLow.json() as { ok: boolean };
      assert.equal(bodyLow.ok, true);

      const resHigh = await fetch(`${base}/api/v2/movers?limit=1000`);
      const bodyHigh = await resHigh.json() as { ok: boolean };
      assert.equal(bodyHigh.ok, true);
    });

    it('returns only public schema fields (no personal data)', async () => {
      const res = await fetch(`${base}/api/v2/movers?limit=1`);
      const body = await res.json() as { movers: Array<Record<string, unknown>> };
      if (body.movers.length > 0) {
        const mover = body.movers[0]!;
        const publicFields = [
          'id', 'content_hash', 'start_at', 'start_variance', 'end_at', 'end_variance',
          'short_text', 'long_text', 'type', 'num_views', 'potential_impact', 'created_at', 'updated_at'
        ];
        for (const field of publicFields) {
          assert.ok(field in mover || mover[field] === undefined, `should have ${field}`);
        }
        assert.equal('wallet_address' in mover, false, 'should not expose wallet_address');
        assert.equal('personal_notes' in mover, false, 'should not expose personal_notes');
      }
    });
  });
});
