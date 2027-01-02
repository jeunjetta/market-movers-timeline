/**
 * UAT leftovers: #62 mobile layout, #63 search markers, #64 truncated titles.
 * Also keeps #178 compact rows, the side panel / bottom sheet, and pointer-up taps.
 */

import { expect, test as base, type Page } from './e2e-test';
import { E2E_CLOCK_MS } from './e2e-clock';

const LONG_TITLE = 'Desk note inside the default chart window';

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

function graphSection(page: Page) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Knowledge & Causal Network' }),
  });
}

async function openPage(page: Page) {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/');
  await expect(timelineSection(page).getByTestId('price-chart')).toBeVisible();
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
  return panel;
}

async function assertNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function assertTabsFit(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Primary views' });
  for (const name of ['Compare', 'Timeline', 'Network', 'Ledger']) {
    await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
});

for (const width of [390, 820, 1024, 1280]) {
  test(`layout stays usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    await openPage(page);
    await assertTabsFit(page);
    await assertNoPageOverflow(page);

    const panel = page.getByTestId('event-side-panel');
    if (width <= 639) {
      await expect(panel).toHaveAttribute('data-narrow', 'true');
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute('data-open', 'true');
    } else {
      await expect(panel).toHaveAttribute('data-narrow', 'false');
      await expect(panel).toBeVisible();
    }

    await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Ledger', exact: true }).click();
    const region = page.getByRole('region', { name: /Complete Market Events Ledger/ });
    await expect(region).toBeVisible();
    const category = region.locator('td[data-label="Category"]').first();
    await expect(category).toBeVisible();
    const categoryBox = await category.boundingBox();
    const regionBox = await region.boundingBox();
    expect(categoryBox).not.toBeNull();
    expect(regionBox).not.toBeNull();
    expect(categoryBox!.x).toBeGreaterThanOrEqual(regionBox!.x - 1);
    expect(categoryBox!.x).toBeLessThan(regionBox!.x + regionBox!.width);
    if (width <= 639) {
      const metrics = await region.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);
    }
    await assertNoPageOverflow(page);

    await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Network', exact: true }).click();
    const stage = graphSection(page).getByTestId('causal-network-stage');
    await expect(stage).toBeVisible();
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    expect(stageBox!.height).toBeGreaterThanOrEqual(width <= 719 ? 280 : 200);
    await graphSection(page).getByRole('button', { name: 'Zoom in graph' }).click();
    await expect(stage).toHaveAttribute('data-zoom', '1.15');
    await assertNoPageOverflow(page);
  });
}

test('the network canvas pans from a pointer drag', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page);
  await page.getByRole('navigation', { name: 'Primary views' }).getByRole('button', { name: 'Network', exact: true }).click();
  const stage = graphSection(page).getByTestId('causal-network-stage');
  await expect(stage).toBeVisible();
  await stage.scrollIntoViewIfNeeded();
  const box = await stage.boundingBox();
  expect(box).not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + Math.min(box!.height / 2, 120);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 48, startY + 24, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await stage.getAttribute('data-pan-x')))
    .toBeGreaterThan(20);
});

test('searching Oracle plots matching markers before a pin is clicked', async ({ page }) => {
  await openPage(page);
  const timeline = timelineSection(page);
  await expect(timeline.getByTestId('price-chart-marker').first()).toBeVisible();
  const before = await timeline.getByTestId('price-chart-marker').evaluateAll((nodes) =>
    nodes.map((node) => (node.getAttribute('aria-label') ?? '').trim())
  );
  expect(before.length).toBeGreaterThan(0);
  expect(before.some((label) => /Oracle/i.test(label))).toBe(false);

  await timeline.getByRole('textbox', { name: 'Filter chart' }).fill('Oracle');
  const chart = timeline.getByTestId('price-chart-canvas');
  const oracleMs = Date.parse('2026-10-15T15:00:00Z');
  await expect
    .poll(async () => {
      const minMs = Number(await chart.getAttribute('data-min-ms'));
      const maxMs = Number(await chart.getAttribute('data-max-ms'));
      return minMs <= oracleMs && maxMs >= oracleMs;
    })
    .toBe(true);

  await expect
    .poll(async () => {
      const labels = await timeline.getByTestId('price-chart-marker').evaluateAll((nodes) =>
        nodes.map((node) => (node.getAttribute('aria-label') ?? '').trim())
      );
      return labels;
    })
    .toEqual(expect.arrayContaining([expect.stringMatching(/Oracle/i)]));

  const after = await timeline.getByTestId('price-chart-marker').evaluateAll((nodes) =>
    nodes.map((node) => (node.getAttribute('aria-label') ?? '').trim())
  );
  expect(after.length).toBeGreaterThan(0);
  expect(after.every((label) => /Oracle/i.test(label))).toBe(true);
  expect(after.some((label) => /CPI print/i.test(label))).toBe(false);
});

test('a compact row stays one line and selects without opening long text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page);
  const panel = await openEventPanel(page);
  const row = panel.getByTestId('event-panel-row').filter({ hasText: LONG_TITLE });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-compact', 'true');
  const line = row.getByTestId('event-panel-row-line');
  const collapsed = await line.boundingBox();
  expect(collapsed).not.toBeNull();
  expect(collapsed!.height).toBeLessThanOrEqual(36);

  await row.click();
  await expect(row).toHaveAttribute('data-compact', 'true');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row.getByTestId('mover-short-text')).toHaveText(LONG_TITLE);
  await expect(panel.getByTestId('mover-long-text')).toHaveCount(0);
});

test('a same-length short title stays compact when the row is selected', async ({ page }) => {
  await openPage(page);
  const panel = await openEventPanel(page);
  await timelineSection(page).getByRole('textbox', { name: 'Filter chart' }).fill('Oracle');
  const row = panel.getByTestId('event-panel-row').filter({ hasText: 'Oracle license guidance' });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-compact', 'true');
  await row.click();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row.getByTestId('mover-short-text')).toHaveText('Oracle license guidance');
  await expect(panel.getByTestId('mover-long-text')).toHaveCount(0);
});
