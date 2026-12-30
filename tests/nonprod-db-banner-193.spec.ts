import { expect, test } from '@playwright/test';

test('shows dismissible non-prod auto-selected DB banner with Copy button outside prod (#193)', async ({
  page,
}) => {
  await page.route('**/api/health**', async (route) => {
    const deep = new URL(route.request().url()).searchParams.get('deep') === '1';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        deep
          ? {
              ok: true,
              status: 'ok',
              environment: 'dev',
              db: {
                backend: 'motherduck',
                database: 'market-movers-db-20261227-234357-dev',
                autoSelected: true,
                warning:
                  'No MOTHERDUCK_DB or DUCKDB_PATH set; auto-selected latest MotherDuck clone "market-movers-db-20261227-234357-dev".',
                connected: true,
                barCount: 100,
              },
            }
          : { ok: true, status: 'ok', environment: 'dev', buildVersion: 'v1.0.0' }
      ),
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem('mmt-landing-journey', JSON.stringify({ choice: 'skipped', timestampMs: null }));
  });
  await page.goto('/');
  const banner = page.getByRole('status', { name: 'Non-production database notice' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('dev');
  await expect(banner).toContainText('market-movers-db-20261227-234357-dev');
  await expect(
    banner.getByRole('button', { name: 'Copy MOTHERDUCK_DB=market-movers-db-20261227-234357-dev' })
  ).toBeVisible();

  await banner.getByRole('button', { name: 'Dismiss database notice' }).click();
  await expect(banner).toBeHidden();
});

test('never shows the non-prod DB banner when /api/health reports environment=prod (#193)', async ({
  page,
}) => {
  const deepCalls: string[] = [];
  await page.route('**/api/health**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('deep') === '1') deepCalls.push(url.pathname);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'ok',
        environment: 'prod',
        buildVersion: 'v1.0.0',
      }),
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem('mmt-landing-journey', JSON.stringify({ choice: 'skipped', timestampMs: null }));
  });
  const liveHealth = page.waitForRequest(
    (request) => request.url().includes('/api/health') && !request.url().includes('deep=1')
  );
  await page.goto('/');
  await liveHealth;
  await expect(
    page.getByRole('status', { name: 'Non-production database notice' })
  ).toHaveCount(0);
  expect(deepCalls).toEqual([]);
});
