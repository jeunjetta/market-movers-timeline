/**
 * Chart header remainder (#172): SMA 50, EMA 20, volume, and URL persistence.
 * Extra projects cover touch at 820 and 1024 widths.
 */

import { expect, test as base, type Page } from '@playwright/test';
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

function chartCanvas(page: Page) {
  return page.getByTestId('price-chart-canvas');
}

function chartHeader(page: Page) {
  return page.getByTestId('chart-header');
}

async function openChart(page: Page, path = '/') {
  await page.goto(path);
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
}

function dailySeries(ticker: string, count: number, withVolume: boolean, zeroVolume = false) {
  const day = 86_400_000;
  const end = Date.now();
  const t: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  for (let i = 0; i < count; i += 1) {
    t.push(end - (count - i) * day);
    c.push(100 + i);
    v.push(zeroVolume ? 0 : 1_000 + i);
  }
  return {
    ticker,
    label: ticker,
    unit: 'usd',
    session: '24x7',
    normalize: 'percent',
    axis: 'primary',
    interval: '1d',
    source: 'fixture',
    fetchedAt: new Date().toISOString(),
    stale: false,
    t,
    c,
    ...(withVolume ? { v } : {}),
  };
}

async function mockDailyBars(page: Page, count: number, withVolume: boolean, zeroVolume = false) {
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    const ticker = url.searchParams.get('tickers') ?? 'BTC-USD';
    if (url.searchParams.get('interval') !== '1d') {
      if (!withVolume) {
        await route.continue();
        return;
      }
      const hourly = dailySeries(ticker, 24, true, zeroVolume);
      hourly.interval = '1h';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          generatedAt: new Date().toISOString(),
          interval: '1h',
          from: new Date().toISOString(),
          to: new Date().toISOString(),
          series: [hourly],
          errors: [],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        interval: '1d',
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        series: [dailySeries(ticker, count, withVolume, zeroVolume)],
        errors: [],
      }),
    });
  });
}

test('header toggles SMA 50, EMA 20, SMA 200, and volume', async ({ page }) => {
  await mockDailyBars(page, 200, true);
  await openChart(page);
  const header = chartHeader(page);
  await expect(header.getByRole('button', { name: 'SMA 50' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'EMA 20' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'SMA 200' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'Volume' })).toBeEnabled();

  await header.getByRole('button', { name: 'SMA 50' }).click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
  await header.getByRole('button', { name: 'EMA 20' }).click();
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');
  await header.getByRole('button', { name: 'SMA 200' }).click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma', '200');
  await header.getByRole('button', { name: 'Volume' }).click();
  await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'on');
});

test('shared URL restores ticker, indicators, overlay, and range', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await mockDailyBars(page, 200, true);
  await openChart(page, '/?ticker=NVDA&indicators=sma50,ema20,volume&overlay=0&range=occurred');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NVDA');
  await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');
  await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'on');
  await expect(chartHeader(page).getByRole('button', { name: 'BTC overlay' })).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await page.getByRole('button', { name: 'Filters ▾', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Range' })).toHaveValue('occurred');
});

test('indicator toggles write the URL and back/forward restore them', async ({ page }) => {
  await mockDailyBars(page, 200, true);
  await openChart(page);
  await chartHeader(page).getByRole('button', { name: 'SMA 50' }).click();
  await expect(page).toHaveURL(/indicators=sma50/);
  await chartHeader(page).getByRole('button', { name: 'EMA 20' }).click();
  await expect(page).toHaveURL(/indicators=sma50(?:%2C|,)ema20/);

  await page.goBack();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', 'off');
  await expect(page).toHaveURL(/indicators=sma50/);

  await page.goForward();
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');
});

test('overlay on still draws SMA and EMA on the percent chart', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await mockDailyBars(page, 200, true);
  await openChart(page, '/?event=m-hubg');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');
  await expect(chartHeader(page).getByRole('button', { name: 'BTC overlay' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'true');
  await chartHeader(page).getByRole('button', { name: 'SMA 50' }).click();
  await chartHeader(page).getByRole('button', { name: 'EMA 20' }).click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');
  await expect(chartCanvas(page)).toHaveAttribute('data-overlay', 'BTC-USD');
});

test('hides the Volume toggle when every loaded bar has null or zero volume', async ({ page }) => {
  await mockDailyBars(page, 200, true, true);
  await openChart(page);
  await expect(chartHeader(page).getByRole('button', { name: 'Volume' })).toHaveCount(0);
  await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'off');
});

