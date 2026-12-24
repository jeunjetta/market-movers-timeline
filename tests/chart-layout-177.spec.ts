/**
 * Issue #177: tablet/mobile chart layout.
 * First-dot tap, list scroll, panel resize, compact rows, COIN ticker search.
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

async function openChart(page: Page) {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/');
  await expect(timelineSection(page).getByTestId('price-chart')).toBeVisible();
  await expect(timelineSection(page).getByTestId('price-chart-marker').first()).toBeVisible();
}

async function openEventPanel(page: Page) {
  const panel = page.getByTestId('event-side-panel');
  if ((await panel.getAttribute('data-narrow')) === 'true') {
    const toggle = page.getByTestId('event-panel-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-open', 'true');
  return panel;
}

test('tapping the left-most chart dot selects that event', async ({ page }) => {
  await openChart(page);
  const markers = timelineSection(page).getByTestId('price-chart-marker');
  const count = await markers.count();
  expect(count).toBeGreaterThan(1);

  let leftMost = markers.nth(0);
  let leftMostX = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const box = await markers.nth(i).boundingBox();
    if (!box) continue;
    if (box.x < leftMostX) {
      leftMostX = box.x;
      leftMost = markers.nth(i);
    }
  }

  const hit = await leftMost.boundingBox();
  expect(hit).not.toBeNull();
  expect(hit!.width).toBeGreaterThanOrEqual(40);
  expect(hit!.height).toBeGreaterThanOrEqual(40);
  const canvas = await timelineSection(page).getByTestId('price-chart-canvas').boundingBox();
  expect(canvas).not.toBeNull();
  expect(hit!.x).toBeGreaterThanOrEqual(canvas!.x - 1);
  expect(hit!.x + hit!.width).toBeLessThanOrEqual(canvas!.x + canvas!.width + 1);

  const eventId = await leftMost.getAttribute('data-event-id');
  expect(eventId).toBeTruthy();
  await leftMost.click();
  await expect(page).toHaveURL(new RegExp(`[?&]event=${eventId}(?:&|$)`));
});

test('the event list scrolls and a later row can be selected', async ({ page }) => {
  await openChart(page);
  const panel = await openEventPanel(page);
  await expect(timelineSection(page).getByTestId('chart-readout-short')).toHaveCount(0);

  const scroller = panel.getByTestId('event-panel-scroll');
  await expect(scroller).toBeVisible();
  const metrics = await scroller.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 8);

  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(async () => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(8);

  const rows = panel.getByTestId('event-panel-row');
  const last = rows.last();
  await last.scrollIntoViewIfNeeded();
  const eventId = await last.getAttribute('data-event-id');
  expect(eventId).toBeTruthy();
  await last.click();
  await expect(page).toHaveURL(new RegExp(`[?&]event=${eventId}(?:&|$)`));
});

test('collapsed event rows stay on one compact line and expand on click', async ({ page }) => {
  await openChart(page);
  const panel = await openEventPanel(page);
  const row = panel.getByTestId('event-panel-row').filter({ hasText: 'Scheduled catalyst in the coming week' });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-compact', 'true');
  const line = row.getByTestId('event-panel-row-line');
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeLessThanOrEqual(28);
  await expect(line).toContainText('·');
  await expect(line).toContainText(/(EST|EDT)/);

  await row.click();
  await expect(row).toHaveAttribute('data-compact', 'false');
  await expect(row.getByTestId('mover-long-text')).toContainText('Expanded fixture body for this mover');
});

test('the event panel resizes from its drag handle', async ({ page }) => {
  await openChart(page);
  const panel = await openEventPanel(page);
  const handle = panel.getByTestId('event-panel-resize');
  await expect(handle).toBeVisible();
  const before = await panel.boundingBox();
  expect(before).not.toBeNull();
  const grip = await handle.boundingBox();
  expect(grip).not.toBeNull();

  const narrow = (await panel.getAttribute('data-narrow')) === 'true';
  await handle.scrollIntoViewIfNeeded();
  const gripNow = await handle.boundingBox();
  expect(gripNow).not.toBeNull();
  const startX = gripNow!.x + gripNow!.width / 2;
  const startY = gripNow!.y + Math.min(gripNow!.height / 2, 24);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  if (narrow) {
    await page.mouse.move(startX, startY - 80, { steps: 8 });
  } else {
    await page.mouse.move(startX + 80, startY, { steps: 8 });
  }
  await page.mouse.up();

  const after = await panel.boundingBox();
  expect(after).not.toBeNull();
  if (narrow) {
    expect(after!.height).toBeGreaterThan(before!.height + 20);
  } else {
    expect(after!.width).toBeGreaterThan(before!.width + 20);
  }
});

test('typing COIN in search charts the Asset-list ticker', async ({ page }) => {
  await openChart(page);
  await timelineSection(page).getByRole('textbox', { name: 'Filter chart' }).fill('COIN');
  await expect(page.getByTestId('price-chart-canvas')).toHaveAttribute('data-ticker', 'COIN');
  await expect(page.getByTestId('price-chart-ticker')).toHaveText('COIN');
  await expect
    .poll(async () => Number(await page.getByTestId('price-chart-canvas').getAttribute('data-bar-count')))
    .toBeGreaterThan(0);
});
