import { spawn } from 'node:child_process';
import { ensureClerkTestKeys } from './clerk-e2e-keys.js';

await ensureClerkTestKeys();

const child = spawn('npx', ['playwright', 'test', '-c', 'playwright.clerk.config.ts'], {
  stdio: 'inherit',
  env: process.env,
});

const code = await new Promise<number>((resolve, reject) => {
  child.on('error', reject);
  child.on('exit', (exitCode) => resolve(exitCode ?? 1));
});

process.exit(code);
