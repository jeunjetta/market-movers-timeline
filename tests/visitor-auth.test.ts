import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  authStubsAllowed,
  encodeTestAuthToken,
  getAuthUser,
  isClerkSecretConfigured,
  mapClerkUser,
  publicClerkPublishableKey,
  requireAuth,
  verifyClerkBearer,
  type AuthUser,
  type ClerkUserLike,
} from '../server/auth.js';
import { buildVisitorSubmission } from '../server/visitor-submissions.js';
import { createAskHttpServer } from '../server/index.js';
import { closeDefaultDuckDbStore, getDefaultDuckDbStore } from '../server/duckdb-store.js';
import { seedMinimalV3File } from './v3-memory-store.js';

const SECRET_MARKER = 'clerk-secret-marker';

function request(authorization?: string): http.IncomingMessage {
  return { headers: authorization ? { authorization } : {} } as http.IncomingMessage;
}

function responseStub(): http.ServerResponse & { statusCodeSeen: number; payload: string } {
  const stub = {
    statusCodeSeen: 0,
    payload: '',
    writeHead(code: number) {
      stub.statusCodeSeen = code;
      return stub;
    },
    end(body?: string) {
      stub.payload = body ?? '';
    },
  };
  return stub as http.ServerResponse & { statusCodeSeen: number; payload: string };
}

const visitor: AuthUser = {
  userId: 'user_ada',
  email: 'ada@example.com',
  name: 'Ada Analyst',
  category: 'macro-fed',
  role: 'visitor',
};

