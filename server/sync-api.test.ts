import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { encodeTestAuthToken } from './auth.js';

function operatorHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${encodeTestAuthToken({
      userId: 'user_operator',
      email: 'operator@example.com',
      name: 'Operator',
      role: 'operator',
    })}`,
    'Content-Type': 'application/json',
  };
}

process.env.NODE_ENV = 'test';

const { createAskHttpServer } = await import('./index.js');

describe('retired JSON sync and import writes', () => {
  let apiServer: http.Server;
  let apiBase = '';

  before(async () => {
    apiServer = createAskHttpServer();
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const apiAddr = apiServer.address();
    assert.ok(apiAddr && typeof apiAddr === 'object');
    apiBase = `http://127.0.0.1:${apiAddr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
  });

  it('returns 404 for retired operator JSON writes after a signed-in session', async () => {
    for (const path of [
      '/api/market/sync-config',
      '/api/market/sync-now',
      '/api/market/sync-source',
      '/api/market/import',
      '/api/market/reset',
    ]) {
      const res = await fetch(`${apiBase}${path}`, {
        method: 'POST',
        headers: operatorHeaders(),
        body: JSON.stringify({ feedUrl: null }),
      });
      assert.equal(res.status, 404, path);
    }
    const v2 = await fetch(`${apiBase}/api/v2/import`, {
      method: 'POST',
      headers: operatorHeaders(),
      body: '{}',
    });
    assert.equal(v2.status, 404);
  });
});
