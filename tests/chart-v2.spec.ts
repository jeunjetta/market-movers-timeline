/**
 * ECharts 6 `?chart=v2` spike checks (#39) at the tablet (720×900) and mobile
 * (390×844) projects in `playwright.config.ts`, against the built production server.
 *
 * Canvas pixels are not inspectable, so the spike mirrors its visible markers into a
 * visually-hidden list (`data-testid="chart-v2-marker"`) that carries each marker's
 * pixel position. The tests tap the canvas at those positions, which keeps them
 * deterministic without screenshot diffs.
 */

import { expect, test as base, type Locator, type Page } from './e2e-test';
import { E2E_CLOCK_MS } from './e2e-clock';

const test = base.extend<{ diagnostics: void }>({
  diagnostics: [
    async ({ page }, use) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      const failedApis: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('response', (response) => {
        if (!response.url().includes('/api/') || response.status() < 400) return;
        failedApis.push(response.status() + ' ' + response.url());
      });
      await use();
      expect(pageErrors, 'uncaught pageerror:\n' + pageErrors.join('\n')).toEqual([]);
      expect(consoleErrors, 'console.error:\n' + consoleErrors.join('\n')).toEqual([]);
      expect(failedApis, 'failed /api response:\n' + failedApis.join('\n')).toEqual([]);
    },
    { auto: true },
  ],
});

interface MarkerInfo {
  id: string;
  x: number;
  y: number;
}

async function openSpike(page: Page, query = '?chart=v2'): Promise<Locator> {
  await page.clock.setFixedTime(E2E_CLOCK_MS);
  await page.goto('/' + query);
  const chart = page.getByTestId('chart-v2');
  await expect(chart).toBeVisible();
  await expect(page.getByTestId('chart-v2-marker').first()).toHaveAttribute('data-x', /\d/);
  return chart;
}

async function windowRange(page: Page): Promise<{ start: number; end: number }> {
  const el = page.getByTestId('chart-v2-window');
  return {
    start: Number(await el.getAttribute('data-start')),
    end: Number(await el.getAttribute('data-end')),
  };
}

/** Visible markers with pixel positions, keeping only ones well clear of their neighbours. */
async function isolatedMarkers(page: Page, host: Locator): Promise<MarkerInfo[]> {
  const box = await host.boundingBox();
  if (!box) throw new Error('chart host has no box');
  const all = await page.getByTestId('chart-v2-marker').evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute('data-event-id') ?? '',
      x: Number(el.getAttribute('data-x')),
      y: Number(el.getAttribute('data-y')),
    }))
  );
  const onScreen = all.filter(
    (m) =>
      m.id &&
      Number.isFinite(m.x) &&
      Number.isFinite(m.y) &&
      m.x > 8 &&
      m.x < box.width - 8 &&
      m.y > 8 &&
      m.y < box.height - 8
  );
  return onScreen.filter((m) =>
    onScreen.every((o) => o === m || Math.hypot(o.x - m.x, o.y - m.y) > 26)
  );
}

test('the default page keeps the legacy chart and never downloads ECharts', async ({ page }) => {
  const spikeRequests: string[] = [];
  page.on('request', (req) => {
    if (/MarketTimelineV2Spike|chart-v2-svg-renderer/.test(req.url()))
      spikeRequests.push(req.url());
  });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' }).first()
  ).toBeVisible();
  await expect(page.getByTestId('chart-v2')).toHaveCount(0);
  expect(spikeRequests).toEqual([]);
});

test('?chart=v2 renders the ECharts canvas, ET axis and accessible marker mirror', async ({
  page,
}) => {
  const chart = await openSpike(page);
  await expect(chart).toHaveAttribute('data-renderer', 'canvas');
  const host = page.getByTestId('chart-v2-canvas-host');
  await expect(host.locator('canvas').first()).toBeVisible();
  await expect(host).toHaveCSS('touch-action', 'pan-y');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toHaveCount(0);

  const mirror = page.getByTestId('chart-v2-a11y-mirror');
  await expect(mirror).toHaveAttribute(
    'aria-label',
    /Events in the visible window, .* (EST|EDT|EST\/EDT)$/
  );
  const count = await page.getByTestId('chart-v2-marker').count();
  expect(count).toBeGreaterThan(0);
  await expect(page.getByTestId('chart-v2-marker').first()).toContainText(
    /\d{4} \d{1,2}(:\d{2})? (AM|PM) (EST|EDT)/
  );
  await expect(page.getByTestId('chart-v2-window')).toContainText(/(EST|EDT)/);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test('zoom buttons, wheel zoom and drag pan update the visible window', async ({ page }) => {
  await openSpike(page);
  const initial = await windowRange(page);
  const initialSpan = initial.end - initial.start;
  expect(initialSpan).toBeGreaterThan(0);

  await page.getByTestId('chart-v2-zoom-in').click();
  await expect
    .poll(async () => {
      const r = await windowRange(page);
      return Math.round(((r.end - r.start) / initialSpan) * 100);
    })
    .toBe(50);

  await page.getByTestId('chart-v2-zoom-out').click();
  await expect
    .poll(async () => {
      const r = await windowRange(page);
      return Math.round(((r.end - r.start) / initialSpan) * 100);
    })
    .toBe(100);

  const host = page.getByTestId('chart-v2-canvas-host');
  await host.scrollIntoViewIfNeeded();
  const box = await host.boundingBox();
  if (!box) throw new Error('chart host has no box');
  const cx = box.x + box.width * 0.6;
  const cy = box.y + 260;

  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => {
      const r = await windowRange(page);
      return r.end - r.start;
    })
    .toBeLessThan(initialSpan * 0.95);

  const beforePan = await windowRange(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - box.width * 0.25, cy, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await windowRange(page)).start).not.toBe(beforePan.start);

  await page.getByTestId('chart-v2-reset').click();
  await expect
    .poll(async () => {
      const r = await windowRange(page);
      return Math.round(r.end - r.start);
    })
    .toBe(Math.round(initialSpan));
});