describe('auth helpers', () => {
  const originalEnv = { ...process.env };

  after(() => {
    process.env.NODE_ENV = originalEnv.NODE_ENV;
    if (originalEnv.CLERK_SECRET_KEY === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = originalEnv.CLERK_SECRET_KEY;
    if (originalEnv.VITE_CLERK_PUBLISHABLE_KEY === undefined) delete process.env.VITE_CLERK_PUBLISHABLE_KEY;
    else process.env.VITE_CLERK_PUBLISHABLE_KEY = originalEnv.VITE_CLERK_PUBLISHABLE_KEY;
    if (originalEnv.CLERK_PUBLISHABLE_KEY === undefined) delete process.env.CLERK_PUBLISHABLE_KEY;
    else process.env.CLERK_PUBLISHABLE_KEY = originalEnv.CLERK_PUBLISHABLE_KEY;
    if (originalEnv.AUTH_TEST_STUB === undefined) delete process.env.AUTH_TEST_STUB;
    else process.env.AUTH_TEST_STUB = originalEnv.AUTH_TEST_STUB;
  });

  it('maps a Clerk profile and ignores unsafe role escalation', () => {
    const profile: ClerkUserLike = {
      id: 'user_ada',
      firstName: 'Ada',
      lastName: 'Analyst',
      username: 'ada',
      primaryEmailAddressId: 'email_1',
      emailAddresses: [{ id: 'email_1', emailAddress: 'ada@example.com' }],
      unsafeMetadata: { category: 'hack', role: 'operator' },
      publicMetadata: { role: 'visitor' },
    };
    const mapped = mapClerkUser(profile);
    assert.equal(mapped?.email, 'ada@example.com');
    assert.equal(mapped?.name, 'Ada Analyst');
    assert.equal(mapped?.category, 'hack');
    assert.equal(mapped?.role, 'visitor');

    const operator = mapClerkUser({
      ...profile,
      firstName: null,
      lastName: null,
      emailAddresses: [],
      primaryEmailAddressId: null,
      publicMetadata: { role: 'operator' },
      unsafeMetadata: { category: 'nope' },
    });
    assert.equal(operator?.name, 'ada');
    assert.equal(operator?.email, null);
    assert.equal(operator?.category, null);
    assert.equal(operator?.role, 'operator');
    assert.equal(mapClerkUser({ ...profile, id: '  ' }), null);
  });

  it('accepts the test stub only outside production', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.AUTH_TEST_STUB;
    assert.equal(authStubsAllowed(), true);
    const token = encodeTestAuthToken(visitor);
    const user = await getAuthUser(request(`Bearer ${token}`));
    assert.equal(user?.userId, 'user_ada');
    assert.equal(user?.email, 'ada@example.com');
    assert.equal(user?.category, 'macro-fed');
    assert.equal(user?.role, 'visitor');

    process.env.NODE_ENV = 'production';
    assert.equal(authStubsAllowed(), false);
    assert.equal(await getAuthUser(request(`Bearer ${token}`)), null);

    process.env.NODE_ENV = 'development';
    delete process.env.AUTH_TEST_STUB;
    assert.equal(await getAuthUser(request(`Bearer ${token}`)), null);
    process.env.AUTH_TEST_STUB = '1';
    assert.equal((await getAuthUser(request(`Bearer ${token}`)))?.userId, 'user_ada');
    process.env.NODE_ENV = 'production';
    process.env.AUTH_TEST_STUB = '1';
    assert.equal(await getAuthUser(request(`Bearer ${token}`)), null);

    process.env.NODE_ENV = 'test';
    delete process.env.AUTH_TEST_STUB;
    assert.equal(await getAuthUser(request('Bearer test.%%%')), null);
    assert.equal(await getAuthUser(request('Bearer ' + encodeTestAuthToken({ userId: '', role: 'operator' }))), null);
  });

  it('fails closed when the secret is missing and never returns it', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CLERK_SECRET_KEY;
    assert.equal(isClerkSecretConfigured(), false);
    assert.equal(await getAuthUser(request('Bearer eyJhbGciOiJub25lIn0.e30.sig')), null);

    process.env.CLERK_SECRET_KEY = `sk_test_${SECRET_MARKER}`;
    assert.equal(isClerkSecretConfigured(), true);
    const rejected = await getAuthUser(request('Bearer eyJhbGciOiJub25lIn0.e30.sig'), process.env, {
      verifyClerkBearer: async () => {
        throw new Error(`verification failed for sk_test_${SECRET_MARKER}`);
      },
    });
    assert.equal(rejected, null);

    const verified = await getAuthUser(request('Bearer eyJhbGciOiJub25lIn0.e30.sig'), process.env, {
      verifyClerkBearer: async (_token, secretKey) => {
        assert.equal(secretKey.includes(SECRET_MARKER), true);
        return visitor;
      },
    });
    assert.equal(verified?.userId, 'user_ada');
    assert.equal(JSON.stringify(verified).includes(SECRET_MARKER), false);

    process.env.VITE_CLERK_PUBLISHABLE_KEY = 'pk_test_public_key';
    process.env.CLERK_PUBLISHABLE_KEY = `sk_test_${SECRET_MARKER}`;
    assert.equal(publicClerkPublishableKey(), 'pk_test_public_key');
    delete process.env.VITE_CLERK_PUBLISHABLE_KEY;
    process.env.CLERK_PUBLISHABLE_KEY = 'pk_live_runtime';
    assert.equal(publicClerkPublishableKey(), 'pk_live_runtime');
    process.env.CLERK_PUBLISHABLE_KEY = `pk_test_bad sk_test_${SECRET_MARKER}`;
    assert.equal(publicClerkPublishableKey(), null);

    await assert.rejects(() => verifyClerkBearer('not-a-jwt', `sk_test_${SECRET_MARKER}`));

    const res = responseStub();
    const missing = await requireAuth(request(), res);
    assert.equal(missing, null);
    assert.equal(res.statusCodeSeen, 401);
    assert.match(res.payload, /Unauthorized/);
    assert.equal(res.payload.includes(SECRET_MARKER), false);
  });
});

