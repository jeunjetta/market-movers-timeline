/**
 * Issue #189: the landing explainer is in the first HTML response, stays
 * readable after the app loads, and does not overflow tablet or phone widths.
 */

import { expect, test as base, type Page } from './e2e-test';
import {
  LANDING_EXPLAINER_MORE,
  LANDING_EXPLAINER_PARAGRAPH,
  LANDING_EXPLAINER_READ_MORE,
} from '../src/lib/landing-explainer';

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

async function assertNoHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `scrollWidth ${metrics.scrollWidth} exceeds clientWidth ${metrics.clientWidth}`
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

test('the initial HTML response includes the landing explainer before scripts run', async ({
  request,
}) => {
  const response = await request.get('/');
  expect(response.ok()).toBeTruthy();
  const html = await response.text();
  expect(html).toContain('id="landing-explainer"');
  expect(html).toContain(LANDING_EXPLAINER_PARAGRAPH);
  expect(html).toContain(LANDING_EXPLAINER_MORE);
  expect(html).toContain(LANDING_EXPLAINER_READ_MORE);
  const bodyStart = html.indexOf('<body');
  const rootStart = html.indexOf('id="root"');
  expect(bodyStart).toBeGreaterThan(-1);
  expect(rootStart).toBeGreaterThan(bodyStart);
  const shell = html.slice(rootStart);
  expect(shell).toContain(LANDING_EXPLAINER_PARAGRAPH);
  expect(shell).toContain('Loading market timeline and entity graph...');
});

test('the explainer stays visible after the chart loads and Read more expands', async ({ page }) => {
  await page.goto('/');
  const explainer = page.locator('#landing-explainer');
  await expect(explainer).toBeVisible();
  await expect(explainer).toContainText(LANDING_EXPLAINER_PARAGRAPH);
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  await expect(explainer.getByText(LANDING_EXPLAINER_MORE)).toBeHidden();
  await explainer.getByText(LANDING_EXPLAINER_READ_MORE, { exact: true }).click();
  await expect(explainer.getByText(LANDING_EXPLAINER_MORE)).toBeVisible();
  await assertNoHorizontalOverflow(page);
});

test('the explainer wraps cleanly at 360px with no overlap or overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const explainer = page.locator('#landing-explainer');
  await expect(explainer).toBeVisible();
  await expect(explainer).toContainText('what moved first');
  const box = await explainer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  await assertNoHorizontalOverflow(page);
});
