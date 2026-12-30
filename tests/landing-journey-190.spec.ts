/**
 * Issue #190: landing questions steer a cause search or a prediction check,
 * can be skipped, and remember the choice without blocking the chart.
 */

import { expect, test as base, type Page } from './e2e-test';
import { E2E_CLOCK_MS } from './e2e-clock';
import { DATASET_CACHE_KEY } from '../src/lib/dataset-cache';
import { LANDING_JOURNEY_KEY } from '../src/lib/landing-journey';

interface GraphEvent {
  id: string;
}

interface GraphEdge {
  source: string;
  target: string;
}

interface MarketGraph {
  updatedAt: string;
  events: GraphEvent[];
  edges: GraphEdge[];
  prices: unknown[];
}

function edgeTouches(edge: GraphEdge, eventId: string): boolean {
  return edge.source === eventId || edge.target === eventId;
}

/** Hold graph responses so the cached landing row paints before revalidation. */
async function delayGraphResponses(page: Page): Promise<void> {
  await page.route('**/api/market/graph**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
}

const test = base.extend<{ diagnostics: void }>({
  diagnostics: [
    async ({ page }, use) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.addInitScript(() => {
        if (!localStorage.getItem('mmt-e2e-keep-journey')) {
          localStorage.removeItem('mmt-landing-journey');
        }
        localStorage.setItem('mmt-e2e-keep-journey', '1');
      });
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

async function openJourney(page: Page) {
  const journey = page.getByTestId('landing-journey');
  if ((await journey.count()) === 0) {
    await page.getByRole('button', { name: 'Start', exact: true }).click();
  }
  await expect(journey).toBeVisible();
}

test('the explainer is visible before the questions open', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeVisible();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByTestId('landing-journey')).toBeVisible();
  await expect(page.getByText('Did you see a big price move?')).toBeVisible();
  await expect(page.getByTestId('journey-progress')).toHaveText('1 of 3');
});

test('scrolling opens the questions after the explainer', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  await page.mouse.wheel(0, 80);
  await expect(page.getByTestId('landing-journey')).toBeVisible();
});

test('questions open in a near-full-screen box and the chart still loads', async ({ page }) => {
  await page.goto('/');
  await openJourney(page);
  const journey = page.getByTestId('landing-journey');
  await expect(journey).toBeVisible();
  await expect(journey.getByText('Did you see a big price move?')).toBeVisible();
  const journeyBox = await journey.boundingBox();
  const viewport = page.viewportSize();
  expect(journeyBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(journeyBox!.height).toBeGreaterThanOrEqual(viewport!.height * 0.8);
  expect(journeyBox!.width).toBeGreaterThanOrEqual(viewport!.width * 0.9);
  await expect(page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })).toBeAttached();
  await assertNoHorizontalOverflow(page);
});

test('journey 1 lands on the chart at a pasted time with causes and related moves', async ({
  page,
}) => {
  await page.goto('/');
  await openJourney(page);
  await answer(page, 'Did you see a big price move?', 'Yes');
  await answer(page, 'Do you want to know what caused it?', 'Yes');
  await expect(page.getByText('Are you checking whether a predicted event moved the market?')).toHaveCount(0);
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
  await expect(page.locator('aside').getByRole('heading', { level: 2, name: 'Latest session print' })).toBeVisible();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), LANDING_JOURNEY_KEY);
  expect(stored).toContain('bottom-up');
  await assertNoHorizontalOverflow(page);
});

