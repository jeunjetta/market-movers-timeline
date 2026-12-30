/**
 * Issue #194: Clicking the top-left MarketMovers brand link returns to bare `/`
 * with no event selected and all workspace/chart filters reset.
 */

import { expect, test as base } from '@playwright/test';
import { E2E_CLOCK_MS } from './e2e-clock';

const test = base.extend<{ diagnostics: void }>({
  diagnostics: [
    async ({ page }, use) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await use();
      expect(pageErrors, `uncaught pageerror:\n${pageErrors.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

test('clicking MarketMovers returns to bare / with no event selected and filters reset', async ({
  page,
}) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.addInitScript(() => {
    localStorage.setItem('mmt-landing-journey', JSON.stringify({ choice: 'skipped', timestampMs: null }));
  });
  await page.goto('/?ticker=NVDA&indicators=sma50&range=occurred&extra=1');

  const brandLink = page.getByRole('link', { name: /MarketMovers/ });
  await expect(brandLink).toBeVisible();
  await expect(brandLink).toHaveAttribute('href', '/');

  // Also set an active Event type filter and search query so we verify all filters reset.
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.getByLabel('Event type').selectOption('macro');
  await page.getByLabel('Asset').selectOption('ETH-USD');
  await page.getByRole('button', { name: /Filters/ }).click();

  const chartHeader = page.getByTestId('chart-header');
  await chartHeader.getByRole('textbox').fill('FOMC');

  // Switch away from the home view so we also verify returning to Compare.
  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ledger', exact: true })).toHaveAttribute(
    'aria-current',
    'page'
  );

  await brandLink.click();

  // URL must be bare `/` with no query string or hash qualifiers.
  await expect
    .poll(() =>
      page.evaluate(() => ({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
      }))
    )
    .toEqual({ pathname: '/', search: '', hash: '' });

  // Home view (Compare) is active and no event is selected.
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-current',
    'page'
  );
  await expect(
    page.getByText(/Select any event on the BTC timeline or any card in the network graph/i)
  ).toBeVisible();

  // Chart header search and indicator toggles are reset.
  await expect(chartHeader.getByRole('textbox')).toHaveValue('');
  await expect(chartHeader.getByRole('button', { name: 'SMA 50', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  );

  // Filters menu shows default values (All dates, All types, BTC/USD asset).
  await page.getByRole('button', { name: /Filters/ }).click();
  await expect(page.getByLabel('Range')).toHaveValue('all');
  await expect(page.getByLabel('Event type')).toHaveValue('all');
  await expect(page.getByLabel('Asset')).toHaveValue('BTC/USD');
});