test('BTC overlay toggle keeps SMA, EMA, and Volume available on a stock event', async ({
  page,
}) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await mockDailyBars(page, 200, true);
  await openChart(page, '/?event=m-hubg');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');
  const header = chartHeader(page);
  const overlay = header.getByRole('button', { name: 'BTC overlay' });
  await expect(overlay).toBeVisible();
  await expect(header.getByRole('button', { name: 'SMA 50' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'EMA 20' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'SMA 200' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'Volume' })).toBeEnabled();

  await overlay.click();
  await expect(overlay).toHaveAttribute('aria-pressed', 'false');
  await expect(header.getByRole('button', { name: 'SMA 50' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'EMA 20' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'SMA 200' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'Volume' })).toBeEnabled();

  await overlay.click();
  await expect(overlay).toHaveAttribute('aria-pressed', 'true');
  await expect(header.getByRole('button', { name: 'SMA 200' })).toBeEnabled();
  await expect(header.getByRole('button', { name: 'SMA 200' })).not.toHaveAttribute(
    'title',
    /0 loaded/
  );
});

test('search history Back restores the prior ticker instead of an unresolved symbol', async ({
  page,
}) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await openChart(page);
  await chartHeader(page).getByRole('button', { name: 'EMA 20' }).click();
  await expect(page).toHaveURL(/indicators=ema20/);

  const search = chartHeader(page).getByRole('textbox', { name: 'Filter chart' });
  await search.pressSequentially('NET');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NET');
  await expect(page).toHaveURL(/[?&]ticker=NET(?:&|$)/);

  await page.goBack();
  await expect(chartCanvas(page)).not.toHaveAttribute('data-ticker', 'NSANY');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'BTC-USD');
  await expect(page).toHaveURL(/indicators=ema20/);
  await expect(page).not.toHaveURL(/ticker=NSANY/);
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');

  await page.goForward();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NET');

  await search.fill('SOL');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'SOL-USD');
  await page.goBack();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NET');
  await expect(page).toHaveURL(/[?&]ticker=NET(?:&|$)/);
});

test('load / then search then Back restores the original landing ticker', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await openChart(page, '/');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'BTC-USD');
  await expect(page).toHaveURL(/[?&]event=/);
  await expect(page).toHaveURL(/[?&]ticker=BTC-USD(?:&|$)/);
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-bar-count')))
    .toBeGreaterThan(0);
  const originalTicker = await chartCanvas(page).getAttribute('data-ticker');

  await chartHeader(page).getByRole('textbox', { name: 'Filter chart' }).fill('NET');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NET');
  await expect(page).toHaveURL(/[?&]ticker=NET(?:&|$)/);

  await page.goBack();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', originalTicker ?? 'BTC-USD');
  await expect(chartCanvas(page)).not.toHaveAttribute('data-ticker', 'NSANY');
  await expect(page).not.toHaveURL(/ticker=NSANY/);
  await expect(page.getByTestId('price-chart-empty')).toHaveCount(0);
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-bar-count')))
    .toBeGreaterThan(0);
});

test('unknown URL tickers fall back to the default chart series', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await openChart(page, '/?ticker=DOGE-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'BTC-USD');
  await expect(page.getByText('No price data for DOGE-USD in this window.')).toHaveCount(0);
});

test('?event= still selects the event and Filters Asset overrides the followed ticker', async ({
  page,
}) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await openChart(page, '/?event=m-hubg');
  await expect(page).toHaveURL(/[?&]event=m-hubg(?:&|$)/);
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');

  await page.getByRole('button', { name: 'Filters ▾', exact: true }).click();
  await page.getByRole('combobox', { name: 'Asset' }).selectOption('NVDA');
  await page.keyboard.press('Escape');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NVDA');
  await expect(page).toHaveURL(/[?&]event=m-hubg(?:&|$)/);
  await expect(page).toHaveURL(/[?&]ticker=NVDA(?:&|$)/);

  await page.reload();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NVDA');
  await expect(page).toHaveURL(/[?&]event=m-hubg(?:&|$)/);
});

test.describe('touch viewports', () => {
  for (const width of [820, 1024] as const) {
    test(`header toggles work with touch at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockDailyBars(page, 200, true);
      await openChart(page);
      const header = chartHeader(page);
      const sma50 = header.getByRole('button', { name: 'SMA 50' });
      await expect(sma50).toBeEnabled();
      await sma50.tap();
      await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
      await header.getByRole('button', { name: 'Volume' }).tap();
      await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'on');
      const search = header.getByRole('textbox', { name: 'Filter chart' });
      await search.tap();
      await search.fill('NVDA');
      await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'NVDA');
    });
  }
});
