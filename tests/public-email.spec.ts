/**
 * #134: public API and page payloads must not leak email addresses.
 * Display names stay public. The fixture writes emails into stored rows after load.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './e2e-test';
import { DuckDBInstance } from '@duckdb/node-api';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';
import { containsPublicEmail } from '../src/lib/public-email.js';

const FIXTURE_TABS = {
  actors: [
    'id,name,entity_type,tags,clerk_user_id,created_by,staging,staging_note,ticker',
    'act-karin,Karin,person,,,Market Hound,,,',
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,potential_impact,created_by,staging,staging_note',
    'm-human,2026-12-01T10:00:00Z,Human headline,Human body,announcement,high,Karin,,',
  ].join('\n'),
  event_groups:
    'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note\n' +
    'g-live,December macro,Macro week,theme,2026-12-01T00:00:00Z,2026-12-07T00:00:00Z,Market Hound,,',
  price_move:
    'id,ticker,start_at,end_at,price_delta_pct,bounce_back,created_by,staging,staging_note\n' +
    'pm-live,BTC-USD,2026-12-02T10:00:00Z,2026-12-02T11:00:00Z,-1.2,no,Market Hound,,',
  verified: [
    'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note',
    'ver-human,m-human,80,confirmed,Human check,Human details,Karin,2026-12-01T15:00:00Z,Karin,,',
  ].join('\n'),
  links:
    'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note\n' +
    'e-fed,m-human,mover,act-karin,actor,involves,neutral,Karin,,',
  sources:
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,staging,staging_note\n' +
    'src-live,m-human,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Karin,,',
};

async function seedDatabase(file: string): Promise<void> {
  const instance = await DuckDBInstance.create(file);
  const setup = await instance.connect();
  await applyV3Schema(setup);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  if (!loaded.success) {
    setup.closeSync();
    instance.closeSync();
    throw new Error(loaded.errors.map((error) => error.message).join(' | '));
  }
  await setup.run(`
    UPDATE verified
    SET short_text = 'Byline desk@example.com',
        long_text = 'Reporter desk [at] theblock.co confirmed the print',
        other_motive = 'tip newsroom＠example.com'
    WHERE id = 'ver-human'
  `);
  await setup.run(`
    UPDATE movers
    SET long_text = 'Contact desk@example.com for the human note'
    WHERE id = 'm-human'
  `);
  await setup.run(`
    UPDATE sources
    SET title = 'Story by desk@example.com',
        url = 'https://example.com/live?author=desk@example.com'
    WHERE id = 'src-live'
  `);
  setup.closeSync();
  instance.closeSync();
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
  throw new Error('email redaction server did not become healthy');
}

test('public API and page payloads strip emails and keep display names', async ({ page }) => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-email-e2e-'));
  const dbFile = path.join(runtimeDir, 'v3.duckdb');
  await seedDatabase(dbFile);

  const port = test.info().project.name === 'mobile' ? 3116 : 3115;
  const child: ChildProcess = spawn('npx', ['tsx', 'server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      MOTHERDUCK_TOKEN: '',
      DUCKDB_PATH: dbFile,
      MARKET_GRAPH_DATA_FILE: path.join(runtimeDir, 'market_graph.json'),
      BTC_CANDLES_CACHE_FILE: path.join(runtimeDir, 'btc.json'),
      MMT_PERSIST_PRICE_BARS: '0',
    },
    stdio: 'ignore',
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitForHealth(base);

    for (const pathName of [
      '/api/v3/verified',
      '/api/v3/movers',
      '/api/v3/sources',
      '/api/v3/movers/m-human/verification',
      '/api/market/graph',
      '/',
    ]) {
      const body = await (await fetch(`${base}${pathName}`)).text();
      expect(containsPublicEmail(body), pathName).toBe(false);
      expect(body, pathName).not.toContain('desk@example.com');
      expect(body, pathName).not.toContain('theblock.co');
    }

    const verified = (await (await fetch(`${base}/api/v3/verified`)).json()) as {
      verified: Array<{ verified_by_name: string | null; created_by_name: string | null; long_text: string }>;
    };
    expect(verified.verified[0]?.verified_by_name).toBe('Karin');
    expect(verified.verified[0]?.created_by_name).toBe('Karin');
    expect(verified.verified[0]?.long_text).toContain('email redacted');

    await page.goto(`${base}/?event=m-human`);
    await expect(page.getByRole('heading', { name: 'Human headline' })).toBeVisible();
    await page.getByTestId('event-details').locator('summary').click();
    await expect(page.getByTestId('event-created-by')).toContainText('Karin');
    const html = await page.content();
    expect(containsPublicEmail(html)).toBe(false);
    expect(html).not.toContain('desk@example.com');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