describe('visitor submission builder', () => {
  it('builds event, comment, link, and relation rows from the verified user', () => {
    const event = buildVisitorSubmission({
      user: visitor,
      kind: 'event',
      body: {
        title: 'Yield spike',
        date: '2026-12-12',
        summary: 'Ten-year yields jumped.',
        email: 'spoofed@example.com',
        category: 'macro-fed',
        sources: [{ title: 'Desk note', url: 'https://example.com/note' }],
      },
    });
    assert.equal(event.ok, true);
    if (!event.ok) return;
    assert.equal(event.submission.submitter_email, 'ada@example.com');
    assert.equal(event.submission.submitter_category, 'macro-fed');
    assert.equal(event.submission.submission_kind, 'event');
    assert.equal(event.submission.source_urls?.[0], 'https://example.com/note');
    assert.equal(event.submission.payload_json?.includes('spoofed@example.com'), false);

    const comment = buildVisitorSubmission({
      user: visitor,
      kind: 'comment',
      body: { text: 'The timing lines up with the auction.', eventId: 'evt-1' },
    });
    assert.equal(comment.ok, true);

    const link = buildVisitorSubmission({
      user: visitor,
      kind: 'causal_link',
      body: { source: 'a', target: 'b', label: 'Followed' },
      knownEventIds: new Set(['a', 'b']),
    });
    assert.equal(link.ok, true);

    const missing = buildVisitorSubmission({
      user: visitor,
      kind: 'causal_link',
      body: { source: 'a', target: 'missing', label: 'Nope' },
      knownEventIds: new Set(['a']),
    });
    assert.equal(missing.ok, false);

    const same = buildVisitorSubmission({
      user: visitor,
      kind: 'entity_relation',
      body: { sourceEntity: 'Desk', targetEntity: 'desk', label: 'Same' },
    });
    assert.equal(same.ok, false);

    const update = buildVisitorSubmission({
      user: visitor,
      kind: 'event_update',
      body: { summary: 'Correct the date' },
      targetId: 'evt-1',
    });
    assert.equal(update.ok, true);

    const removal = buildVisitorSubmission({
      user: visitor,
      kind: 'comment_delete',
      body: {},
      targetId: '',
    });
    assert.equal(removal.ok, false);

    assert.equal(
      buildVisitorSubmission({ user: visitor, kind: 'event', body: { title: 'No date' } }).ok,
      false
    );
    assert.equal(
      buildVisitorSubmission({ user: visitor, kind: 'event', body: { title: 'Bad', date: 'not-a-date' } }).ok,
      false
    );
    assert.equal(buildVisitorSubmission({ user: visitor, kind: 'comment', body: { text: '   ' } }).ok, false);
    assert.equal(
      buildVisitorSubmission({ user: visitor, kind: 'comment', body: { text: 'x'.repeat(4001) } }).ok,
      false
    );
    assert.equal(
      buildVisitorSubmission({
        user: visitor,
        kind: 'causal_link_update',
        body: { source: 'a', target: 'a', label: 'loop' },
      }).ok,
      false
    );
    assert.equal(
      buildVisitorSubmission({
        user: visitor,
        kind: 'entity_relation_update',
        body: { sourceEntity: 'Ada', targetEntity: 'Desk', label: 'Covers' },
      }).ok,
      true
    );
  });
});

