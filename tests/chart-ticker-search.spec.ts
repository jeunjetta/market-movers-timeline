/**
 * Chart follows search, Asset filter, and clear (#171).
 * Metsuke QC: PriceChart must take a ticker; repeated searches must not stick on BTC.
 */

import { expect, test as base, type Page } from './e2e-test';
import { defaultChartWindow } from '../src/lib/chart-default-window';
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

function chartSearch(page: Page) {
  return page.getByRole('textbox', { name: 'Filter chart' });
}

async function openChart(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'BTC-USD');
  await expect(page.getByTestId('price-chart-ticker')).toHaveText('BTC-USD');
}

async function expectTicker(page: Page, ticker: string) {
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', ticker);
  await expect(page.getByTestId('price-chart-ticker')).toHaveText(ticker);
  await expect(page.getByTestId('price-chart-empty')).toHaveCount(0);
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-bar-count')))
    .toBeGreaterThan(0);
  await expect(page.locator('canvas').first()).toBeVisible();
}

async function openFilters(page: Page) {
  const toggle = page.getByRole('button', { name: 'Filters ▾', exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
}

test('search, ticker switch, and clear keep the chart on the chosen series', async ({ page }) => {
  await openChart(page);
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();

  const landingMin = Number(await chartCanvas(page).getAttribute('data-min-ms'));
  const landingMax = Number(await chartCanvas(page).getAttribute('data-max-ms'));
  await chartSearch(page).fill('NVDA');
  await expectTicker(page, 'NVDA');
  await expect(page.getByRole('heading', { name: 'NVIDIA (NVDA) Trend & Market Movers' })).toBeVisible();
  expect(Math.abs(Number(await chartCanvas(page).getAttribute('data-min-ms')) - landingMin)).toBeLessThan(5_000);
  expect(Math.abs(Number(await chartCanvas(page).getAttribute('data-max-ms')) - landingMax)).toBeLessThan(5_000);
  await expect(page.getByRole('application')).toHaveAttribute('aria-label', /NVDA\) price chart/);

  await chartSearch(page).fill('ETH-USD');
  await expectTicker(page, 'ETH-USD');
  await expect(page.getByRole('heading', { name: 'Ethereum (ETH-USD) Trend & Market Movers' })).toBeVisible();

  await page.getByRole('button', { name: 'Clear chart search' }).click();
  await expect(chartSearch(page)).toHaveValue('');
  await expectTicker(page, 'BTC-USD');
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  const expected = defaultChartWindow(E2E_CLOCK_MS);
  expect(Math.abs(Number(await chartCanvas(page).getAttribute('data-min-ms')) - expected.minMs)).toBeLessThan(
    5_000
  );
  expect(Math.abs(Number(await chartCanvas(page).getAttribute('data-max-ms')) - expected.maxMs)).toBeLessThan(
    5_000
  );
});

test('searching NET charts Cloudflare even when a BTC row matches networks', async ({ page }) => {
  await openChart(page);
  await chartSearch(page).fill('NET');
  await expectTicker(page, 'NET');
  await expect(page.getByRole('heading', { name: 'Cloudflare (NET) Trend & Market Movers' })).toBeVisible();
  await expect(page.getByRole('application')).toHaveAttribute('aria-label', /NET\) price chart/);
  await expect(chartCanvas(page)).not.toHaveAttribute('data-ticker', 'BTC-USD');
});

test('searching SOL charts Solana even when a BTC row matches sold', async ({ page }) => {
  await openChart(page);
  await chartSearch(page).fill('SOL');
  await expectTicker(page, 'SOL-USD');
  await expect(page.getByRole('heading', { name: 'Solana (SOL-USD) Trend & Market Movers' })).toBeVisible();
  await expect(page.getByRole('application')).toHaveAttribute('aria-label', /SOL-USD\) price chart/);
  await expect(chartCanvas(page)).not.toHaveAttribute('data-ticker', 'BTC-USD');
});

test('Filters Asset overrides a followed event deep link', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/?event=m-hubg');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');

  await openFilters(page);
  await page.getByRole('combobox', { name: 'Asset' }).selectOption('NVDA');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
  await expectTicker(page, 'NVDA');
  await expect(page.getByRole('heading', { name: 'NVIDIA (NVDA) Trend & Market Movers' })).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'false');
});

