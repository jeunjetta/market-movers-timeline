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

  const coinFlag = page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-pair-coin"]');
  if ((await coinFlag.count()) === 0) {
    await page.getByTestId('price-chart-story-flag-cluster').click();
  }
  await coinFlag.click();
  const story = page.getByTestId('price-chart-story');
  await expect(story).toBeVisible();
  await expect(story).toContainText('What happened');
  await expect(story).toContainText('Coinbase pair print');
  await expect(story).toContainText('Why the price moved');
  await expect(story).toContainText('COIN +2.40%');
  await expect(story).toContainText('What it means');
  await expect(story).toContainText('Checked and not supported');
  await expect(story).not.toContainText('confidence');
  await expect(page.getByTestId('price-chart-line-caption')).toContainText('Dashed lines mark each numbered story');
  await story.getByText('Details', { exact: true }).click();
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

async function flagBoxes(page: Page) {
  return page
    .locator(
      '[data-testid="price-chart-story-flag"], [data-testid="price-chart-story-flag-cluster"], [data-testid="price-chart-cluster"], [data-testid="price-chart-marker"]'
    )
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return {
          testId: node.getAttribute('data-testid') ?? '',
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
        };
      })
    );
}

function boxesOverlap(
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number }
) {
  return a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;
}

async function assertFlagsDoNotOverlap(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/?event=m-pack-near');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  const chips = page.locator(
    '[data-testid="price-chart-story-flag"], [data-testid="price-chart-story-flag-cluster"]'
  );
  await expect(chips.first()).toBeVisible();
  const boxes = await flagBoxes(page);
  const flags = boxes.filter(
    (box) => box.testId === 'price-chart-story-flag' || box.testId === 'price-chart-story-flag-cluster'
  );
  expect(flags.length).toBeGreaterThan(0);
  for (const flag of flags) {
    expect(flag.width).toBeGreaterThanOrEqual(44);
    expect(flag.height).toBeGreaterThanOrEqual(44);
  }
  for (let i = 0; i < flags.length; i += 1) {
    for (let j = i + 1; j < flags.length; j += 1) {
      expect(boxesOverlap(flags[i]!, flags[j]!), `${width}px flags ${i} and ${j}`).toBe(false);
    }
    for (const other of boxes) {
      if (other.testId === 'price-chart-story-flag' || other.testId === 'price-chart-story-flag-cluster') continue;
      expect(boxesOverlap(flags[i]!, other), `${width}px flag ${i} overlaps ${other.testId}`).toBe(false);
    }
  }
}

test('tapping the Micron fiscal Q1 flag opens that story at 360px and 720px', async ({ page }) => {
  for (const width of [360, 720]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/?event=m-memory-deal');
    await expect(page.getByTestId('price-chart')).toBeVisible();
    await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
    const q1Flag = page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-memory-q1"]');
    if ((await q1Flag.count()) === 0) {
      await page.getByTestId('price-chart-story-flag-cluster').click();
    }
    await q1Flag.click();
    const story = page.getByTestId('price-chart-story');
    await expect(story).toBeVisible();
    await expect(story).toContainText('Micron beats quarterly forecasts but shares fall 6.22% the next day');
    await expect(page).toHaveURL(/[?&]event=m-memory-q1(?:&|$)/);
  }
});

test('grouped story flags stay apart at 360px and 720px', async ({ page }) => {
  await assertFlagsDoNotOverlap(page, 360);
  await assertFlagsDoNotOverlap(page, 720);
  const cluster = page.getByTestId('price-chart-story-flag-cluster');
  await expect(cluster).toBeVisible();
  await cluster.click();
  await page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-pack-near"]').click();
  await expect(page.getByTestId('price-chart-story')).toContainText('Packed desk print near');
});

test('at 720px a story flag stays clear of left-edge cluster markers', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto('/?event=m-edge-story');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await expect(page.getByTestId('price-chart-cluster').first()).toBeVisible();
  const boxes = await flagBoxes(page);
  const flags = boxes.filter(
    (box) => box.testId === 'price-chart-story-flag' || box.testId === 'price-chart-story-flag-cluster'
  );
  const clusters = boxes.filter((box) => box.testId === 'price-chart-cluster');
  expect(flags.length).toBeGreaterThan(0);
  expect(clusters.length).toBeGreaterThan(0);
  for (const flag of flags) {
    for (const cluster of clusters) {
      expect(boxesOverlap(flag, cluster), '720px flag overlaps a cluster marker').toBe(false);
    }
  }
});

test('Escape closes an expanded story-flag chip', async ({ page }) => {
  await page.goto('/?event=m-pack-near');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  const cluster = page.getByTestId('price-chart-story-flag-cluster');
  await expect(cluster).toBeVisible();
  await cluster.focus();
  await expect(cluster).toBeFocused();
  await page.keyboard.press('Enter');
  const list = page.getByTestId('price-chart-story-flag-list');
  await expect(list).toBeVisible();
  await list.getByTestId('price-chart-story-flag').first().focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('price-chart-story-flag-list')).toHaveCount(0);
  await expect(cluster).toBeFocused();
});

test('Escape closes Filters first when a story and Filters are both open', async ({ page }) => {
  await page.goto('/?event=m-edge-story');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  const flag = page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-edge-story"]');
  await expect(flag).toBeVisible();
  await flag.click();
  const story = page.getByTestId('price-chart-story');
  await expect(story).toBeVisible();
  await page.getByRole('button', { name: 'Filters ▾', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
  await expect(story).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('price-chart-story')).toHaveCount(0);
});

test('Escape closes a story first when Filters was opened before the story', async ({ page }) => {
  await page.goto('/?event=m-edge-story');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  await page.getByRole('button', { name: 'Filters ▾', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  const flag = page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-edge-story"]');
  await expect(flag).toBeVisible();
  await flag.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('price-chart-story')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('price-chart-story')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
});

test('Escape closes a story opened from the keyboard and returns focus to the flag', async ({
  page,
}) => {
  await page.goto('/?event=m-edge-story');
  await expect(page.getByTestId('price-chart')).toBeVisible();
  await expect(chartCanvas(page)).toHaveAttribute('data-load-state', 'ready');
  const flag = page.locator('[data-testid="price-chart-story-flag"][data-event-id="m-edge-story"]');
  await expect(flag).toBeVisible();
  await flag.focus();
  await expect(flag).toBeFocused();
  await page.keyboard.press('Enter');
  const story = page.getByTestId('price-chart-story');
  await expect(story).toBeVisible();
  await expect(story).toContainText('Left edge story print');
  const close = story.getByRole('button', { name: 'Close' });
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('price-chart-story')).toHaveCount(0);
  const activeEventId = await page.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute('data-event-id') : null
  );
  expect(activeEventId).toBe('m-edge-story');
  await expect(flag).toBeFocused();
});

test('a narrow chart keeps story text off the plot until a flag is tapped', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/?event=m-pair-hubg');
  await expect(
    page.locator('[data-testid="price-chart-story-flag"], [data-testid="price-chart-story-flag-cluster"]').first()
  ).toBeVisible();
  await expect(page.getByTestId('price-chart-story-callout')).toHaveCount(0);
  await page.getByTestId('price-chart-story-legend').getByRole('button').first().click();
  await expect(page.getByTestId('price-chart-story')).toBeVisible();
});
