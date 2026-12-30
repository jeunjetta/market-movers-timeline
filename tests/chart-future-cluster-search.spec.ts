/**
 * Future chart markers (#2), cluster chips (PR #178 QC), and search with no matches (#76).
 * Tablet and mobile projects; extra touch widths 820 and 1024.
 */

import { expect, test as base, type Page } from './e2e-test';
import { defaultChartWindow } from '../src/lib/chart-default-window';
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
    has: page.getByRole('heading', { name: /Trend & Market Movers/ }),
  });
}

async function openChart(page: Page) {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/');
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  await expect(timelineSection(page).getByTestId('price-chart-canvas')).toHaveAttribute(
    'data-load-state',
    'ready'
  );
  await expect(timelineSection(page).getByTestId('price-chart-marker').first()).toBeVisible();
  return chart;
}

async function tapAt(page: Page, x: number, y: number) {
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await page.touchscreen.tap(box!.x + x, box!.y + y);
}

test('future events use a hollow marker and a future forecast shows Expected', async ({ page }) => {
  await openChart(page);
  const futureDot = timelineSection(page).locator(
    '[data-testid="price-chart-future-dot"][data-event-id="m-forecast-future"]'
  );
  await expect(futureDot).toBeVisible();
  await expect(futureDot).toHaveAttribute('data-expected', 'true');
  const scheduled = timelineSection(page).locator(
    '[data-testid="price-chart-future-dot"][data-event-id="m-now-next"]'
  );
  await expect(scheduled).toBeVisible();
  await expect(scheduled).toHaveAttribute('data-expected', 'false');
  await expect(timelineSection(page).getByTestId('price-chart-today-line')).toBeVisible();

  const forecastMarker = timelineSection(page).locator(
    '[data-testid="price-chart-marker"][data-event-id="m-forecast-future"]'
  );
  await expect(forecastMarker).toBeVisible();
  await expect(forecastMarker).toHaveAttribute('aria-label', /Expected/);
  const x = Number(await forecastMarker.getAttribute('data-marker-x'));
  const y = Number(await forecastMarker.getAttribute('data-marker-y'));
  await tapAt(page, x, y);
  await expect(page).toHaveURL(/[?&]event=m-forecast-future(?:&|$)/);
  const storyFlag = timelineSection(page).locator(
    '[data-testid="price-chart-story-flag"][data-event-id="m-forecast-future"]'
  );
  await expect(storyFlag).toHaveAttribute('aria-label', /Expected/);
  await storyFlag.click();
  await expect(timelineSection(page).getByTestId('price-chart-story')).toContainText('Expected');
  await expect(timelineSection(page).getByTestId('price-chart-story')).toContainText(
    'BTC close above the prior week high'
  );
});

test('a medium-severity future event is plotted', async ({ page }) => {
  await openChart(page);
  const futureDot = timelineSection(page).locator(
    '[data-testid="price-chart-future-dot"][data-event-id="m-future-medium"]'
  );
  await expect(futureDot).toBeVisible();
  const marker = timelineSection(page).locator(
    '[data-testid="price-chart-marker"][data-event-id="m-future-medium"]'
  );
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('data-future', 'true');
});

test('a deep link to a quiet event plots and selects it', async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/?event=m-now-quiet');
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  await expect(timelineSection(page).getByTestId('price-chart-canvas')).toHaveAttribute(
    'data-load-state',
    'ready'
  );
  const marker = timelineSection(page).locator(
    '[data-testid="price-chart-marker"][data-event-id="m-now-quiet"]'
  );
  await expect(marker).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-quiet(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toBeVisible();
});

test('a passed forecast shows verified text or Outcome pending', async ({ page }) => {
  await openChart(page);
  await page.goto('/?event=m-forecast-pending');
  await expect(page.locator('aside').getByRole('heading', { level: 2 })).toContainText('Outcome pending');
  await page.goto('/?event=m-forecast-verified');
  await expect(page.locator('aside').getByRole('heading', { level: 2 })).toContainText('ETF flow call verified');
});

test('a search with no matches shows the empty state and clearing restores the live chart', async ({
  page,
}) => {
  await openChart(page);
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  const liveMin = Number(await canvas.getAttribute('data-min-ms'));
  const liveMax = Number(await canvas.getAttribute('data-max-ms'));
  const search = timelineSection(page).getByRole('textbox', { name: 'Filter chart' });
  await search.fill('zzzxxyyzz-no-such-event');
  await expect(timelineSection(page).getByTestId('chart-search-empty')).toBeVisible();
  await expect(timelineSection(page).getByTestId('chart-search-empty')).toHaveText(
    'No events match this search.'
  );
  const panel = page.getByTestId('event-side-panel');
  if ((await panel.getAttribute('data-narrow')) === 'true') {
    const toggle = page.getByTestId('event-panel-toggle');
    if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
  }
  await expect(panel.getByText('No events match this list.')).toBeVisible();
  if (
    (await panel.getAttribute('data-narrow')) === 'true' &&
    (await page.getByRole('button', { name: 'Close events' }).count()) > 0
  ) {
    await page.getByRole('button', { name: 'Close events' }).click();
  }
  await expect(canvas).toBeVisible();
  await expect(timelineSection(page).locator('canvas').first()).toBeVisible();
  await expect(timelineSection(page).getByRole('button', { name: 'Zoom (1)', exact: true })).toHaveCount(0);

  await timelineSection(page).getByRole('button', { name: 'Clear chart search' }).click();
  await expect(search).toHaveValue('');
  await expect(timelineSection(page).getByTestId('chart-search-empty')).toHaveCount(0);
  const expected = defaultChartWindow(E2E_CLOCK_MS);
  await expect
    .poll(async () => Math.abs(Number(await canvas.getAttribute('data-min-ms')) - expected.minMs))
    .toBeLessThan(2000);
  await expect
    .poll(async () => Math.abs(Number(await canvas.getAttribute('data-max-ms')) - expected.maxMs))
    .toBeLessThan(2000);
  expect(Math.abs(liveMin - expected.minMs)).toBeLessThan(2000);
  expect(Math.abs(liveMax - expected.maxMs)).toBeLessThan(2000);
  await expect(timelineSection(page).getByTestId('price-chart-marker').first()).toBeVisible();
});

async function exerciseCluster(page: Page) {
  await openChart(page);
  const cluster = timelineSection(page).locator(
    '[data-testid="price-chart-cluster"][data-cluster-id*="m-cluster-a"]'
  );
  await expect(cluster).toBeVisible();
  const count = Number(await cluster.getAttribute('data-cluster-count'));
  expect(count).toBeGreaterThan(1);
  await expect(cluster).toHaveText(String(count));
  const x = Number(await cluster.getAttribute('data-marker-x'));
  const y = Number(await cluster.getAttribute('data-marker-y'));
  await tapAt(page, x, y);
  const list = page.getByTestId('price-chart-cluster-list');
  await expect(list).toBeVisible();
  const option = list.getByTestId('price-chart-cluster-option').filter({ hasText: 'Clustered desk print A' });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page).toHaveURL(/[?&]event=m-cluster-a(?:&|$)/);
}

test('a cluster chip opens a list to pick an event', async ({ page }) => {
  await exerciseCluster(page);
});

test('cluster chips work with touch at 820px and 1024px', async ({ page }) => {
  for (const width of [820, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await exerciseCluster(page);
  }
});

test('cluster chips work with touch at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await exerciseCluster(page);
});
