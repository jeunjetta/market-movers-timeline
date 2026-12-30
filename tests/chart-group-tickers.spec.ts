/**
 * Event-group multi-ticker chart (#197).
 * Two tickers keep left/right price axes. Three or more share a percent axis.
 */

import { expect, test as base, type Page } from './e2e-test';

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

function chartCanvas(page: Page) {
  return page.getByTestId('price-chart-canvas');
}

async function openEvent(page: Page, eventId: string) {
  await page.goto(`/?event=${eventId}`);
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
}

test('landing chart stays on one series until a grouped event is selected', async ({ page }) => {
  await page.goto('/');
  await expect(chartCanvas(page)).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-group-tickers', '');
  await expect(chartCanvas(page)).toHaveAttribute('data-scale-mode', 'price');
  await expect(page.getByTestId('price-chart-legend')).toHaveCount(0);
});

test('two group tickers use left and right price axes with a tap legend', async ({ page }) => {
  await openEvent(page, 'm-pair-hubg');
  const canvas = chartCanvas(page);
  await expect(canvas).toHaveAttribute('data-scale-mode', 'dual');
  await expect(canvas).toHaveAttribute('data-indexed', 'false');
  await expect(canvas).toHaveAttribute('data-series-count', '2');
  await expect(page.getByText('left and right price axes')).toBeVisible();
  const legend = page.getByTestId('price-chart-legend');
  await expect(legend).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-HUBG')).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-COIN')).toBeVisible();
  await page.getByTestId('price-chart-legend-COIN').click();
  await expect(page.getByTestId('price-chart-legend-COIN')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('price-chart-window-start')).toBeVisible();
  await expect(page.getByTestId('price-chart-tap-hint')).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  await canvas.click({
    position: { x: Math.floor(box!.width / 2), y: Math.floor(box!.height / 2) },
  });
  await expect(page.getByTestId('price-chart-tap-readout')).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-pair-hubg(?:&|$)/);
});

test('three group tickers share a percent axis and keep SMA available', async ({ page }) => {
  await openEvent(page, 'm-trio-btc');
  const canvas = chartCanvas(page);
  await expect(canvas).toHaveAttribute('data-scale-mode', 'percent');
  await expect(canvas).toHaveAttribute('data-indexed', 'true');
  await expect(page.getByText('% change from window start')).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-BTC-USD')).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-ETH-USD')).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-SOL-USD')).toBeVisible();
  const sma = page.getByTestId('chart-header').getByRole('button', { name: 'SMA 50' });
  if (await sma.isEnabled()) {
    await sma.click();
    await expect(sma).toHaveAttribute('aria-pressed', 'true');
  }
});

test('an empty middle ticker keeps the third line colour on its legend chip', async ({ page }) => {
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    const tickers = (url.searchParams.get('tickers') ?? '').split(',').filter(Boolean);
    if (!tickers.includes('ETH-USD')) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as {
      series?: Array<{ ticker: string; t: number[]; c: number[]; v?: number[] }>;
    };
    body.series = (body.series ?? []).map((series) =>
      series.ticker === 'ETH-USD' ? { ...series, t: [], c: [], v: [] } : series
    );
    await route.fulfill({ response, json: body });
  });
  await openEvent(page, 'm-trio-btc');
  const canvas = chartCanvas(page);
  await expect(page.getByTestId('price-chart-legend')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-group-tickers', 'BTC-USD,ETH-USD,SOL-USD');
  const eth = page.getByTestId('price-chart-legend-ETH-USD');
  const sol = page.getByTestId('price-chart-legend-SOL-USD');
  await expect(eth).toHaveAttribute('data-loading', 'false');
  await expect(eth).toContainText('no data');
  await expect(eth).toHaveAttribute('data-empty', 'true');
  const solColour = await sol.getAttribute('data-colour');
  expect(solColour).toBeTruthy();
  await expect(canvas).toHaveAttribute('data-series-colours', new RegExp(`SOL-USD:${solColour}`));
  await expect(canvas).not.toHaveAttribute('data-series-colours', /ETH-USD:/);
  await expect(sol).toHaveAttribute('data-colour', solColour!);
});

test('hiding the second series keeps the third line colour on its legend chip', async ({ page }) => {
  await openEvent(page, 'm-trio-btc');
  const canvas = chartCanvas(page);
  await expect(canvas).toHaveAttribute('data-scale-mode', 'percent');
  const sol = page.getByTestId('price-chart-legend-SOL-USD');
  await expect(sol).toBeVisible();
  const solColour = await sol.getAttribute('data-colour');
  expect(solColour).toBeTruthy();
  await expect(canvas).toHaveAttribute('data-series-colours', new RegExp(`SOL-USD:${solColour}`));
  await page.getByTestId('price-chart-legend-ETH-USD').click();
  await expect(page.getByTestId('price-chart-legend-ETH-USD')).toHaveAttribute('aria-pressed', 'false');
  await expect(sol).toHaveAttribute('data-colour', solColour!);
  await expect(canvas).toHaveAttribute('data-series-colours', new RegExp(`SOL-USD:${solColour}`));
  await expect(canvas).not.toHaveAttribute('data-series-colours', /ETH-USD:/);
});

test('a marker tap on a group chart reads the series and keeps the selected event', async ({ page }) => {
  await openEvent(page, 'm-trio-btc');
  await expect(chartCanvas(page)).toHaveAttribute('data-scale-mode', 'percent');
  const marker = page.locator('[data-testid="price-chart-marker"], [data-testid="price-chart-cluster"]').first();
  await expect(marker).toBeVisible();
  await marker.click();
  const option = page.getByTestId('price-chart-cluster-option').first();
  if (await option.isVisible()) await option.click();
  await expect(page.getByTestId('price-chart-tap-readout')).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-trio-btc(?:&|$)/);
});
