/**
 * Regression for #171: chart ticker search / Filters > Asset.
 *
 * Belongs in tests/ of jeunjetta/market-movers-timeline (same setup as tests/price-chart.spec.ts).
 * Local copy only; not pushed.
 *
 * Read-only run against prod:
 *   QC_BASE_URL=https://marketmoverstimeline.com npx playwright test -c /workspace/qc-search-bug/playwright.prod.config.ts
 *
 * Expected to FAIL on main f124e20 / prod 00078-8c8:
 *  - PriceChart always fetches BTC-USD (src/components/PriceChart.tsx:175-176) and labels the
 *    series 'BTC-USD' (:311); the component has no ticker prop.
 *  - Filters > Asset only filters event pins (src/App.tsx:251-253); the plotted series stays BTC.
 */

import { expect, test, type Page } from '@playwright/test';

function timelineSection(page: Page) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: /Trend & Market Movers/ }),
  });
}

async function openChart(page: Page) {
  await page.goto('/');
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible({ timeout: 60_000 });
  await expect(chart.getByTestId('price-chart-canvas')).toHaveAttribute('data-bar-count', /^[1-9]\d*$/, {
    timeout: 30_000,
  });
  return chart;
}

/** Tickers requested from /api/market/prices. */
function trackPriceTickers(page: Page): string[] {
  const tickers: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/market/prices') return;
    for (const t of (url.searchParams.get('tickers') ?? '').split(',')) {
      if (t.trim()) tickers.push(t.trim().toUpperCase());
    }
  });
  return tickers;
}

async function pickAsset(page: Page, asset: string) {
  const select = page.getByLabel('Asset', { exact: true });
  if (!(await select.isVisible().catch(() => false))) {
    await timelineSection(page).getByRole('button', { name: /Filters/ }).click();
  }
  await expect(select).toBeVisible();
  await select.selectOption(asset);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2500);
}

async function chartIsDrawn(page: Page) {
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toBeVisible();
  expect(Number(await canvas.getAttribute('data-bar-count'))).toBeGreaterThan(0);
}

const chartAria = (page: Page) => timelineSection(page).getByRole('application');

test('search, then Asset NVDA plots NVDA, and stays on NVDA after clearing the search', async ({ page }) => {
  const tickers = trackPriceTickers(page);
  await openChart(page);
  const search = page.getByLabel('Filter chart', { exact: true });

  // 1) Search something.
  await search.fill('ETH');
  await page.waitForTimeout(2500);
  await chartIsDrawn(page);

  // 2) Put another ticker in via Filters > Asset.
  tickers.length = 0;
  await pickAsset(page, 'NVDA');
  await chartIsDrawn(page);
  expect(tickers, 'chart should request NVDA bars after choosing Asset NVDA').toContain('NVDA');
  await expect(chartAria(page), 'chart label should name NVDA, not stay on BTC').toHaveAttribute(
    'aria-label',
    /NVDA/
  );

  // 3) Clear the search box: chart must still work and keep the chosen ticker.
  const clear = page.getByLabel('Clear chart search');
  if (await clear.isVisible().catch(() => false)) await clear.click();
  else await search.fill('');
  await page.waitForTimeout(2500);
  await chartIsDrawn(page);
  await expect(chartAria(page)).toHaveAttribute('aria-label', /NVDA/);

  // 4) Search again after clearing: plot still drawn and still on the chosen ticker.
  await search.fill('SOL');
  await page.waitForTimeout(2500);
  await chartIsDrawn(page);
  await expect(chartAria(page)).toHaveAttribute('aria-label', /NVDA/);
});

test('switching Asset NVDA -> ETH-USD -> BTC/USD updates the plotted series each time', async ({ page }) => {
  const tickers = trackPriceTickers(page);
  await openChart(page);

  tickers.length = 0;
  await pickAsset(page, 'NVDA');
  expect(tickers, 'NVDA chosen').toContain('NVDA');

  tickers.length = 0;
  await pickAsset(page, 'ETH-USD');
  expect(tickers, 'ETH-USD chosen').toContain('ETH-USD');

  await pickAsset(page, 'BTC/USD');
  await chartIsDrawn(page);
  await expect(chartAria(page)).toHaveAttribute('aria-label', /BTC\/USD/);
});
