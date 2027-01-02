/**
 * Issue #177: tablet/mobile chart layout.
 * First-dot tap, list scroll, panel resize, compact rows, COIN ticker search.
 */

import { expect, test as base, type Page } from './e2e-test';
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
    if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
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
  await tapMarkerCentre(page, eventId!);
  await expect(page).toHaveURL(new RegExp(`[?&]event=${eventId}(?:&|$)`));
});

test('a touch tap on the left-most dot selects that event at wider tablet widths', async ({ page }) => {
  for (const width of [820, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await openChart(page);
    const markers = timelineSection(page).getByTestId('price-chart-marker');
    const count = await markers.count();
    expect(count).toBeGreaterThan(1);
    let leftMostId = '';
    let leftMostX = Number.POSITIVE_INFINITY;
    for (let i = 0; i < count; i += 1) {
      const marker = markers.nth(i);
      const x = Number(await marker.getAttribute('data-marker-x'));
      const eventId = await marker.getAttribute('data-event-id');
      if (Number.isFinite(x) && x < leftMostX && eventId) {
        leftMostX = x;
        leftMostId = eventId;
      }
    }
    expect(leftMostId).toBeTruthy();
    await tapMarkerCentre(page, leftMostId);
    await expect(page).toHaveURL(new RegExp(`[?&]event=${leftMostId}(?:&|$)`));
  }
});

test('a retargeted touch click still selects the dot under the pointer-up point', async ({ page }) => {
  await openChart(page);
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(canvas).toHaveAttribute('data-load-state', 'ready');
  const markers = timelineSection(page).getByTestId('price-chart-marker');
  const count = await markers.count();
  expect(count).toBeGreaterThan(1);
  const ordered: { eventId: string; x: number; y: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const marker = markers.nth(i);
    const eventId = await marker.getAttribute('data-event-id');
    const x = Number(await marker.getAttribute('data-marker-x'));
    const y = Number(await marker.getAttribute('data-marker-y'));
    expect(eventId).toBeTruthy();
    expect(Number.isFinite(x)).toBe(true);
    expect(Number.isFinite(y)).toBe(true);
    ordered.push({ eventId: eventId!, x, y });
  }
  let first = ordered[0]!;
  let second = ordered[1]!;
  let closest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      const gap = Math.hypot(ordered[i]!.x - ordered[j]!.x, ordered[i]!.y - ordered[j]!.y);
      if (gap > 0 && gap < closest) {
        closest = gap;
        first = ordered[i]!;
        second = ordered[j]!;
      }
    }
  }
  expect(closest).toBeLessThan(44);
  // MouseEvent client coordinates are integers, so a 3px gap needs the click
  // on the neighbour centre or rounding can leave it nearer the pointer-up dot.
  expect(closest).toBeGreaterThan(2);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const upX = box!.x + first.x;
  const upY = box!.y + first.y;
  const clickX = box!.x + second.x;
  const clickY = box!.y + second.y;
  const roundedClickX = Math.trunc(clickX);
  const roundedClickY = Math.trunc(clickY);
  const clickToFirst = Math.hypot(roundedClickX - upX, roundedClickY - upY);
  const clickToSecond = Math.hypot(roundedClickX - (box!.x + second.x), roundedClickY - (box!.y + second.y));
  expect(clickToSecond).toBeLessThan(clickToFirst);
  await page.evaluate(
    ({ eventId, upX, upY, clickX, clickY }) => {
      const marker = document.querySelector(
        `[data-testid="price-chart-marker"][data-event-id="${eventId}"]`
      );
      if (!(marker instanceof HTMLElement)) throw new Error(`missing marker ${eventId}`);
      marker.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          clientX: upX,
          clientY: upY,
          pointerType: 'touch',
        })
      );
      marker.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: clickX,
          clientY: clickY,
          detail: 1,
        })
      );
    },
    { eventId: first.eventId, upX, upY, clickX, clickY }
  );
  await expect(page).toHaveURL(new RegExp(`[?&]event=${first.eventId}(?:&|$)`));
});

