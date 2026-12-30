/**
 * Story flags on the price chart (#196) and landing group-series deferral.
 * Flags open on tap. Extra group series stay off the first load when the
 * auto-selected landing event belongs to a group.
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

test('landing group selection does not fetch extra series until the reader opens it', async ({
  page,
}) => {
  const extra: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (!url.includes('/api/market/prices')) return;
    if (url.includes('tickers=COIN') || url.includes('tickers=coin')) extra.push(url);
  });
  await page.goto('/');
  await expect(chartCanvas(page)).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await expect(chartCanvas(page)).toHaveAttribute('data-group-tickers', '');
  await expect(chartCanvas(page)).toHaveAttribute('data-scale-mode', 'price');
  await expect(page.getByTestId('price-chart-legend')).toHaveCount(0);
  expect(extra, extra.join('\n')).toEqual([]);

  const extraAfterOpen: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/market/prices') && url.includes('COIN')) extraAfterOpen.push(url);
  });
  await page.getByTestId('show-group-prices').click();
  await expect(chartCanvas(page)).toHaveAttribute('data-group-tickers', /COIN/);
  await expect(page.getByTestId('price-chart-legend-COIN')).toBeVisible();
  await expect(page.getByTestId('price-chart-legend-COIN')).toHaveAttribute('data-loading', 'false');
  const hourlyExtra = extraAfterOpen.filter((url) => url.includes('interval=1h'));
  expect(hourlyExtra.length).toBe(1);
  expect(hourlyExtra[0]).toContain('tickers=COIN');
});

test('a grouped price story shows numbered flags and a colour legend, and tap opens the flag', async ({
  page,
}) => {
  await page.goto('/?event=m-pair-hubg');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  const flags = page.getByTestId('price-chart-story-flag');
  await expect(flags).toHaveCount(2);
  await expect(page.getByTestId('price-chart-story-legend')).toBeVisible();
  await expect(page.getByTestId('price-chart-story-class-confirmed')).toBeVisible();
  await expect(page.getByTestId('price-chart-story-class-refuted')).toBeVisible();
  await expect(page.getByTestId('price-chart-story-class-confirmed')).toHaveAttribute(
    'data-colour',
    '#60A5FA'
  );
  await expect(page.getByTestId('price-chart-story-class-refuted')).toHaveAttribute(
    'data-colour',
    '#BE123C'
  );

  await page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-pair-coin"]').click();
  const story = page.getByTestId('price-chart-story');
  await expect(story).toBeVisible();
  await expect(story).toContainText('Coinbase pair print');
  await expect(story).toContainText('Checked and not supported');
  await expect(story).toContainText(/E[SD]T/);
  await expect(page).toHaveURL(/[?&]event=m-pair-coin(?:&|$)/);
  await expect(page.getByTestId('event-panel-row').filter({ hasText: 'Coinbase pair print' })).toBeVisible();
});

test('the event list keeps date headers, and a group arrow reveals child rows', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByTestId('event-side-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('event-panel-day-header').first()).toBeVisible();
  await expect(panel.getByTestId('event-panel-day-count').first()).toBeVisible();
  const group = panel.getByTestId('event-panel-group').filter({ hasText: 'Quiet print and Coinbase' });
  await expect(group).toBeVisible();
  await expect(group.getByTestId('event-panel-row')).toHaveCount(0);
  await group.getByTestId('event-panel-group-arrow').click();
  await expect(group.getByTestId('event-panel-row')).toHaveCount(2);
  await expect(group.getByText('2 triggers')).toBeVisible();
});

test('a narrow chart keeps story text off the plot until a flag is tapped', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/?event=m-pair-hubg');
  await expect(page.getByTestId('price-chart-story-flag').first()).toBeVisible();
  await expect(page.getByTestId('price-chart-story-callout')).toHaveCount(0);
  await page.getByTestId('price-chart-story-legend').getByRole('button').first().click();
  await expect(page.getByTestId('price-chart-story')).toBeVisible();
});
