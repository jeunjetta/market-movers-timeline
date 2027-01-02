/**
 * T7 e2e: creator and verifier display names render from the v3 read.
 * Emails, Clerk ids, actor ids, staging_note and submitter_email never appear.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './e2e-test';
import { DuckDBInstance } from '@duckdb/node-api';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';

const FIXTURE_TABS = {
  actors: [
    'id,name,entity_type,tags,clerk_user_id,created_by,staging,staging_note,ticker',
    'act-karin,Karin,person,,,Market Hound,,,',
    'act-user,Signed in,person,registered_user,user_should_hide,Karin,,,',
  ].join('\n'),
  movers: [
    'id,start_at,short_text,long_text,type,potential_impact,created_by,staging,staging_note',
    'm-bot,2026-12-02T10:00:00Z,Bot headline,Bot body,announcement,high,Market Hound,,bot note',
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
    'ver-old,m-bot,40,pending,Older check,Older details,Market Hound,2026-12-02T12:00:00Z,Market Hound,,old note',
    'ver-new,m-bot,90,confirmed,Latest check,Latest details,Karin,2026-12-03T12:00:00Z,Karin,,',
    'ver-human,m-human,80,confirmed,Human check,Human details,Karin,2026-12-01T15:00:00Z,Karin,,',
  ].join('\n'),
  links:
    'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note\n' +
    'e-fed,m-bot,mover,act-karin,actor,involves,neutral,Market Hound,,',
  sources:
    'id,target_id,target_type,url,publisher,source_type,title,published_at,created_by,staging,staging_note\n' +
    'src-live,m-bot,mover,https://example.com/live,example.com,article,Live source,2026-12-01T10:00:00Z,Market Hound,,',
};

async function seedDatabase(file: string): Promise<void> {
  const instance = await DuckDBInstance.create(file);
  const setup = await instance.connect();
  await applyV3Schema(setup);
  const loaded = await loadV3Sheet(setup, { tabs: FIXTURE_TABS });
  if (loaded.success) {
    await setup.run(`
      INSERT INTO actors (id, name, entity_type, tags, created_by)
      VALUES ('act-mail', 'desk@example.com', 'person', ['registered_user'], 'act-market-hound')
    `);
    await setup.run(`
      INSERT INTO movers (id, start_at, short_text, long_text, type, potential_impact, created_by)
      VALUES ('m-mail', '2026-12-03T10:00:00Z', 'Mail headline', 'Mail body', 'announcement', 'high', 'act-mail')
    `);
    await setup.run(`
      INSERT INTO verified (id, id_mover, confidence, conclusion, short_text, long_text, verified_by, verified_at, created_by)
      VALUES ('ver-mail', 'm-mail', 15, 'pending', 'Mail check', 'Mail details', 'act-mail', '2026-12-03T16:00:00Z', 'act-market-hound')
    `);
    await setup.run(`
      INSERT INTO pending_submissions (
        id, submitter_id, status, short_text, long_text, type, start_at, submitter_email, created_by
      ) VALUES (
        'sub-secret', 'user_123', 'pending', 'Queued', 'Queued body', 'event',
        '2026-12-10T09:30:00Z', 'visitor@example.com', 'act-system-import'
      )
    `);
  }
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
  throw new Error('v3 names server did not become healthy');
}

function assertNoPrivateTokens(text: string): void {
  expect(text).not.toContain('desk@example.com');
  expect(text).not.toContain('visitor@example.com');
  expect(text).not.toContain('user_should_hide');
  expect(text).not.toContain('clerk_user_id');
  expect(text).not.toContain('staging_note');
  expect(text).not.toContain('submitter_email');
  expect(text).not.toContain('bot note');
  expect(text).not.toContain('old note');
  expect(text).not.toContain('act-market-hound');
  expect(text).not.toContain('act-karin');
  expect(text).not.toContain('user_123');
}

test('v3 UI shows public names and never emails or ids', async ({ page }) => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v3-names-e2e-'));
  const dbFile = path.join(runtimeDir, 'v3.duckdb');
  await seedDatabase(dbFile);

  const port = test.info().project.name === 'mobile' ? 3106 : 3105;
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

    const graph = (await (await fetch(`${base}/api/market/graph`)).json()) as {
      events: Array<{
        id: string;
        createdByName?: string;
        latestVerification?: { verifierName: string; conclusion: string; confidence: number } | null;
      }>;
    };
    expect(graph.events.find((event) => event.id === 'm-bot')?.createdByName).toBe('Market Hound');
    expect(graph.events.find((event) => event.id === 'm-bot')?.latestVerification?.verifierName).toBe('Karin');
    expect(graph.events.find((event) => event.id === 'm-mail')?.createdByName).toBe('Unknown');
    assertNoPrivateTokens(JSON.stringify(graph));

    await page.goto(`${base}/?event=m-human`);
    await expect(page.getByRole('heading', { name: 'Human headline' })).toBeVisible();
    await page.getByTestId('event-details').locator('summary').click();
    await expect(page.getByTestId('event-created-by')).toContainText('Karin');

    await page.getByRole('button', { name: 'Ledger' }).click();
    await page.getByText('Bot headline').first().click();
    const panel = page.locator('aside').filter({ has: page.getByRole('heading', { name: 'Bot headline' }) });
    await panel.getByTestId('event-details').getByText('Details', { exact: true }).click();
    await expect(panel.getByTestId('event-created-by')).toContainText('Market Hound');
    await expect(panel.getByTestId('event-latest-verification')).toContainText('Karin');
    await expect(panel.getByTestId('event-latest-verification')).toContainText('Checked and confirmed');
    await expect(panel.getByTestId('event-latest-verification')).toContainText('very sure');
    await expect(panel.getByTestId('event-latest-verification')).not.toContainText('confidence 90');
    await expect(panel.getByTestId('event-latest-verification')).toContainText(/(?:EST|EDT)/);

    await expect(panel.getByTestId('event-verification-history')).toBeHidden();
    const earlier = panel.getByText('Earlier checks (1)');
    await earlier.focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByTestId('event-verification-history')).toBeVisible();
    await expect(panel.getByTestId('event-verification-history')).toContainText('Market Hound');
    await expect(panel.getByTestId('event-verification-history')).toContainText('Check still open');
    await expect(panel.getByTestId('event-verification-history')).toContainText('not very sure');
    await expect(panel.getByTestId('event-verification-history')).not.toContainText('Checked and confirmed');

    await page.getByText('Human headline').first().click();
    const human = page.locator('aside').filter({ has: page.getByRole('heading', { name: 'Human headline' }) });
    await human.getByTestId('event-details').getByText('Details', { exact: true }).click();
    await expect(human.getByTestId('event-created-by')).toContainText('Karin');
    await expect(human.getByTestId('event-latest-verification')).toContainText('Karin');

    await page.getByText('Mail headline').first().click();
    const mail = page.locator('aside').filter({ has: page.getByRole('heading', { name: 'Mail headline' }) });
    await mail.getByTestId('event-details').getByText('Details', { exact: true }).click();
    await expect(mail.getByTestId('event-created-by')).toContainText('Unknown');
    await expect(mail.getByTestId('event-latest-verification')).toContainText('Unknown');

    assertNoPrivateTokens(await page.locator('body').innerText());
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