describe('visitor auth HTTP API', () => {
  let server: http.Server;
  let base = '';
  const originalEnv = { ...process.env };
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-visitor-v3-'));

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.VITE_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_PUBLISHABLE_KEY;
    delete process.env.MOTHERDUCK_TOKEN;
    const dbFile = path.join(runtimeDir, 'v3.duckdb');
    await seedMinimalV3File(dbFile);
    process.env.DUCKDB_PATH = dbFile;
    server = createAskHttpServer({
      config: {
        port: 0,
        host: '127.0.0.1',
        modelName: 'gemini-4-neon',
        agentId: 'test-agent',
        apiKey: null,
        hasApiKey: false,
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDefaultDuckDbStore();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    process.env.NODE_ENV = originalEnv.NODE_ENV;
    if (originalEnv.DUCKDB_PATH === undefined) delete process.env.DUCKDB_PATH;
    else process.env.DUCKDB_PATH = originalEnv.DUCKDB_PATH;
    if (originalEnv.MOTHERDUCK_TOKEN === undefined) delete process.env.MOTHERDUCK_TOKEN;
    else process.env.MOTHERDUCK_TOKEN = originalEnv.MOTHERDUCK_TOKEN;
    if (originalEnv.CLERK_SECRET_KEY === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = originalEnv.CLERK_SECRET_KEY;
    if (originalEnv.VITE_CLERK_PUBLISHABLE_KEY === undefined) delete process.env.VITE_CLERK_PUBLISHABLE_KEY;
    else process.env.VITE_CLERK_PUBLISHABLE_KEY = originalEnv.VITE_CLERK_PUBLISHABLE_KEY;
    if (originalEnv.CLERK_PUBLISHABLE_KEY === undefined) delete process.env.CLERK_PUBLISHABLE_KEY;
    else process.env.CLERK_PUBLISHABLE_KEY = originalEnv.CLERK_PUBLISHABLE_KEY;
  });

  function visitorHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${encodeTestAuthToken({
        userId: 'user_ada',
        email: 'ada@example.com',
        name: 'Ada Analyst',
        category: 'payments-rails',
        role: 'visitor',
      })}`,
      'Content-Type': 'application/json',
    };
  }

  it('keeps public GET routes open and hides the secret', async () => {
    process.env.CLERK_SECRET_KEY = `sk_test_${SECRET_MARKER}`;
    process.env.VITE_CLERK_PUBLISHABLE_KEY = 'pk_test_public_key';
    try {
      const liveRes = await fetch(`${base}/api/health`);
      const liveRaw = await liveRes.text();
      assert.equal(liveRes.status, 200);
      assert.equal(liveRaw.includes(SECRET_MARKER), false);
      assert.equal(liveRaw.includes('sk_test_'), false);
      const live = JSON.parse(liveRaw) as { ok: boolean; authConfigured?: boolean };
      assert.equal(live.ok, true);
      assert.equal(live.authConfigured, undefined);

      const healthRes = await fetch(`${base}/api/health?deep=1`);
      const healthRaw = await healthRes.text();
      assert.equal(healthRes.status, 200);
      assert.equal(healthRaw.includes(SECRET_MARKER), false);
      assert.equal(healthRaw.includes('sk_test_'), false);
      const health = JSON.parse(healthRaw) as { ok: boolean; authConfigured: boolean };
      assert.equal(health.ok, true);
      assert.equal(health.authConfigured, true);

      const configRes = await fetch(`${base}/api/auth/config`);
      const configRaw = await configRes.text();
      assert.equal(configRes.status, 200);
      assert.equal(configRaw.includes(SECRET_MARKER), false);
      const config = JSON.parse(configRaw) as { publishableKey: string | null; authConfigured: boolean };
      assert.equal(config.publishableKey, 'pk_test_public_key');
      assert.equal(config.authConfigured, true);

      assert.equal((await fetch(`${base}/api/market/graph`)).status, 200);
      const retired = await fetch(`${base}/api/v2/movers`);
      assert.equal(retired.status, 404);
      assert.equal((await retired.text()).includes('submitter_email'), false);
    } finally {
      delete process.env.CLERK_SECRET_KEY;
      delete process.env.VITE_CLERK_PUBLISHABLE_KEY;
    }

    const closed = (await (await fetch(`${base}/api/health?deep=1`)).json()) as { authConfigured: boolean };
    assert.equal(closed.authConfigured, false);
    const config = (await (await fetch(`${base}/api/auth/config`)).json()) as { publishableKey: string | null };
    assert.equal(config.publishableKey, null);
  });

  it('rejects anonymous and non-operator writes, and stores a verified submission', async () => {
    const graphBefore = await fetch(`${base}/api/market/graph`);
    const before = (await graphBefore.json()) as {
      events: Array<{ id: string; title?: string }>;
      edges: Array<{ id: string }>;
      entityRelations: Array<{ id: string }>;
    };
    const count = before.events.length;
    const edgeCount = before.edges.length;
    const relationCount = before.entityRelations.length;

    for (const path of ['/api/market/events', '/api/market/comments', '/api/market/edges', '/api/market/import', '/api/market/reset']) {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Anonymous', date: '2026-12-12' }),
      });
      assert.equal(res.status, 401, path);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, 'Unauthorized');
    }

    const patched = await fetch(`${base}/api/market/events/evt-1`, { method: 'PATCH' });
    assert.equal(patched.status, 401);
    const removed = await fetch(`${base}/api/market/events/evt-1`, { method: 'DELETE' });
    assert.equal(removed.status, 401);
    const removedEdge = await fetch(
      `${base}/api/market/edges/${encodeURIComponent(before.edges[0]?.id ?? 'missing-edge')}`,
      { method: 'DELETE' }
    );
    assert.equal(removedEdge.status, 401);
    const removedEdgeBody = (await removedEdge.json()) as { error: string };
    assert.equal(removedEdgeBody.error, 'Unauthorized');
    const removedRelation = await fetch(
      `${base}/api/market/entity-relations/${encodeURIComponent(before.entityRelations[0]?.id ?? 'missing-relation')}`,
      { method: 'DELETE' }
    );
    assert.equal(removedRelation.status, 401);

    const comment = await fetch(`${base}/api/market/comments`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: JSON.stringify({
        eventId: before.events[0]?.id,
        text: 'This lines up with the auction.',
        email: 'spoofed@example.com',
        name: 'Spoofed Name',
        category: 'hack',
      }),
    });
    assert.equal(comment.status, 201);
    const commentBody = (await comment.json()) as {
      queued: boolean;
      submission: { id: string; email: string; name: string; category: string; kind: string; submitterId: string };
    };
    assert.equal(commentBody.queued, true);
    assert.equal(commentBody.submission.kind, 'comment');
    assert.equal(commentBody.submission.submitterId, 'user_ada');
    assert.equal(commentBody.submission.email, 'ada@example.com');
    assert.equal(commentBody.submission.name, 'Ada Analyst');
    assert.equal(commentBody.submission.category, 'payments-rails');

    const store = getDefaultDuckDbStore();
    assert.equal(await store.ready(), true);
    const row = await store.getPendingSubmission(commentBody.submission.id);
    assert.ok(row);
    assert.equal(row?.submitter_id, 'user_ada');
    assert.equal(row?.submitter_email, 'ada@example.com');
    assert.equal(row?.submitter_name, 'Ada Analyst');
    assert.equal(row?.submitter_category, 'payments-rails');
    assert.equal(row?.submission_kind, 'comment');
    assert.equal(row?.status, 'pending');
    assert.equal(row?.payload_json?.includes('spoofed@example.com'), false);

    const after = (await (await fetch(`${base}/api/market/graph`)).json()) as {
      events: unknown[];
      edges: unknown[];
      entityRelations: unknown[];
    };
    assert.equal(after.events.length, count);
    assert.equal(after.edges.length, edgeCount);
    assert.equal(after.entityRelations.length, relationCount);

    const edited = await fetch(`${base}/api/market/events/${encodeURIComponent(before.events[0]?.id ?? 'evt-1')}`, {
      method: 'PATCH',
      headers: visitorHeaders(),
      body: JSON.stringify({ summary: 'Correct the published summary.' }),
    });
    assert.equal(edited.status, 201);
    const editedBody = (await edited.json()) as { submission: { kind: string } };
    assert.equal(editedBody.submission.kind, 'event_update');

    const blocked = await fetch(`${base}/api/market/reset`, { method: 'POST', headers: visitorHeaders() });
    assert.equal(blocked.status, 404);
    const still = (await (await fetch(`${base}/api/market/graph`)).json()) as { events: unknown[] };
    assert.equal(still.events.length, count);

    const v2 = await fetch(`${base}/api/v2/import`, { method: 'POST', headers: visitorHeaders(), body: '{}' });
    assert.equal(v2.status, 404);
  });

  it('fails closed in production when the secret is unset, even with a stub token', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CLERK_SECRET_KEY;
    try {
      const token = encodeTestAuthToken({
        userId: 'user_ada',
        email: 'ada@example.com',
        name: 'Ada Analyst',
        role: 'visitor',
      });
      const res = await fetch(`${base}/api/market/events`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Should not publish', date: '2026-12-12' }),
      });
      assert.equal(res.status, 401);
      const raw = await res.text();
      assert.equal(raw.includes('sk_'), false);
    } finally {
      process.env.NODE_ENV = 'test';
    }
  });
});
