/**
 * Issue #148: cards and the event feed show short_text, then expand to long_text.
 * Charts and the network graph keep the short label only.
 */

import { expect, test as base, type Page } from '@playwright/test';
import { E2E_CLOCK_MS } from './e2e-clock';

const E2E_EXPAND_PHRASE = 'Expanded fixture body for this mover';
/** 10:00 EST: Latest session is the latest past Key Mover; Quiet ETF is still upcoming. */
const SHORT_TEXT_CLOCK_MS = E2E_CLOCK_MS - 2 * 3_600_000;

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

function timelineSection(page: Page) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' }),
  });
}

function catalystRow(page: Page) {
  return timelineSection(page)
    .locator('button[aria-expanded]')
    .filter({ hasText: 'Scheduled catalyst in the coming week' });
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: SHORT_TEXT_CLOCK_MS });
});

test('chart and graph stay on short text while a catalyst row expands', async ({ page }) => {
  await page.goto('/');
  const timeline = timelineSection(page);
  await expect(timeline.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();

  const readout = timeline.getByTestId('chart-readout-short');
  await expect(readout).toBeVisible();
  await expect(readout).not.toContainText(E2E_EXPAND_PHRASE);

  const markerLabels = await timeline.getByTestId('price-chart-marker').evaluateAll((nodes) =>
    nodes.map((node) => (node.getAttribute('aria-label') ?? '').trim())
  );
  expect(markerLabels.length).toBeGreaterThan(0);
  expect(markerLabels.some((text) => text.includes(E2E_EXPAND_PHRASE))).toBe(false);

  const selectedLabel = timeline.getByTestId('price-chart-marker-label');
  if (await selectedLabel.count()) {
    await expect(selectedLabel).not.toContainText(E2E_EXPAND_PHRASE);
  }

  const graphTips = await page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Knowledge & Causal Network' }) })
    .locator('svg title')
    .allTextContents();
  expect(graphTips.some((text) => text.includes(E2E_EXPAND_PHRASE))).toBe(false);

  const row = catalystRow(page);
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(row).not.toContainText(E2E_EXPAND_PHRASE);
  await expect(row.getByTestId('mover-short-text')).toHaveText('Scheduled catalyst in the coming week');

  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByTestId('mover-long-text')).toContainText(E2E_EXPAND_PHRASE);
  await expect(readout).not.toContainText(E2E_EXPAND_PHRASE);

  await row.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(row).not.toContainText(E2E_EXPAND_PHRASE);

  await row.press(' ');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByTestId('mover-long-text')).toContainText(E2E_EXPAND_PHRASE);
});

test('selected-event banner expands and collapses from click and keyboard', async ({ page }) => {
  await page.goto('/');
  const timeline = timelineSection(page);
  const row = catalystRow(page);
  await expect(row).toBeVisible();
  await row.click();

  const banner = timeline.getByTestId('chart-readout-short');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('aria-expanded', 'false');
  await expect(banner).not.toContainText(E2E_EXPAND_PHRASE);
  await expect(timeline.getByTestId('price-chart-marker-label')).not.toContainText(E2E_EXPAND_PHRASE);

  await banner.click();
  await expect(banner).toHaveAttribute('aria-expanded', 'true');
  await expect(banner.getByTestId('mover-long-text')).toContainText(E2E_EXPAND_PHRASE);
  await expect(timeline.getByTestId('price-chart-marker-label')).not.toContainText(E2E_EXPAND_PHRASE);

  await banner.press('Enter');
  await expect(banner).toHaveAttribute('aria-expanded', 'false');
  await expect(banner).not.toContainText(E2E_EXPAND_PHRASE);

  await banner.press(' ');
  await expect(banner).toHaveAttribute('aria-expanded', 'true');
  await expect(banner.getByTestId('mover-long-text')).toContainText(E2E_EXPAND_PHRASE);
});

test('event feed cards expand and collapse from the keyboard', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Timeline', exact: true }).click();
  const timeline = timelineSection(page);
  await timeline.getByRole('button', { name: 'Feed', exact: true }).click();

  const card = timeline
    .locator('[role="button"][aria-expanded]:not([data-testid="chart-readout-short"])')
    .filter({ hasText: 'Desk note inside the default chart window' });
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('aria-expanded', 'false');
  await expect(card).not.toContainText(E2E_EXPAND_PHRASE);

  await card.focus();
  await card.press('Enter');
  await expect(card).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByTestId('mover-long-text')).toContainText(E2E_EXPAND_PHRASE);

  await card.press(' ');
  await expect(card).toHaveAttribute('aria-expanded', 'false');
  await expect(card).not.toContainText(E2E_EXPAND_PHRASE);

  await card.click();
  await expect(card).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(E2E_EXPAND_PHRASE).first()).toBeVisible();
});
