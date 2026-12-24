/**
 * Selected event shows linked earlier causes (#176).
 */

import { expect, test as base, type Page } from '@playwright/test';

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
    has: page.getByRole('heading', { name: /Trend & Market Movers/ }),
  });
}

test('selecting an event lists earlier causes and stretches the chart window', async ({ page }) => {
  await page.goto('/?event=m-led-effect');
  const led = page.getByTestId('led-up-to').first();
  await expect(led).toBeVisible();
  await expect(led.getByRole('heading', { name: 'Led up to this' })).toBeVisible();
  await expect(led.getByText('Earlier ETF outflow driver')).toBeVisible();
  await expect(led.getByText(/ET/)).toBeVisible();

  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toBeVisible();
  const minMs = Number(await canvas.getAttribute('data-min-ms'));
  const causeMs = Date.parse('2026-12-08T15:00:00Z');
  expect(minMs).toBeLessThanOrEqual(causeMs);

  const causeMarker = timelineSection(page).locator(
    '[data-testid="price-chart-marker"][data-event-id="m-led-cause"]'
  );
  await expect(causeMarker).toBeVisible();

  await led.getByRole('button', { name: /Earlier ETF outflow driver/ }).click();
  await expect(page).toHaveURL(/event=m-led-cause/);
});
