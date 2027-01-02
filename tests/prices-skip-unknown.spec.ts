/**
 * Issue #236: a group ticker with no price source must not fail the prices batch
 * or leave the previous selection's series on the chart.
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
      expect(consoleErrors, `console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

async function openEventPanel(page: Page) {
  const panel = page.getByTestId('event-side-panel');
  if ((await panel.getAttribute('data-narrow')) === 'true') {
    const toggle = page.getByTestId('event-panel-toggle');
    if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
});

const WIDTHS = [
  { width: 390, height: 844 },
  { width: 720, height: 900 },
  { width: 1440, height: 900 },
] as const;

for (const viewport of WIDTHS) {
  test(`selecting Politics & Geopolitics after FCX drops FCX at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const failedPrices: string[] = [];
    page.on('response', (response) => {
      if (response.url().includes('/api/market/prices') && response.status() >= 400) {
        failedPrices.push(`${response.status()} ${response.url()}`);
      }
    });

    await page.goto('/');
    const panel = await openEventPanel(page);
    const fcx = panel.getByTestId('event-panel-row').filter({ hasText: 'Freeport copper print' });
    await expect(fcx).toBeVisible();
    await fcx.click();
    await expect(page.getByRole('heading', { name: /FCX/ })).toBeVisible();
    const canvas = page.getByTestId('price-chart-canvas');
    await expect(canvas).toHaveAttribute('data-ticker', 'FCX');

    const group = panel.getByTestId('event-panel-group').filter({ hasText: 'Politics & Geopolitics' });
    await expect(group).toBeVisible();
    await group.getByTestId('event-panel-group-header').click();
    await expect(group.getByTestId('event-panel-group-header')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: /FCX/ })).toHaveCount(0);
    await expect(canvas).not.toHaveAttribute('data-ticker', 'FCX');
    await expect(canvas).toHaveAttribute('data-ticker', 'ETH-USD');
    const groupTickers = (await canvas.getAttribute('data-group-tickers')) ?? '';
    expect(groupTickers.split(',')).toContain('ETH-USD');
    expect(groupTickers.split(',')).toContain('xyz:CL');
    expect(groupTickers.split(',')).not.toContain('FCX');
    expect(groupTickers.split(',')[0]).toBe(await canvas.getAttribute('data-ticker'));
    expect(failedPrices, failedPrices.join('\n')).toEqual([]);

    await group.getByTestId('event-panel-group-arrow').click();
    const child = group.getByTestId('event-panel-row').filter({ hasText: 'Tanker ban oil print' });
    await child.click();
    await expect(child).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: /FCX/ })).toHaveCount(0);
    await expect(canvas).not.toHaveAttribute('data-ticker', 'FCX');
    expect(failedPrices, failedPrices.join('\n')).toEqual([]);
  });
}
