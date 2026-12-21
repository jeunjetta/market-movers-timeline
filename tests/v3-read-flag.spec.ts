/**
 * T6 e2e: with MMT_READ_V3 on, the site reads a seeded v3 DuckDB file.
 * The default Playwright server leaves the flag off and keeps the JSON path.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { DuckDBInstance } from '@duckdb/node-api';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';


const FIXTURE_TABS = {
  actors: 'id,name,entity_type,created_by,staging,staging_note,ticker\nact-fed,Federal Reserve,regulator,Market Hound,,,',
  movers:
    'id,start_at,short_text,long_text,type,potential_impact,perceived_impact_pathway,who_benefits,is_commentary,created_by,staging,staging_note\n' +
    'm-move,2026-12-01T10:00:00Z,Linked drop,A linked BTC drop,announcement,low,ETF desks sold,short sellers,false,Market Hound,,',
  event_groups:
    'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note\n' +
    'g-live,December macro,Macro week,theme,2026-12-01T00:00:00Z,2026-12-07T00:00:00Z,Market Hound,,',
  price_move:
    'id,ticker,start_at,end_at,price_delta_pct,bounce_back,created_by,staging,staging_note\n' +
    'pm-live,BTC-USD,2026-12-01T10:00:00Z,2026-12-01T11:00:00Z,-6.2,partial,Market Hound,,',
  verified:
    'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note\n' +
    'ver-new,m-move,90,confirmed,Latest check,Latest details,Market Hound,2026-12-02T12:00:00Z,Market Hound,,',
  links:
    'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note\n' +
    'e-fed,m-move,mover,act-fed,actor,involves,negative,Market Hound,,',
  sources:
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,staging,staging_note\n' +
    'src-live,m-move,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,,',
};

async function seedDatabase(file: string): Promise<void> {
  const instance = await DuckDBInstance.create(file);
  const setup = await instance.connect();
  await applyV3Schema(setup);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  setup.closeSync();
  instance.closeSync();
  if (!loaded.success) {
    throw new Error(loaded.errors.map((error) => error.message).join(' | '));
  }
}

async function waitForHealth(base: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* server is still starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('v3 server did not become healthy');
}

test('flag on serves the seeded v3 dataset', async ({ page }) => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-e2e-'));
  const dbFile = path.join(runtimeDir, 'v3.duckdb');
  await seedDatabase(dbFile);

  const port = test.info().project.name === 'mobile' ? 3104 : 3103;
  const child: ChildProcess = spawn('npx', ['tsx', 'server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      MOTHERDUCK_TOKEN: '',
      MMT_READ_V3: '1',
      DUCKDB_PATH: dbFile,
      MARKET_GRAPH_DATA_FILE: path.join(runtimeDir, 'market_graph.json'),
      BTC_CANDLES_CACHE_FILE: path.join(runtimeDir, 'btc.json'),
    },
    stdio: 'ignore',
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitForHealth(base);
    const graph = (await (await fetch(`${base}/api/market/graph`)).json()) as {
      events: Array<{ id: string; title?: string; summary?: string }>;
    };
    expect(graph.events.map((event) => event.id)).toEqual(['m-move']);

    await page.goto(`${base}/`);
    await expect(page.getByText('Linked drop').first()).toBeVisible();
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