test('Filters Asset NVDA updates the chart and clearing search does not freeze it', async ({ page }) => {
  await openChart(page);
  await openFilters(page);
  await page.getByRole('combobox', { name: 'Asset' }).selectOption('NVDA');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
  await expectTicker(page, 'NVDA');

  await chartSearch(page).fill('ETH');
  await expectTicker(page, 'NVDA');

  await page.getByRole('button', { name: 'Clear chart search' }).click();
  await expectTicker(page, 'NVDA');
});

test('a slow SOL fetch shows loading instead of the empty chart', async ({ page }) => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('tickers') !== 'SOL-USD') {
      await route.continue();
      return;
    }
    await gate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        interval: url.searchParams.get('interval') ?? '1h',
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        series: [
          {
            ticker: 'SOL-USD',
            label: 'Solana',
            unit: 'usd',
            session: '24x7',
            normalize: 'percent',
            axis: 'primary',
            interval: url.searchParams.get('interval') ?? '1h',
            source: 'fixture',
            fetchedAt: new Date().toISOString(),
            stale: false,
            t: [],
            c: [],
          },
        ],
        errors: [],
      }),
    });
  });

  await openChart(page);
  await chartSearch(page).fill('SOL-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'SOL-USD');
  await expect(page.getByTestId('price-chart-loading')).toBeVisible();
  await expect(page.getByTestId('price-chart-loading')).toContainText('Loading SOL-USD prices');
  await expect(page.getByTestId('price-chart-empty')).toHaveCount(0);
  await expect(page.getByTestId('price-chart-bar-count')).toHaveText('Loading…');
  await expect(page.getByText('0 bars')).toHaveCount(0);
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'loading');

  release?.();
  await expect(page.getByTestId('price-chart-empty')).toBeVisible();
  await expect(page.getByTestId('price-chart-empty')).toContainText('No price data for SOL-USD');
  await expect(page.getByTestId('price-chart-loading')).toHaveCount(0);
  await expect(chartCanvas(page)).toHaveAttribute('data-bar-count', '0');
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'empty');
});

test('an asset with no price data shows an empty state instead of a dead chart', async ({ page }) => {
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('tickers') !== 'SOL-USD') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        interval: url.searchParams.get('interval') ?? '1h',
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        series: [
          {
            ticker: 'SOL-USD',
            label: 'Solana',
            unit: 'usd',
            session: '24x7',
            normalize: 'percent',
            axis: 'primary',
            interval: '1h',
            source: 'fixture',
            fetchedAt: new Date().toISOString(),
            stale: false,
            t: [],
            c: [],
          },
        ],
        errors: [],
      }),
    });
  });

  await openChart(page);
  await chartSearch(page).fill('SOL-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'SOL-USD');
  await expect(page.getByTestId('price-chart-empty')).toBeVisible();
  await expect(page.getByTestId('price-chart-empty')).toContainText('No price data for SOL-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-bar-count', '0');
});

function dailySeries(ticker: string, count: number) {
  const day = 86_400_000;
  const end = E2E_CLOCK_MS;
  const t: number[] = [];
  const c: number[] = [];
  for (let i = 0; i < count; i += 1) {
    t.push(end - (count - i) * day);
    c.push(100 + i);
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
  };
}

test('chart header holds the ticker search and a 200-day SMA toggle', async ({ page }) => {
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('interval') !== '1d') {
      await route.continue();
      return;
    }
    const ticker = url.searchParams.get('tickers') ?? 'BTC-USD';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        interval: '1d',
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        series: [dailySeries(ticker, 199)],
        errors: [],
      }),
    });
  });
  await openChart(page);
  const header = page.getByTestId('chart-header');
  await expect(header.getByRole('textbox', { name: 'Filter chart' })).toBeVisible();
  const toggle = header.getByRole('button', { name: 'SMA 200' });
  await expect(toggle).toBeDisabled();

  await page.unroute('**/api/market/prices?**');
  await page.route('**/api/market/prices?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('interval') !== '1d') {
      await route.continue();
      return;
    }
    const ticker = url.searchParams.get('tickers') ?? 'BTC-USD';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        interval: '1d',
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        series: [dailySeries(ticker, 200)],
        errors: [],
      }),
    });
  });
  await chartSearch(page).fill('NVDA');
  await expectTicker(page, 'NVDA');
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma', '200');
});

async function tealMarkerPixels(page: Page): Promise<number> {
  return page.locator('[data-testid="price-chart-canvas"] canvas').evaluateAll((canvases) => {
    let count = 0;
    for (const canvas of canvases) {
      if (!(canvas instanceof HTMLCanvasElement)) continue;
      const ctx = canvas.getContext('2d');
      if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        const a = data[i + 3] ?? 0;
        // Catalyst dots are #5EEAD4. Count opaque pixels near that teal.
        if (a > 200 && Math.abs(r - 94) < 25 && Math.abs(g - 234) < 25 && Math.abs(b - 212) < 30) {
          count += 1;
        }
      }
    }
    return count;
  });
}

