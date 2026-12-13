/**
 * Provider-agnostic visitor auth.
 *
 * `getAuthUser` reads a Bearer token and returns the verified visitor, or null.
 * Production never accepts the test stub. A missing `CLERK_SECRET_KEY` fails closed
 * (null → 401) and the secret is never logged or returned.
 */

import http from 'node:http';
import { createClerkClient, verifyToken } from '@clerk/backend';
import { normalizeVisitorCategory } from '../src/lib/visitor-categories.js';

export interface AuthUser {
  userId: string;
  email: string | null;
  name: string | null;
  category: string | null;
  /** `operator` may import, sync, and reset. Visitors cannot. */
  role: 'visitor' | 'operator';
}

export interface ClerkUserLike {
  id: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  primaryEmailAddressId: string | null;
  emailAddresses: ReadonlyArray<{ id: string; emailAddress: string }>;
  unsafeMetadata?: Record<string, unknown> | null;
  publicMetadata?: Record<string, unknown> | null;
}

export interface AuthDeps {
  verifyClerkBearer: (token: string, secretKey: string) => Promise<AuthUser | null>;
}

const TEST_TOKEN_PREFIX = 'test.';
const MAX_BEARER_LENGTH = 8192;

export function isClerkSecretConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.CLERK_SECRET_KEY?.trim());
}

/** Publishable key only. Values that are not `pk_…` are dropped so a secret cannot leak. */
export function publicClerkPublishableKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.VITE_CLERK_PUBLISHABLE_KEY || env.CLERK_PUBLISHABLE_KEY || '').trim();
  if (!raw.startsWith('pk_') || raw.includes('sk_')) return null;
  return raw;
}

/** Test stubs exist only for the test runner, or an explicit non-production hook. */
export function authStubsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'production') return false;
  return env.NODE_ENV === 'test' || env.AUTH_TEST_STUB === '1';
}

export function encodeTestAuthToken(user: {
  userId: string;
  email?: string | null;
  name?: string | null;
  category?: string | null;
  role?: 'visitor' | 'operator';
}): string {
  const payload = {
    userId: user.userId,
    email: user.email ?? null,
    name: user.name ?? null,
    category: user.category ?? null,
    role: user.role === 'operator' ? 'operator' : 'visitor',
  };
  return TEST_TOKEN_PREFIX + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function readBearer(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  const token = match?.[1] ?? '';
  if (!token || token.length > MAX_BEARER_LENGTH) return null;
  return token;
}

function asOptionalString(value: unknown, max: number): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) return undefined;
  return trimmed;
}

function parseTestStub(token: string): AuthUser | null {
  if (!token.startsWith(TEST_TOKEN_PREFIX)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token.slice(TEST_TOKEN_PREFIX.length), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const userId = asOptionalString(record.userId, 128);
  if (!userId) return null;
  const email = asOptionalString(record.email, 320);
  if (email === undefined) return null;
  if (email !== null && !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const name = asOptionalString(record.name, 200);
  if (name === undefined) return null;
  const category = normalizeVisitorCategory(record.category);
  if (record.category != null && record.category !== '' && category === null) {
    if (typeof record.category !== 'string') return null;
  }
  const role = record.role === 'operator' ? 'operator' : record.role == null || record.role === 'visitor' ? 'visitor' : null;
  if (!role) return null;
  return { userId, email, name, category, role };
}

export function mapClerkUser(user: ClerkUserLike): AuthUser | null {
  const userId = user.id.trim();
  if (!userId) return null;
  const primary = user.emailAddresses.find((entry) => entry.id === user.primaryEmailAddressId);
  const email = (primary ?? user.emailAddresses[0])?.emailAddress?.trim() || null;
  const combined = [user.firstName, user.lastName].filter((part) => part && part.trim()).join(' ').trim();
  const name = combined || user.username?.trim() || null;
  const category = normalizeVisitorCategory(user.unsafeMetadata?.category);
  const role = user.publicMetadata?.role === 'operator' ? 'operator' : 'visitor';
  return { userId, email, name, category, role };
}

/** Real Clerk verification. Tests inject `AuthDeps` so this is not required to reach the network. */
export async function verifyClerkBearer(token: string, secretKey: string): Promise<AuthUser | null> {
  const payload = await verifyToken(token, { secretKey });
  const userId = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!userId) return null;
  const client = createClerkClient({ secretKey });
  const user = await client.users.getUser(userId);
  return mapClerkUser(user);
}

export async function getAuthUser(
  req: http.IncomingMessage,
  env: NodeJS.ProcessEnv = process.env,
  deps?: AuthDeps
): Promise<AuthUser | null> {
  const token = readBearer(req);
  if (!token) return null;

  if (token.startsWith(TEST_TOKEN_PREFIX)) {
    if (!authStubsAllowed(env)) return null;
    return parseTestStub(token);
  }

  const secretKey = env.CLERK_SECRET_KEY?.trim() ?? '';
  if (!secretKey) return null;

  try {
    const verify = deps?.verifyClerkBearer ?? verifyClerkBearer;
    return await verify(token, secretKey);
  } catch {
    return null;
  }
}

export async function requireAuth(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  extraHeaders?: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
  deps?: AuthDeps
): Promise<AuthUser | null> {
  const user = await getAuthUser(req, env, deps);
  if (user) return user;
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error: 'Unauthorized' }));
  return null;
}