test('tapping later chart dots selects those events, not the first dot', async ({ page }) => {
  await openChart(page);
  const markers = timelineSection(page).getByTestId('price-chart-marker');
  const count = await markers.count();
  expect(count).toBeGreaterThan(4);

  const ordered: { index: number; x: number; eventId: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const marker = markers.nth(i);
    const x = Number(await marker.getAttribute('data-marker-x'));
    const eventId = await marker.getAttribute('data-event-id');
    expect(Number.isFinite(x)).toBe(true);
    expect(eventId).toBeTruthy();
    ordered.push({ index: i, x, eventId: eventId! });
  }
  ordered.sort((a, b) => a.x - b.x);

  for (const rank of [1, 2, 3, 4]) {
    const target = ordered[rank]!;
    await tapMarkerCentre(page, target.eventId);
    await expect(page).toHaveURL(new RegExp(`[?&]event=${target.eventId}(?:&|$)`));
  }
});

async function tapMarkerCentre(page: Page, eventId: string) {
  const canvas = timelineSection(page).getByTestId('price-chart-canvas');
  const marker = timelineSection(page).locator(
    `[data-testid="price-chart-marker"][data-event-id="${eventId}"]`
  );
  await expect(canvas).toHaveAttribute('data-load-state', 'ready');
  await expect(marker).toBeVisible();
  await marker.scrollIntoViewIfNeeded();
  let previous = '';
  await expect
    .poll(async () => {
      const ready = await canvas.getAttribute('data-load-state');
      const next = [
        ready,
        await canvas.getAttribute('data-ticker'),
        await canvas.getAttribute('data-min-ms'),
        await canvas.getAttribute('data-max-ms'),
        await marker.getAttribute('data-marker-x'),
        await marker.getAttribute('data-marker-y'),
      ].join('|');
      const stable = ready === 'ready' && next === previous && !next.includes('null');
      previous = next;
      return stable;
    }, { intervals: [200, 200, 200, 200] })
    .toBe(true);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const x = Number(await marker.getAttribute('data-marker-x'));
  const y = Number(await marker.getAttribute('data-marker-y'));
  expect(Number.isFinite(x)).toBe(true);
  expect(Number.isFinite(y)).toBe(true);
  await page.touchscreen.tap(box!.x + x, box!.y + y);
}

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

test('event rows stay on one compact line and do not open long text', async ({ page }) => {
  await openChart(page);
  const panel = await openEventPanel(page);
  const row = panel.getByTestId('event-panel-row').filter({ hasText: 'Scheduled catalyst in the coming week' });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-compact', 'true');
  const line = row.getByTestId('event-panel-row-line');
  await expect(line).toBeVisible();
  const rowBox = await row.boundingBox();
  expect(rowBox).not.toBeNull();
  expect(rowBox!.height).toBeGreaterThanOrEqual(32);
  expect(rowBox!.height).toBeLessThanOrEqual(36);
  await expect(line).toContainText('|');
  await expect(line).toContainText(/(EST|EDT)/);
  await expect(line).not.toContainText(/2026/);

  await row.click();
  await expect(row).toHaveAttribute('data-compact', 'true');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByTestId('mover-long-text')).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]event=/);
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
    await expect(handle).toHaveAttribute('role', 'separator');
    await expect(handle).toHaveAttribute('aria-orientation', 'horizontal');
    await expect(handle).toHaveAttribute('aria-valuenow', String(Math.round(after!.height)));
  } else {
    expect(after!.width).toBeGreaterThan(before!.width + 20);
    await expect(handle).toHaveAttribute('role', 'separator');
    await expect(handle).toHaveAttribute('aria-orientation', 'vertical');
    const stored = await page.evaluate(() => window.localStorage.getItem('mmt-event-panel-width'));
    expect(Number(stored)).toBeGreaterThan(before!.width + 20);
    await page.reload();
    await expect(timelineSection(page).getByTestId('price-chart')).toBeVisible();
    const restored = page.getByTestId('event-side-panel');
    await expect(restored).toBeVisible();
    const restoredBox = await restored.boundingBox();
    expect(restoredBox).not.toBeNull();
    expect(Math.abs(restoredBox!.width - after!.width)).toBeLessThan(2);
    await expect(restored.getByTestId('event-panel-resize')).toHaveAttribute(
      'aria-valuenow',
      String(Math.round(restoredBox!.width))
    );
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