test('SMA 200 toggle keeps the catalyst marker dots', async ({ page }) => {
  await openChart(page);
  await expect(page.getByTestId('price-chart-marker').first()).toBeVisible();
  const toggle = page.getByTestId('chart-header').getByRole('button', { name: 'SMA 200' });
  await expect(toggle).toBeEnabled();
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-series-markers')))
    .toBeGreaterThan(0);
  await expect.poll(async () => tealMarkerPixels(page)).toBeGreaterThan(20);

  await toggle.click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma', '200');
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-series-markers')))
    .toBeGreaterThan(0);
  await expect.poll(async () => tealMarkerPixels(page)).toBeGreaterThan(20);

  await toggle.click();
  await expect(chartCanvas(page)).toHaveAttribute('data-sma', 'off');
  await expect.poll(async () => tealMarkerPixels(page)).toBeGreaterThan(20);
});

async function expectHubgOverlay(page: Page) {
  await expectTicker(page, 'HUBG');
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'true');
  await expect(chartCanvas(page)).toHaveAttribute('data-index-mode', 'percent');
  await expect(chartCanvas(page)).toHaveAttribute('data-overlay', 'BTC-USD');
  await expect(page.getByText('% change from window start')).toBeVisible();
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-main-span')))
    .toBeGreaterThan(0.2);
  await expect
    .poll(async () => Number(await chartCanvas(page).getAttribute('data-overlay-span')))
    .toBeGreaterThan(0);
  const mainOpen = Number(await chartCanvas(page).getAttribute('data-main-pct-open'));
  const overlayOpen = Number(await chartCanvas(page).getAttribute('data-overlay-pct-open'));
  const mainPct = Number(await chartCanvas(page).getAttribute('data-main-pct'));
  const overlayPct = Number(await chartCanvas(page).getAttribute('data-overlay-pct'));
  expect(Number.isFinite(mainOpen)).toBe(true);
  expect(Number.isFinite(overlayOpen)).toBe(true);
  expect(Number.isFinite(mainPct)).toBe(true);
  expect(Number.isFinite(overlayPct)).toBe(true);
  // Rebase starts at 0%. Raw HUBG closes sit near 20 and BTC near 90,000.
  expect(Math.abs(mainOpen)).toBeLessThan(1);
  expect(Math.abs(overlayOpen)).toBeLessThan(1);
  expect(Math.abs(mainPct)).toBeLessThan(500);
  expect(Math.abs(overlayPct)).toBeLessThan(500);
  const spanMs =
    Number(await chartCanvas(page).getAttribute('data-max-ms')) -
    Number(await chartCanvas(page).getAttribute('data-min-ms'));
  // Overlay remounts must keep the chart window, not clamp to the first hour.
  // A ticker search can narrow that window to a few days around the match.
  expect(spanMs).toBeGreaterThan(24 * 60 * 60 * 1000);
}

async function openHubgChart(page: Page) {
  await page.clock.install({ time: E2E_CLOCK_MS });
}

