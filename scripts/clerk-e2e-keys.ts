import { spawn } from 'node:child_process';
import { mkdtemp, open, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const KEY_TOKEN = /(?:pk|sk)_(?:test|live)_[A-Za-z0-9]+/g;

/** Exact CLI release. CI must not float on `clerk@latest`. */
export const CLERK_E2E_CLI = 'clerk@4.7.1';

export function clerkE2eInitArgs(): string[] {
  return [
    '-y',
    CLERK_E2E_CLI,
    'init',
    '--starter',
    '--framework',
    'next',
    '--pm',
    'npm',
    '--accountless',
    '--yes',
    '--no-skills',
    '--name',
    'mmt-clerk-e2e',
  ];
}

export function redactClerkSecrets(text: string): string {
  return text.replace(KEY_TOKEN, (token) => {
    const [prefix, instance] = token.split('_');
    return `${prefix}_${instance}_[redacted]`;
  });
}

/** Parse a Clerk env file. Values are returned as written, without logging. */
export function parseDotenv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    const name = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[name] = value;
  }
  return values;
}

function developmentKeyPair(
  publishableKey: string,
  secretKey: string
): { publishableKey: string; secretKey: string } | null {
  if (
    publishableKey.startsWith('pk_live_') ||
    secretKey.startsWith('sk_live_') ||
    publishableKey.includes('sk_')
  ) {
    throw new Error('Clerk browser tests need development keys (pk_test and sk_test).');
  }
  if (!publishableKey.startsWith('pk_test_') || !secretKey.startsWith('sk_test_')) return null;
  return { publishableKey, secretKey };
}

/**
 * Prefer the CI secret pair. When those two variables are both empty, use a
 * standard development pair if one is already in the environment. Otherwise
 * the caller provisions a keyless development instance.
 */
export function developmentClerkKeys(env: NodeJS.ProcessEnv): {
  publishableKey: string;
  secretKey: string;
} | null {
  const testPublishableKey = (env.CLERK_PUBLISHABLE_KEY_TEST || '').trim();
  const testSecretKey = (env.CLERK_SECRET_KEY_TEST || '').trim();
  if (testPublishableKey || testSecretKey) {
    const fromSecrets = developmentKeyPair(testPublishableKey, testSecretKey);
    if (!fromSecrets) {
      throw new Error(
        'CLERK_PUBLISHABLE_KEY_TEST and CLERK_SECRET_KEY_TEST must both be development keys.'
      );
    }
    return fromSecrets;
  }
  const publishableKey = (
    env.CLERK_PUBLISHABLE_KEY ||
    env.VITE_CLERK_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const secretKey = (env.CLERK_SECRET_KEY || '').trim();
  return developmentKeyPair(publishableKey, secretKey);
}

function applyKeys(publishableKey: string, secretKey: string): void {
  process.env.CLERK_PUBLISHABLE_KEY = publishableKey;
  process.env.VITE_CLERK_PUBLISHABLE_KEY = publishableKey;
  process.env.CLERK_SECRET_KEY = secretKey;
}

async function findEnvLocal(dir: string, depth: number): Promise<string | null> {
  if (depth > 3) return null;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findEnvLocal(full, depth + 1);
      if (nested) return nested;
    }
  }
  const direct = path.join(dir, '.env.local');
  try {
    await readFile(direct, 'utf8');
    return direct;
  } catch {
    return null;
  }
}

async function provisionAccountlessKeys(): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'mmt-clerk-e2e-'));
  const logPath = path.join(root, 'init.log');
  const logFile = await open(logPath, 'w');
  const childEnv = { ...process.env };
  for (const name of [
    'CLERK_PUBLISHABLE_KEY_TEST',
    'CLERK_SECRET_KEY_TEST',
    'CLERK_PUBLISHABLE_KEY',
    'CLERK_SECRET_KEY',
    'VITE_CLERK_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY',
  ]) {
    delete childEnv[name];
  }
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn('npx', clerkE2eInitArgs(), {
      cwd: root,
      stdio: ['ignore', logFile.fd, logFile.fd],
      env: childEnv,
    });
    child.on('error', reject);
    child.on('exit', (exitCode) => resolve(exitCode ?? 1));
  });
  await logFile.close();
  if (code !== 0) {
    const log = redactClerkSecrets(await readFile(logPath, 'utf8'));
    throw new Error(`Could not provision a Clerk development instance (exit ${code}).\n${log}`);
  }
  const envPath = await findEnvLocal(root, 0);
  if (!envPath) throw new Error('Clerk init did not write a development env file.');
  const parsed = parseDotenv(await readFile(envPath, 'utf8'));
  const publishableKey = (
    parsed.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||
    parsed.CLERK_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const secretKey = (parsed.CLERK_SECRET_KEY || '').trim();
  const keys = developmentClerkKeys({
    CLERK_PUBLISHABLE_KEY: publishableKey,
    CLERK_SECRET_KEY: secretKey,
  });
  if (!keys) throw new Error('Clerk init did not write development keys.');
  applyKeys(keys.publishableKey, keys.secretKey);
}

/** Put pk_test / sk_test on the process. Never prints the key values. */
export async function ensureClerkTestKeys(): Promise<void> {
  const existing = developmentClerkKeys(process.env);
  if (existing) {
    applyKeys(existing.publishableKey, existing.secretKey);
    return;
  }
  await provisionAccountlessKeys();
}
