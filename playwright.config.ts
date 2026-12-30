/**
 * Tablet & mobile UI regression harness (issue #39, Playwright half).
 *
 * Serves the built production bundle the way Cloud Run does (`npm run build`,
 * then `tsx server.ts` with `NODE_ENV=production`) — not the Vite dev server.
 * The public read is v3. A temp DuckDB file is seeded from fixture CSVs before
 * the server starts, so a run never connects to MotherDuck and does not write
 * `data/*.json`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { E2E_CLOCK_MS } from './tests/e2e-clock';

const port = 3101;
const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-pw-'));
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
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'tablet',
      use: { ...chromium, viewport: { width: 720, height: 900 }, hasTouch: true },
    },
    {
      name: 'mobile',
      use: { ...chromium, viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
  webServer: {
    command: 'npx tsx tests/e2e-v3-seed.ts && npm run build && npx tsx server.ts',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: serverEnv(),
  },
});
