/**
 * QC after #182: 360px header overflow and first chart-dot tap.
 * Tablet and mobile projects both set this viewport; touch is on.
 */

import { expect, test as base, type Page } from '@playwright/test';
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

function timelineSection(page: Page) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: /Trend & Market Movers/ }),
  });
}

async function openAt360(page: Page, path: string) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto(path);
  await expect(page.getByRole('button', { name: 'Add Event', exact: true })).toBeVisible();
}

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

test('the signed-out header fits at 360px with no horizontal overflow', async ({ page }) => {
  await openAt360(page, '/?header=signed-out');
  await expect(page.getByTestId('visitor-signed-out')).toBeVisible();
  await expect(page.getByText('Sign in', { exact: true })).toBeVisible();
  await expect(page.getByText('Sign up', { exact: true })).toBeVisible();

  const addEvent = page.getByRole('button', { name: 'Add Event', exact: true });
  const addBox = await addEvent.boundingBox();
  expect(addBox).not.toBeNull();
  expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(360);
  expect(addBox!.height).toBeGreaterThanOrEqual(44);
  expect(addBox!.width).toBeGreaterThanOrEqual(44);

  await assertNoHorizontalOverflow(page);
});

test('tapping the first chart dot at 360px selects that event', async ({ page }) => {
  await openAt360(page, '/');
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toHaveAttribute('data-load-state', 'ready');
  const markers = timelineSection(page).getByTestId('price-chart-marker');
  await expect(markers.first()).toBeVisible();

  const count = await markers.count();
  expect(count).toBeGreaterThan(0);
  let firstId = '';
  let firstX = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const marker = markers.nth(i);
    const x = Number(await marker.getAttribute('data-marker-x'));
    const y = Number(await marker.getAttribute('data-marker-y'));
    const eventId = await marker.getAttribute('data-event-id');
    const plotHeight = await canvas.evaluate((el) => el.clientHeight);
    expect(Number.isFinite(y)).toBe(true);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(plotHeight);
    if (Number.isFinite(x) && x < firstX && eventId) {
      firstX = x;
      firstId = eventId;
    }
  }
  expect(firstId).toBeTruthy();

  const marker = timelineSection(page).locator(
    `[data-testid="price-chart-marker"][data-event-id="${firstId}"]`
  );
  await marker.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const x = Number(await marker.getAttribute('data-marker-x'));
  const y = Number(await marker.getAttribute('data-marker-y'));
  await page.touchscreen.tap(box!.x + x, box!.y + y);
  await expect(page).toHaveURL(new RegExp(`[?&]event=${firstId}(?:&|$)`));
  await assertNoHorizontalOverflow(page);
});
