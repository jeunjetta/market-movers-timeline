import { spawn } from 'node:child_process';
import { clerkModalTestPlan, SKIPPED_CLERK_TEST_SECRETS } from './clerk-e2e-keys.js';

const plan = clerkModalTestPlan(process.env);
if (plan.action === 'skip') {
  console.log(SKIPPED_CLERK_TEST_SECRETS);
  process.exit(0);
}

process.env.CLERK_PUBLISHABLE_KEY = plan.publishableKey;
process.env.VITE_CLERK_PUBLISHABLE_KEY = plan.publishableKey;
process.env.CLERK_SECRET_KEY = plan.secretKey;

const child = spawn('npx', ['playwright', 'test', '-c', 'playwright.clerk.config.ts'], {
  stdio: 'inherit',
  env: process.env,
});

const code = await new Promise<number>((resolve, reject) => {
  child.on('error', reject);
  child.on('exit', (exitCode) => resolve(exitCode ?? 1));
});

process.exit(code);
