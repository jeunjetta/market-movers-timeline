/**
 * Signed-out comment box → Clerk modal. Separate from playwright.config.ts so
 * the anonymous tablet/mobile suite stays on a server with no Clerk key.
 * Development keys only. `scripts/run-clerk-e2e.ts` skips the run when they are unset.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { E2E_CLOCK_MS } from './tests/e2e-clock';

const port = 3102;
const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-clerk-pw-'));
const duckDbFile = path.join(runtimeDir, 'v3.duckdb');

function serverEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.MOTHERDUCK_TOKEN;
  delete env.MMT_READ_V3;
  env.NODE_ENV = 'production';
  env.HOST = '127.0.0.1';
  env.PORT = String(port);
  env.DUCKDB_PATH = duckDbFile;
  env.MARKET_GRAPH_DATA_FILE = path.join(runtimeDir, 'market_graph.json');
  env.BTC_CANDLES_CACHE_FILE = path.join(runtimeDir, 'btc_candles_cache.json');
  env.MMT_PERSIST_PRICE_BARS = '0';
  env.MMT_NOW_MS = String(E2E_CLOCK_MS);
  return env;
}

const chromium = {
  ...devices['Desktop Chrome'],
  launchOptions: {
    args: ['--disable-dev-shm-usage'],
  },
};

export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'clerk-setup',
      testMatch: '**/clerk-testing.setup.ts',
    },
    {
      name: 'tablet',
      dependencies: ['clerk-setup'],
      testMatch: '**/comment-signin.clerk.ts',
      use: { ...chromium, viewport: { width: 720, height: 900 } },
    },
  ],
  webServer: {
    command: 'npx tsx tests/e2e-v3-seed.ts && npm run build && npx tsx server.ts',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: serverEnv(),
  },
});
