import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { encodeTestAuthToken } from './auth.js';

function operatorHeaders(json = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${encodeTestAuthToken({
      userId: 'user_operator',
      email: 'operator@example.com',
      name: 'Operator',
      role: 'operator',
    })}`,
  };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-sync-test-'));
process.env.NODE_ENV = 'test';
process.env.MARKET_GRAPH_DATA_FILE = path.join(tempDir, 'market_graph.json');

const { createAskHttpServer } = await import('./index.js');

const SAMPLE_CSV = [
  'Date,Time,Title,Category,Severity,Summary,Entities,Source',
  '2026-12-12,09:30,Sync Test Catalyst Event,macro,4,Synthetic event served by local test feed.,Federal Reserve;Bitcoin,https://example.com/feed',
].join('\n');

describe('Live Data Sync API (/api/market/sync-config, sync-now, sync-source)', () => {
  let feedServer: http.Server;
  let feedUrl = '';
  let apiServer: http.Server;
  let apiBase = '';

  before(async () => {
    feedServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
      res.end(SAMPLE_CSV);
    });
    await new Promise<void>((resolve) => feedServer.listen(0, '127.0.0.1', resolve));
    const feedAddr = feedServer.address();
    assert.ok(feedAddr && typeof feedAddr === 'object');
    feedUrl = `http://127.0.0.1:${feedAddr.port}/sheet.csv`;

    apiServer = createAskHttpServer();
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const apiAddr = apiServer.address();
    assert.ok(apiAddr && typeof apiAddr === 'object');
    apiBase = `http://127.0.0.1:${apiAddr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects /api/market/sync-now when no feed URL is configured', async () => {
    const clearRes = await fetch(`${apiBase}/api/market/sync-config`, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ feedUrl: null, autoRefreshMinutes: 60 }),
    });
    assert.equal(clearRes.status, 200);

    const res = await fetch(`${apiBase}/api/market/sync-now`, { method: 'POST', headers: operatorHeaders(false) });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /No feed URL configured/i);
  });

  it('rejects invalid feed URLs on /api/market/sync-config', async () => {
    const res = await fetch(`${apiBase}/api/market/sync-config`, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ feedUrl: 'not-a-url', autoRefreshMinutes: 30 }),
    });
    assert.equal(res.status, 400);
  });

  it('saves feed settings via /api/market/sync-config and ingests events via /api/market/sync-now', async () => {
    const cfgRes = await fetch(`${apiBase}/api/market/sync-config`, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ feedUrl, autoRefreshMinutes: 15 }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = (await cfgRes.json()) as {
      ok: boolean;
      dataset: { sync: { feedUrl: string | null; autoRefreshMinutes: number } };
    };
    assert.equal(cfgBody.ok, true);
    assert.equal(cfgBody.dataset.sync.feedUrl, feedUrl);
    assert.equal(cfgBody.dataset.sync.autoRefreshMinutes, 15);

    const syncRes = await fetch(`${apiBase}/api/market/sync-now`, { method: 'POST', headers: operatorHeaders(false) });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as {
      ok: boolean;
      synced: boolean;
      dataset: {
        events: Array<{ title: string }>;
        sync: { lastSyncStatus: string };
      };
    };
    assert.equal(syncBody.ok, true);
    assert.equal(syncBody.synced, true);
    assert.equal(syncBody.dataset.sync.lastSyncStatus, 'ok');
    assert.ok(
      syncBody.dataset.events.some((e) => e.title === 'Sync Test Catalyst Event'),
      'Expected synced CSV event to be present in dataset'
    );
  });

  it('keeps /api/market/sync-source working for backwards compatibility', async () => {
    const res = await fetch(`${apiBase}/api/market/sync-source`, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ feedUrl, autoRefreshMinutes: 60 }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; synced: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.synced, true);
  });
});
