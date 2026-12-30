/**
 * Issue #186: prod-shaped MU bars, late daily arrivals, and future deep links.
 * Runs at the tablet and mobile projects in playwright.config.ts.
 */

import { expect, test as base, type Page } from './e2e-test';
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

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function chartCanvas(page: Page) {
  return page.getByTestId('price-chart-canvas');
}

function chartHeader(page: Page) {
  return page.getByTestId('chart-header');
}

function muHourlySeries() {
  const t: string[] = [];
  const c: string[] = [];
  const v: Array<string | null> = [];
  const start = E2E_CLOCK_MS - 7 * DAY_MS;
  const end = E2E_CLOCK_MS + DAY_MS;
  let close = 820;
  for (let ts = start; ts <= end; ts += HOUR_MS) {
    close += 0.35;
    t.push(String(ts + 30 * 60_000));
    c.push(close.toFixed(4));
    v.push(t.length % 11 === 0 ? null : '0');
  }
  return {
    ticker: 'MU',
    label: 'MU',
    unit: 'usd',
    session: 'us-equity',
    normalize: 'percent',
    axis: 'primary',
    interval: '1h',
    source: 'yahoo',
    fetchedAt: new Date(E2E_CLOCK_MS).toISOString(),
    stale: false,
    t,
    c,
    v,
  };
}

function muDailySeries() {
  const t: string[] = [];
  const c: string[] = [];
  const v: string[] = [];
  let close = 240;
  for (let i = 220; i >= 0; i -= 1) {
    close += 0.8;
    const ts = E2E_CLOCK_MS - i * DAY_MS - (E2E_CLOCK_MS % DAY_MS) + 14.5 * HOUR_MS;
    t.push(String(Math.round(ts)));
    c.push(close.toFixed(4));
    v.push(String(1_000_000 + i));
  }
  return {
    ticker: 'MU',
    label: 'MU',
    unit: 'usd',
    session: 'us-equity',
    normalize: 'percent',
    axis: 'primary',
    interval: '1d',
    source: 'yahoo',
    fetchedAt: new Date(E2E_CLOCK_MS).toISOString(),
    stale: false,
    t,
    c,
    v,
  };
}

async function mockMuPrices(page: Page, dailyDelayMs: number) {
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    const ticker = url.searchParams.get('tickers') ?? '';
    if (ticker !== 'MU') {
      await route.continue();
      return;
    }
    const interval = url.searchParams.get('interval');
    if (interval === '1d' && dailyDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, dailyDelayMs));
    }
    const series = interval === '1d' ? muDailySeries() : muHourlySeries();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date(E2E_CLOCK_MS).toISOString(),
        interval: interval === '1d' ? '1d' : '1h',
        from: new Date(E2E_CLOCK_MS - 7 * DAY_MS).toISOString(),
        to: new Date(E2E_CLOCK_MS).toISOString(),
        series: [series],
        errors: [],
      }),
    });
  });
}

test('Volume toggle stays hidden while MU bars are pending', async ({ page }) => {
  let releaseHourly: (() => void) | undefined;
  const hourlyGate = new Promise<void>((resolve) => {
    releaseHourly = resolve;
  });
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    const ticker = url.searchParams.get('tickers') ?? '';
    if (ticker !== 'MU') {
      await route.continue();
      return;
    }
    const interval = url.searchParams.get('interval');
    if (interval !== '1d') await hourlyGate;
    const series = interval === '1d' ? muDailySeries() : muHourlySeries();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date(E2E_CLOCK_MS).toISOString(),
        interval: interval === '1d' ? '1d' : '1h',
        from: new Date(E2E_CLOCK_MS - 7 * DAY_MS).toISOString(),
        to: new Date(E2E_CLOCK_MS).toISOString(),
        series: [series],
        errors: [],
      }),
    });
  });
  await page.goto('/?event=m-mu');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'MU');
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await expect(chartHeader(page).getByRole('button', { name: 'Volume' })).toHaveCount(0);
  releaseHourly?.();
  await expect(chartHeader(page).getByRole('button', { name: 'Volume' })).toHaveCount(0);
  await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'off');
});

test('MU overlay draws SMA 50 and EMA 20 after late daily bars and hides empty volume', async ({
  page,
}) => {
  await mockMuPrices(page, 1_200);
  await page.goto('/?event=m-mu&indicators=sma50,ema20');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'MU');
  await expect(chartHeader(page).getByRole('button', { name: 'BTC overlay' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(chartHeader(page).getByRole('button', { name: 'SMA 50' })).toBeDisabled();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await expect(chartHeader(page).getByRole('button', { name: 'SMA 50' })).toBeEnabled();
  await expect(chartHeader(page).getByRole('button', { name: 'EMA 20' })).toBeEnabled();
  await expect(chartHeader(page).getByRole('button', { name: 'SMA 50' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'true');
  await expect(chartCanvas(page)).toHaveAttribute('data-overlay', 'BTC-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-sma50', '50');
  await expect(chartCanvas(page)).toHaveAttribute('data-ema20', '20');
  await expect(chartHeader(page).getByRole('button', { name: 'Volume' })).toHaveCount(0);
  await expect(chartCanvas(page)).toHaveAttribute('data-volume', 'off');
});

test('a future ?event= deep link plots the marker after delayed bars', async ({ page }) => {
  await page.route('**/api/market/prices?**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await page.goto('/?event=m-future-medium');
  await expect(page.locator('aside').getByRole('heading', { level: 2 })).toBeVisible();
  const marker = page.locator(
    '[data-testid="price-chart-marker"][data-event-id="m-future-medium"], [data-testid="price-chart-future-dot"][data-event-id="m-future-medium"]'
  );
  await expect(marker.first()).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await expect(marker.first()).toBeVisible();
});