test('selecting a HUBG event charts HUBG with a BTC percent overlay', async ({ page }) => {
  await openHubgChart(page);
  await page.goto('/?event=m-hubg');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expectHubgOverlay(page);

  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  await page
    .getByTestId('ledger-scroll')
    .locator('tr')
    .filter({ hasText: 'Desk note with no linked ticker' })
    .click();
  await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');

  await chartSearch(page).fill('HUBG');
  await page.getByRole('button', { name: 'Clear chart search' }).click();
  await expectTicker(page, 'BTC-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'false');
});

test('ledger and catalyst clicks switch the chart to the event ticker', async ({ page }) => {
  await openHubgChart(page);
  await openChart(page);
  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  await page
    .getByTestId('ledger-scroll')
    .locator('tr')
    .filter({ hasText: 'Hub Group (HUBG) auditor exit' })
    .click();
  await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Compare', exact: true }).click();
  await expectHubgOverlay(page);
  await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Timeline', exact: true }).click();
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expectHubgOverlay(page);

  await chartSearch(page).fill('HUBG');
  const panel = page.getByTestId('event-side-panel');
  if (
    (await panel.getAttribute('data-narrow')) === 'true' &&
    (await page.getByTestId('event-panel-toggle').count()) > 0
  ) {
    await page.getByTestId('event-panel-toggle').click();
  }
  await expect(panel.getByTestId('event-panel-row').filter({ hasText: 'Hub Group (HUBG) auditor exit' })).toBeVisible();
  if (
    (await panel.getAttribute('data-narrow')) === 'true' &&
    (await page.getByRole('button', { name: 'Close events' }).count()) > 0
  ) {
    await page.getByRole('button', { name: 'Close events' }).click();
  }
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expectTicker(page, 'BTC-USD');

  await chartSearch(page).fill('HUBG');
  if (
    (await panel.getAttribute('data-narrow')) === 'true' &&
    (await page.getByTestId('event-panel-toggle').count()) > 0
  ) {
    await page.getByTestId('event-panel-toggle').click();
  }
  await panel.getByTestId('event-panel-row').filter({ hasText: 'Hub Group (HUBG) auditor exit' }).click();
  await expectHubgOverlay(page);
  if (
    (await panel.getAttribute('data-narrow')) === 'true' &&
    (await page.getByRole('button', { name: 'Close events' }).count()) > 0
  ) {
    await page.getByRole('button', { name: 'Close events' }).click();
  }
  await page.getByRole('button', { name: 'Clear chart search' }).click();
  await expectTicker(page, 'BTC-USD');
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'false');
});

test('BTC overlay plots HUBG and BTC in percent units without flattening HUBG', async ({ page }) => {
  await openHubgChart(page);
  await page.goto('/?event=m-hubg');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expectHubgOverlay(page);

  await expect(chartCanvas(page)).toHaveAttribute('data-index-mode', 'percent');
  await expect(page.getByText('% change from window start')).toBeVisible();
  await expect(page.getByRole('application')).toHaveAttribute(
    'aria-label',
    /percent change from the window start/
  );

  const mainOpen = Number(await chartCanvas(page).getAttribute('data-main-pct-open'));
  const overlayOpen = Number(await chartCanvas(page).getAttribute('data-overlay-pct-open'));
  const mainPct = Number(await chartCanvas(page).getAttribute('data-main-pct'));
  const overlayPct = Number(await chartCanvas(page).getAttribute('data-overlay-pct'));
  const mainSpan = Number(await chartCanvas(page).getAttribute('data-main-span'));
  const overlaySpan = Number(await chartCanvas(page).getAttribute('data-overlay-span'));

  // Window-start rebase is 0%. A raw HUBG close sits near 20 and a raw BTC close near 90,000.
  expect(Math.abs(mainOpen)).toBeLessThan(0.05);
  expect(Math.abs(overlayOpen)).toBeLessThan(0.05);
  expect(Math.abs(mainPct)).toBeLessThan(50);
  expect(Math.abs(overlayPct)).toBeLessThan(50);
  expect(Math.abs(mainPct - 20)).toBeGreaterThan(5);
  expect(overlayPct).toBeLessThan(1_000);

  // Shared raw prices would flatten HUBG next to BTC. The percent span stays visible.
  expect(mainSpan).toBeGreaterThan(1);
  expect(overlaySpan).toBeGreaterThan(0.2);
});

test('BTC overlay toggle turns the HUBG overlay off and on', async ({ page }) => {
  await openHubgChart(page);
  await page.goto('/');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(page.getByTestId('btc-overlay-toggle')).toHaveCount(0);

  await page.goto('/?event=m-hubg');
  await expectHubgOverlay(page);
  const toggle = page.getByTestId('btc-overlay-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(chartCanvas(page)).toHaveAttribute('data-ticker', 'HUBG');
  await expect(chartCanvas(page)).toHaveAttribute('data-overlay', '');
  await expect(chartCanvas(page)).toHaveAttribute('data-indexed', 'false');
  await expect(chartCanvas(page)).toHaveAttribute('data-index-mode', 'price');
  await expect(page.getByRole('application')).toHaveAttribute('aria-label', /HUBG price chart/);
  await expect(page.getByText('% change from window start')).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expectHubgOverlay(page);
});

test('zoom after a ticker search still requests integer price timestamps', async ({ page }) => {
  const badQueries: string[] = [];
  page.on('request', (request) => {
    if (!request.url().includes('/api/market/prices')) return;
    const url = new URL(request.url());
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) badQueries.push(request.url());
  });

  await openChart(page);
  await chartSearch(page).fill('NVDA');
  await expectTicker(page, 'NVDA');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expectTicker(page, 'NVDA');
  expect(badQueries).toEqual([]);
});
