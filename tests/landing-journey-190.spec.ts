/**
 * Issue #190: landing questions steer a cause search or a prediction check,
 * can be skipped, and remember the choice without blocking the chart.
 */

import { expect, test as base, type Page } from './e2e-test';
import { E2E_CLOCK_MS } from './e2e-clock';
import { LANDING_JOURNEY_KEY } from '../src/lib/landing-journey';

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
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
}

async function answer(page: Page, prompt: string, choice: 'Yes' | 'No') {
  const box = page.getByTestId('landing-journey');
  await expect(box.getByText(prompt)).toBeVisible();
  await box.getByRole('button', { name: choice, exact: true }).click();
}

test('questions sit below the explainer and the chart still loads', async ({ page }) => {
  await page.goto('/');
  const explainer = page.locator('#landing-explainer');
  const journey = page.getByTestId('landing-journey');
  await expect(explainer).toBeVisible();
  await expect(journey).toBeVisible();
  const explainerBox = await explainer.boundingBox();
  const journeyBox = await journey.boundingBox();
  expect(explainerBox).not.toBeNull();
  expect(journeyBox).not.toBeNull();
  expect(journeyBox!.y).toBeGreaterThanOrEqual(explainerBox!.y + explainerBox!.height - 1);
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  await expect(journey.getByText('Did you see a big price move?')).toBeVisible();
  await assertNoHorizontalOverflow(page);
});

test('journey 1 lands on the chart at a pasted time with causes and related moves', async ({
  page,
}) => {
  await page.goto('/');
  await answer(page, 'Did you see a big price move?', 'Yes');
  await answer(page, 'Do you want to know what caused it?', 'Yes');
  await answer(page, 'Are you checking whether a predicted event moved the market?', 'No');
  await expect(page.getByTestId('journey-timestamp')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Time of the move' })).toHaveAttribute(
    'placeholder',
    'Dec 22, 2026 6:00 AM EST'
  );
  const moveMs = E2E_CLOCK_MS - 6 * 3_600_000;
  await page.getByRole('textbox', { name: 'Time of the move' }).fill(new Date(moveMs).toISOString());
  await page.getByRole('button', { name: 'Show this time' }).click();
  await expect(page.getByTestId('journey-focus')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  await expect(page.getByTestId('journey-causes')).toContainText('Earlier funding squeeze');
  await expect(page.getByTestId('journey-lockstep')).toContainText('Chip stocks fell with bitcoin');
  await expect(page.getByTestId('journey-earlier')).toBeVisible();
  await expect(page.getByTestId('journey-mirror')).toContainText('Gold rose as stocks fell');
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), LANDING_JOURNEY_KEY);
  expect(stored).toContain('bottom-up');
  await assertNoHorizontalOverflow(page);
});

test('journey 2 lands on the predicted events list', async ({ page }) => {
  await page.goto('/');
  await answer(page, 'Did you see a big price move?', 'No');
  await answer(page, 'Are you checking whether a predicted event moved the market?', 'Yes');
  await expect(page.getByTestId('journey-forecasts-note')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Complete Market Events Ledger \(3\)/ })).toBeVisible();
  await expect(page.getByText('BTC close above the prior week high').first()).toBeVisible();
  await expect(page.getByText('Outcome pending').first()).toBeVisible();
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), LANDING_JOURNEY_KEY);
  expect(stored).toContain('top-down');
  await page.getByRole('button', { name: 'Show all events' }).click();
  await expect(page.getByTestId('journey-forecasts-note')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Complete Market Events Ledger \(/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Complete Market Events Ledger \(3\)/ })).toHaveCount(0);
  await assertNoHorizontalOverflow(page);
});

test('skip hides the questions, keeps the chart, and remembers the choice', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('landing-journey')).toBeVisible();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), LANDING_JOURNEY_KEY);
  expect(stored).toContain('skipped');
  await page.reload();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  await page.getByRole('button', { name: 'Change answers' }).click();
  await expect(page.getByTestId('landing-journey')).toBeVisible();
  await expect(page.getByText('Did you see a big price move?')).toBeVisible();
});

test('questions wrap at 360px with no overlap or overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const journey = page.getByTestId('landing-journey');
  await expect(journey).toBeVisible();
  const box = await journey.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  const yes = journey.getByRole('button', { name: 'Yes', exact: true });
  const no = journey.getByRole('button', { name: 'No', exact: true });
  const skip = journey.getByRole('button', { name: 'Skip', exact: true });
  const yesBox = await yes.boundingBox();
  const noBox = await no.boundingBox();
  const skipBox = await skip.boundingBox();
  expect(yesBox && noBox && skipBox).toBeTruthy();
  const overlap = (a: NonNullable<typeof yesBox>, b: NonNullable<typeof noBox>) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  expect(overlap(yesBox!, noBox!)).toBe(false);
  expect(overlap(yesBox!, skipBox!)).toBe(false);
  expect(overlap(noBox!, skipBox!)).toBe(false);
  await assertNoHorizontalOverflow(page);
});