test('tapping a marker docks the detail card in view and the chevron expands it', async ({
  page,
}) => {
  await openSpike(page);
  const host = page.getByTestId('chart-v2-canvas-host');
  await host.scrollIntoViewIfNeeded();
  let markers = await isolatedMarkers(page, host);
  for (let i = 0; markers.length === 0 && i < 3; i += 1) {
    const before = await windowRange(page);
    const beforePixels = await page.getByTestId('chart-v2-marker').evaluateAll((els) =>
      els.map((el) => `${el.getAttribute('data-event-id')}:${el.getAttribute('data-x')}`).join('|')
    );
    await page.getByTestId('chart-v2-zoom-in').click();
    await expect.poll(async () => (await windowRange(page)).start).not.toBe(before.start);
    await expect
      .poll(async () =>
        page.getByTestId('chart-v2-marker').evaluateAll((els) =>
          els.map((el) => `${el.getAttribute('data-event-id')}:${el.getAttribute('data-x')}`).join('|')
        )
      )
      .not.toBe('');
    await expect
      .poll(async () =>
        page.getByTestId('chart-v2-marker').evaluateAll((els) =>
          els.map((el) => `${el.getAttribute('data-event-id')}:${el.getAttribute('data-x')}`).join('|')
        )
      )
      .not.toBe(beforePixels);
    markers = await isolatedMarkers(page, host);
  }
  expect(markers.length, 'no isolated marker to tap').toBeGreaterThan(0);
  const target = markers[0]!;
  const mirror = page.locator(`[data-testid="chart-v2-marker"][data-event-id="${target.id}"]`);
  await expect(mirror).toHaveAttribute('data-x', String(target.x));
  await expect(mirror).toHaveAttribute('data-y', String(target.y));

  await host.click({ position: { x: target.x, y: target.y } });
  const card = page.getByTestId('chart-v2-detail-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-event-id', target.id);
  await expect(card).toBeInViewport();
  const cardBox = await card.boundingBox();
  const hostBox = await host.boundingBox();
  expect(cardBox && hostBox && cardBox.y >= hostBox.y + hostBox.height - 1).toBeTruthy();

  const expand = page.getByTestId('chart-v2-expand');
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('chart-v2-detail-full')).toHaveCount(0);
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('chart-v2-detail-full')).toBeVisible();
  await expect(page.getByTestId('chart-v2-detail-full')).toContainText('BTC at time');
  await expect(page.getByTestId('chart-v2-detail-title')).not.toContainText('Expanded fixture body for this mover');
});

test('expanded v2 details show the verbatim long text', async ({ page }) => {
  await openSpike(page, '?chart=v2&event=m-now-past');
  const marker = page.locator('[data-testid="chart-v2-marker"][data-event-id="m-now-past"]');
  await expect(marker).toHaveAttribute('data-event-id', 'm-now-past');
  await marker.focus();
  await page.keyboard.press('Enter');
  const card = page.getByTestId('chart-v2-detail-card');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('chart-v2-detail-title')).toHaveText('Desk note inside the default chart window');
  await expect(card).not.toContainText('Expanded fixture body for this mover');
  await page.getByTestId('chart-v2-expand').click();
  await expect(page.getByTestId('chart-v2-detail-long')).toContainText('Expanded fixture body for this mover');
});

test('the marker mirror is keyboard-operable and the SVG renderer benchmark mode loads', async ({
  page,
}) => {
  await openSpike(page);
  const second = page.getByTestId('chart-v2-marker').last();
  const id = await second.getAttribute('data-event-id');
  await second.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('chart-v2-detail-card')).toHaveAttribute('data-event-id', id ?? '');

  const chart = await openSpike(page, '?chart=v2&renderer=svg');
  await expect(chart).toHaveAttribute('data-renderer', 'svg');
  await expect(page.getByTestId('chart-v2-canvas-host').locator('svg').first()).toBeVisible();
});