test('journey 2 lands on the predicted events list', async ({ page }) => {
  await page.goto('/');
  await openJourney(page);
  await answer(page, 'Did you see a big price move?', 'No');
  await expect(page.getByTestId('journey-progress')).toHaveText('2 of 2');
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

test('reloading before answering still lets a cause search select the move', async ({ page }) => {
  await page.goto('/');
  await openJourney(page);
  await expect(page).toHaveURL(/[?&]event=/);
  const before = new URL(page.url()).searchParams.get('event');
  expect(before).toBeTruthy();
  expect(before).not.toBe('m-now');
  await page.reload();
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await openJourney(page);
  await answer(page, 'Did you see a big price move?', 'Yes');
  await answer(page, 'Do you want to know what caused it?', 'Yes');
  const moveMs = E2E_CLOCK_MS - 6 * 3_600_000;
  await page.getByRole('textbox', { name: 'Time of the move' }).fill(new Date(moveMs).toISOString());
  await page.getByRole('button', { name: 'Show this time' }).click();
  await expect(page.getByTestId('journey-focus')).toBeVisible();
  await expect(page.locator('aside').getByRole('heading', { level: 2, name: 'Latest session print' })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now(?:&|$)/);
  await assertNoHorizontalOverflow(page);
});

test('a reload after a stale cache still lets a cause search select the move', async ({
  page,
  request,
}) => {
  const response = await request.get('/api/market/graph');
  expect(response.ok()).toBeTruthy();
  const graph = (await response.json()) as MarketGraph;
  expect(graph.events.some((event) => event.id === 'm-now-quiet')).toBeTruthy();
  expect(graph.events.some((event) => event.id === 'm-now')).toBeTruthy();

  const staleEvents = graph.events.filter((event) => event.id !== 'm-now-quiet');
  const stale = {
    ...graph,
    events: staleEvents,
    edges: graph.edges.filter((edge) => !edgeTouches(edge, 'm-now-quiet')),
  };

  await page.addInitScript(
    ({ key, record }) => {
      // Seed only the first visit. A reload must keep the fresh cache the app wrote.
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, JSON.stringify(record));
      }
    },
    {
      key: DATASET_CACHE_KEY,
      record: {
        etag: '"stale-landing-journey"',
        updatedAt: stale.updatedAt,
        dataset: stale,
      },
    }
  );
  await delayGraphResponses(page);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-quiet(?:&|$)/);

  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-quiet(?:&|$)/);
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await openJourney(page);
  await answer(page, 'Did you see a big price move?', 'Yes');
  await answer(page, 'Do you want to know what caused it?', 'Yes');
  const moveMs = E2E_CLOCK_MS - 6 * 3_600_000;
  await page.getByRole('textbox', { name: 'Time of the move' }).fill(new Date(moveMs).toISOString());
  await page.getByRole('button', { name: 'Show this time' }).click();
  await expect(page.getByTestId('journey-focus')).toBeVisible();
  await expect(page.locator('aside').getByRole('heading', { level: 2, name: 'Latest session print' })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toHaveCount(0);
  await assertNoHorizontalOverflow(page);
});

test('an explicit event link stays selected after a cause search', async ({ page }) => {
  await page.goto('/?event=m-now-next');
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await expect(page.getByTestId('landing-journey')).toHaveCount(0);
  await openJourney(page);
  await answer(page, 'Did you see a big price move?', 'Yes');
  await answer(page, 'Do you want to know what caused it?', 'Yes');
  const moveMs = E2E_CLOCK_MS - 6 * 3_600_000;
  await page.getByRole('textbox', { name: 'Time of the move' }).fill(new Date(moveMs).toISOString());
  await page.getByRole('button', { name: 'Show this time' }).click();
  await expect(page.getByTestId('journey-focus')).toBeVisible();
  await expect(
    page.locator('aside').getByRole('heading', { level: 2, name: 'Scheduled catalyst in the coming week' })
  ).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-next(?:&|$)/);
});

test('skip hides the questions, keeps the chart, and remembers the choice', async ({ page }) => {
  await page.goto('/');
  await openJourney(page);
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

async function assertJourneyControlsDoNotOverlap(page: Page) {
  const journey = page.getByTestId('landing-journey');
  await expect(journey).toBeVisible();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const box = await journey.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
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
}

test('questions wrap with no overlap or overflow on the project viewport', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await openJourney(page);
  await assertJourneyControlsDoNotOverlap(page);
});

test('questions wrap at 360px with no overlap or overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(page.locator('#landing-explainer')).toBeVisible();
  await openJourney(page);
  await assertJourneyControlsDoNotOverlap(page);
});
