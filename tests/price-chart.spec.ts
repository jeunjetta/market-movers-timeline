/**
 * Lightweight Charts landing chart (#150).
 * Runs at the tablet and mobile projects in playwright.config.ts.
 */

import { expect, test as base, type Page } from './e2e-test';
import { E2E_CLOCK_MS } from './e2e-clock';

const test = base.extend<{ diagnostics: void }>({
  diagnostics: [
    async ({ page }, use) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      await use();
      expect(pageErrors, `uncaught pageerror:\n${pageErrors.join('\n')}`).toEqual([]);
      expect(consoleErrors, `console.error:\n${consoleErrors.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

function timelineSection(page: Page) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' }),
  });
}

async function openChart(page: Page) {
  await page.goto('/');
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await expect(timelineSection(page).locator('canvas').first()).toBeVisible();
  return chart;
}

test('renders the Lightweight Charts canvas on the default ET window', async ({ page }) => {
  const chart = await openChart(page);
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  const minMs = Number(await canvas.getAttribute('data-min-ms'));
  const maxMs = Number(await canvas.getAttribute('data-max-ms'));
  const nowMs = E2E_CLOCK_MS;
  const dayMs = 86_400_000;
  expect(minMs).toBeLessThan(nowMs);
  expect(maxMs).toBeGreaterThan(nowMs);
  expect(nowMs - minMs).toBeGreaterThan(6 * dayMs);
  expect(maxMs - nowMs).toBeGreaterThan(6 * dayMs);
  expect(minMs).not.toBe(Date.UTC(2026, 9, 1));
  expect(minMs).not.toBe(Date.UTC(2026, 10, 1));

  await expect(chart.getByTestId('price-chart-range')).toContainText(/(EST|EDT)/);
  const attribution = chart.getByRole('link', { name: 'Charting by TradingView' });
  await expect(attribution.first()).toBeVisible();
  const attributionHrefs = await attribution.evaluateAll((nodes) =>
    nodes.map((node) => (node as HTMLAnchorElement).href)
  );
  expect(attributionHrefs.length).toBeGreaterThan(0);
  expect(attributionHrefs.every((href) => href.startsWith('https://www.tradingview.com/'))).toBe(true);
  await expect(chart.getByTestId('price-chart-fallback')).toBeAttached();
  await expect(timelineSection(page).getByRole('application')).toHaveAttribute(
    'aria-label',
    /BTC\/USD price chart/
  );

  const vendor = await page.request.get(
    '/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs'
  );
  expect(vendor.status()).toBe(200);
  expect(await vendor.text()).toContain('TradingView Lightweight Charts');
});

test('clicking a marker selects that event', async ({ page }) => {
  await openChart(page);
  const marker = timelineSection(page).getByTestId('price-chart-marker').first();
  await expect(marker).toBeVisible();
  const eventId = await marker.getAttribute('data-event-id');
  const label = (await marker.getAttribute('aria-label')) ?? '';
  expect(eventId).toBeTruthy();
  expect(label.length).toBeGreaterThan(0);
  expect(label.endsWith('…')).toBe(false);
  await marker.scrollIntoViewIfNeeded();
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toHaveAttribute('data-load-state', 'ready');
  let previous = '';
  await expect
    .poll(async () => {
      const next = `${await marker.getAttribute('data-marker-x')}|${await marker.getAttribute('data-marker-y')}`;
      const stable = next === previous && !next.includes('null');
      previous = next;
      return stable;
    }, { intervals: [200, 200, 200] })
    .toBe(true);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const x = Number(await marker.getAttribute('data-marker-x'));
  const y = Number(await marker.getAttribute('data-marker-y'));
  await page.touchscreen.tap(box!.x + x, box!.y + y);
  await expect(page).toHaveURL(new RegExp(`[?&]event=${eventId}(?:&|$)`));
  await expect(page.locator('aside').getByRole('heading', { level: 2 })).toBeVisible();
});

test('a ?event= deep link selects the event and keeps it on the chart', async ({ page }) => {
  await page.goto('/?event=m-now');
  await expect(timelineSection(page).getByTestId('price-chart')).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now(?:&|$)/);
  await expect(page.locator('aside').getByRole('heading', { level: 2, name: /Latest session print/ })).toBeVisible();
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  const minMs = Number(await canvas.getAttribute('data-min-ms'));
  const maxMs = Number(await canvas.getAttribute('data-max-ms'));
  const nowMs = E2E_CLOCK_MS;
  expect(minMs).toBeLessThanOrEqual(nowMs);
  expect(maxMs).toBeGreaterThanOrEqual(nowMs);
});

test('the chart stays usable at a 390px mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChart(page);
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(390);
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
});
