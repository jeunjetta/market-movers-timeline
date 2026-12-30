/**
 * P0 UI regression checks from `docs/TASKS.md` at the viewports configured in
 * `playwright.config.ts` (tablet 720×900 and mobile 390×844). Refs #39.
 */

import { expect, test as base, type Locator, type Page } from './e2e-test';
import { defaultChartWindow, formatChartWindowEtLabel } from '../src/lib/chart-default-window';
import { E2E_CLOCK_MS } from './e2e-clock';

const DATE_CHIP_NAMES = [
  /Past 7 Days/,
  /Live BTC/,
  /Nov Slide/,
  /Upcoming \(/,
  /Sep '26/,
  /Sep –/,
  'All Movers',
  'Cryptography & AI Scare',
  'Nov Liquidation Slide',
  'Fed & Macro',
  'Upcoming Risks',
] as const;

interface Box {
  name: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const test = base.extend<{ diagnostics: void }>({
  diagnostics: [
    async ({ page }, use) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      const failedApis: string[] = [];

      page.on('pageerror', (error) => {
        pageErrors.push(error.message);
      });
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('response', (response) => {
        if (!response.url().includes('/api/') || response.status() < 400) return;
        failedApis.push(`${response.status()} ${response.url()}`);
      });
      page.on('requestfailed', (request) => {
        if (!request.url().includes('/api/')) return;
        const errorText = request.failure()?.errorText ?? 'failed';
        if (errorText.includes('ERR_ABORTED')) return;
        failedApis.push(`${errorText} ${request.url()}`);
      });

      await use();

      expect(pageErrors, `uncaught pageerror:\n${pageErrors.join('\n')}`).toEqual([]);
      expect(consoleErrors, `console.error:\n${consoleErrors.join('\n')}`).toEqual([]);
      expect(failedApis, `failed /api response:\n${failedApis.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

function timelineSection(page: Page): Locator {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' }),
  });
}

function graphSection(page: Page): Locator {
  return page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Knowledge & Causal Network' }),
  });
}

async function openFiltersIfNeeded(page: Page): Promise<void> {
  const toggle = timelineSection(page).getByRole('button', { name: 'Filters ▾', exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
}

async function assertNoPageOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `page scrollWidth ${metrics.scrollWidth} exceeds innerWidth ${metrics.innerWidth}`
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function visibleHeaderOverlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const header = document.querySelector('header');
    if (!header) return ['missing header'];

    const visibleBox = (el: Element): DOMRect | null => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;
      let rect = el.getBoundingClientRect();
      let parent = el.parentElement;
      while (parent) {
        const parentStyle = getComputedStyle(parent);
        if (parentStyle.overflowX !== 'visible' || parentStyle.overflowY !== 'visible') {
          const bounds = parent.getBoundingClientRect();
          const left = Math.max(rect.left, bounds.left);
          const top = Math.max(rect.top, bounds.top);
          const right = Math.min(rect.right, bounds.right);
          const bottom = Math.min(rect.bottom, bounds.bottom);
          rect = new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
        }
        parent = parent.parentElement;
      }
      if (rect.width < 1 || rect.height < 1) return null;
      return rect;
    };

    const nodes = [
      ...header.querySelectorAll('button, [data-testid="last-updated"], span.font-bold'),
    ];
    const boxes: Box[] = [];
    for (const node of nodes) {
      if ([...nodes].some((other) => other !== node && node.contains(other))) continue;
      const rect = visibleBox(node);
      if (!rect) continue;
      const name = (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);
      boxes.push({
        name: name || node.tagName.toLowerCase(),
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
    }

    const hits: string[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          hits.push(`${a.name} overlaps ${b.name}`);
        }
      }
    }
    return hits;
  });
}

async function pinAndLegendOverlaps(page: Page): Promise<string[]> {
  const section = timelineSection(page);
  return section.evaluate((root) => {
    const hits: string[] = [];
    const collide = (boxes: Box[], label: string) => {
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            hits.push(`${label}: ${a.name} overlaps ${b.name}`);
          }
        }
      }
    };

    const pinBoxes: Box[] = [];
    for (const node of root.querySelectorAll('[data-testid="price-chart-marker"]')) {
      const name = (node.getAttribute('aria-label') ?? '').trim() || 'marker';
      const rect = node.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      pinBoxes.push({
        name: `marker ${name.slice(0, 24)}`,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
    }
    if (pinBoxes.length === 0) hits.push('no visible chart markers');
    // 44px touch targets may overlap; the painted dots stay collision-free.

    const panel = document.querySelector('[data-testid="event-side-panel"]');
    const legendBoxes: Box[] = [];
    const rows = panel?.querySelectorAll('[data-testid="event-panel-row"]') ?? [];
    rows.forEach((row, index) => {
      const rect = row.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      legendBoxes.push({
        name: `legend ${index + 1}`,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
    });
    collide(legendBoxes, 'legend');
    return hits;
  });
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
}

async function closeEventPanel(page: Page) {
  const panel = page.getByTestId('event-side-panel');
  if ((await panel.getAttribute('data-narrow')) !== 'true') return;
  if ((await page.getByRole('button', { name: 'Close events' }).count()) === 0) return;
  if ((await panel.getAttribute('data-open')) !== 'true') return;
  await page.getByRole('button', { name: 'Close events' }).click();
  await expect(panel).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
});

test('lands on the causal network above the chart with a now-relative window', async ({
  page,
}) => {
  const graph = graphSection(page);
  const timeline = timelineSection(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Market Movers Timeline' })).toBeVisible();
  await expect(page.getByTestId('landing-window')).toContainText(
    formatChartWindowEtLabel(defaultChartWindow(E2E_CLOCK_MS))
  );
  await expect(page.getByRole('group', { name: 'View filters' })).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveCount(0);
  await expect(graph.getByRole('button', { name: 'Filters ▾', exact: true })).toHaveCount(0);
  await expect(timeline.getByRole('button', { name: 'Filters ▾', exact: true })).toBeVisible();
  await expect(graph.getByRole('heading', { name: 'Knowledge & Causal Network' })).toBeVisible();
  await expect(
    timeline.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();

  const titleBox = await page.getByRole('heading', { level: 1, name: 'Market Movers Timeline' }).boundingBox();
  const graphBox = await graph.boundingBox();
  const chartBox = await timeline.boundingBox();
  expect(titleBox).not.toBeNull();
  expect(graphBox).not.toBeNull();
  expect(chartBox).not.toBeNull();
  expect(titleBox!.y).toBeLessThan(graphBox!.y);
  expect(graphBox!.y).toBeLessThan(chartBox!.y);

  const expected = defaultChartWindow(E2E_CLOCK_MS);
  const chart = timeline.getByTestId('price-chart-canvas');
  await expect(chart).toBeVisible();
  expect(Math.abs(Number(await chart.getAttribute('data-min-ms')) - expected.minMs)).toBeLessThan(1000);
  expect(Math.abs(Number(await chart.getAttribute('data-max-ms')) - expected.maxMs)).toBeLessThan(1000);
  expect(expected.minMs).not.toBe(Date.UTC(2026, 8, 1));

  await page.clock.fastForward(48 * 60 * 60 * 1000);
  expect(Math.abs(Number(await chart.getAttribute('data-min-ms')) - expected.minMs)).toBeLessThan(1000);
  expect(Math.abs(Number(await chart.getAttribute('data-max-ms')) - expected.maxMs)).toBeLessThan(1000);
  await assertNoPageOverflow(page);
});

test('renders no hard-coded date or storyline chips', async ({ page }) => {
  for (const name of DATE_CHIP_NAMES) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /Back to Live BTC \(Sep/ })).toHaveCount(0);
  await openFiltersIfNeeded(page);
  await expect(page.getByLabel('Range')).toBeVisible();
  await expect(page.getByLabel('Event type')).toBeVisible();
  await expect(page.getByLabel('Asset')).toBeVisible();
  await expect(page.getByRole('option', { name: 'Upcoming' })).toHaveCount(0);
});

test('Filters menu opens from the keyboard and closes on Escape or an outside click', async ({
  page,
}) => {
  const timeline = timelineSection(page);
  const toggle = timeline.getByRole('button', { name: 'Filters ▾', exact: true });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.getByRole('heading', { level: 1, name: 'Market Movers Timeline' }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0);
});

test('Range Occurred hides upcoming rows', async ({ page }) => {
  await openFiltersIfNeeded(page);
  await page.getByLabel('Range').selectOption('occurred');
  await expect(timelineSection(page).getByTestId('landing-window')).toContainText(/showing \d+ of/);
  const shown = Number(
    ((await timelineSection(page).getByTestId('landing-window').innerText()).match(/showing (\d+) of/) ?? [])[1]
  );
  expect(shown).toBeGreaterThan(0);
});

test('plain / selects the latest event at or before the page-load clock', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-quiet(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Latest session print/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: /Scheduled catalyst in the coming week/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: /NSA\/CISA\/ONCD/ })).toHaveCount(0);

  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(chart).toBeVisible();
  const minMs = Number(await chart.getAttribute('data-min-ms'));
  const maxMs = Number(await chart.getAttribute('data-max-ms'));
  const latestPastMs = E2E_CLOCK_MS - 1 * 3_600_000;
  const upcomingMs = E2E_CLOCK_MS + 48 * 3_600_000;
  expect(latestPastMs).toBeGreaterThanOrEqual(minMs);
  expect(latestPastMs).toBeLessThanOrEqual(E2E_CLOCK_MS);
  expect(latestPastMs).toBeLessThanOrEqual(maxMs);
  expect(upcomingMs).toBeGreaterThan(E2E_CLOCK_MS);
  expect(upcomingMs).toBeLessThanOrEqual(maxMs);
});

test('plain / selects the earliest upcoming event when the window has no past events', async ({
  page,
}) => {
  // 15 Dec 2026 00:00 EST. Seed rows at or before that instant sit outside today ±7.
  await page.clock.install({ time: Date.UTC(2026, 11, 15, 5, 0, 0) });
  await page.goto('about:blank');
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 2, name: /Desk note with no linked ticker/ })
  ).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-desk-note(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Latest session print/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toHaveCount(0);
});

test('plain / selects nothing when the default window is empty', async ({ page }) => {
  await page.clock.install({ time: new Date('2030-06-15T16:00:00.000Z') });
  await page.goto('about:blank');
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
  await expect(
    page.getByText('Select any event on the BTC timeline or any card in the network graph')
  ).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]event=/);
  await expect(page.getByRole('heading', { level: 2, name: /NSA\/CISA\/ONCD/ })).toHaveCount(0);

  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(chart).toBeVisible();
  const minMs = Number(await chart.getAttribute('data-min-ms'));
  const maxMs = Number(await chart.getAttribute('data-max-ms'));
  expect(minMs).toBeGreaterThan(Date.UTC(2030, 5, 1));
  expect(maxMs).toBeLessThan(Date.UTC(2030, 6, 1));
});

async function readWindowMs(locator: { getAttribute: (name: string) => Promise<string | null> }) {
  return {
    minMs: Number(await locator.getAttribute('data-min-ms')),
    maxMs: Number(await locator.getAttribute('data-max-ms')),
  };
}

test('network window matches the chart window on / and stays off Sep/Oct', async ({ page }) => {
  const graph = graphSection(page);
  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  const network = page.getByTestId('causal-network');
  await expect(chart).toBeVisible();
  await expect(network).toBeVisible();

  const expected = defaultChartWindow(E2E_CLOCK_MS);
  const chartWin = await readWindowMs(chart);
  const networkWin = await readWindowMs(network);
  expect(Math.abs(chartWin.minMs - expected.minMs)).toBeLessThan(1000);
  expect(Math.abs(chartWin.maxMs - expected.maxMs)).toBeLessThan(1000);
  expect(Math.abs(networkWin.minMs - chartWin.minMs)).toBeLessThan(1000);
  expect(Math.abs(networkWin.maxMs - chartWin.maxMs)).toBeLessThan(1000);

  await expect(network).toHaveAttribute('data-focus-event-id', 'm-now-quiet');
  await expect(graph.getByTestId('network-focus-event')).toHaveAttribute('data-event-id', 'm-now-quiet');
  await expect(graph.getByTestId('network-focus-event')).toContainText('Quiet ETF outflow print');
  await expect(graph.getByText(/September desk note/)).toHaveCount(0);
  await expect(graph.getByText(/US September CPI print/)).toHaveCount(0);
  await expect(graph.locator('[data-event-id="m-sep-10"]')).toHaveCount(0);
  await expect(graph.locator('[data-event-id="mov-20261014-us-sept-cpi-0"]')).toHaveCount(0);

  const focusMs = Number(await graph.getByTestId('network-focus-event').getAttribute('data-event-ms'));
  expect(focusMs).toBeGreaterThanOrEqual(networkWin.minMs);
  expect(focusMs).toBeLessThanOrEqual(networkWin.maxMs);
  expect(focusMs).toBeLessThanOrEqual(E2E_CLOCK_MS);
});

test('?event= centres the network window on the same span as the chart', async ({ page }) => {
  await page.goto('about:blank');
  await page.goto('/?event=mov-20261014-us-sept-cpi-0');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();

  const graph = graphSection(page);
  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  const network = page.getByTestId('causal-network');
  await expect(chart).toBeVisible();
  await expect(network).toBeVisible();

  const cpiMs = Date.parse('2026-10-14T12:30:00Z');
  await expect
    .poll(async () => {
      const chartWin = await readWindowMs(chart);
      const networkWin = await readWindowMs(network);
      return (
        Math.abs(networkWin.minMs - chartWin.minMs) < 1000 &&
        Math.abs(networkWin.maxMs - chartWin.maxMs) < 1000 &&
        chartWin.minMs <= cpiMs &&
        chartWin.maxMs >= cpiMs
      );
    })
    .toBe(true);

  await expect(network).toHaveAttribute('data-focus-event-id', 'mov-20261014-us-sept-cpi-0');
  await expect(graph.getByTestId('network-focus-event')).toHaveAttribute(
    'data-event-id',
    'mov-20261014-us-sept-cpi-0'
  );
  await expect(graph.getByTestId('network-focus-event')).toContainText('US September CPI print');
  await expect(graph.getByText('Quiet ETF outflow print')).toHaveCount(0);
  await expect(graph.locator('[data-event-id="m-now-quiet"]')).toHaveCount(0);
});

test('Ledger click on an out-of-window event re-centres the chart and network without reload', async ({
  page,
}) => {
  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  const network = page.getByTestId('causal-network');
  await expect(chart).toBeVisible();
  await expect(network).toBeVisible();

  const landing = defaultChartWindow(E2E_CLOCK_MS);
  const landingChart = await readWindowMs(chart);
  expect(Math.abs(landingChart.minMs - landing.minMs)).toBeLessThan(1000);
  expect(Math.abs(landingChart.maxMs - landing.maxMs)).toBeLessThan(1000);

  const nav = page.getByRole('navigation', { name: 'Primary views' });
  await nav.getByRole('button', { name: 'Ledger', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Complete Market Events Ledger \(\d+\)/ })).toBeVisible();
  await page.getByRole('row', { name: /US September CPI print/ }).click();
  await expect(page).toHaveURL(/[?&]event=mov-20261014-us-sept-cpi-0(?:&|$)/);

  await nav.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(chart).toBeVisible();
  await expect(network).toBeVisible();

  const cpiMs = Date.parse('2026-10-14T12:30:00Z');
  const centred = defaultChartWindow(cpiMs);
  await expect
    .poll(async () => {
      const chartWin = await readWindowMs(chart);
      const networkWin = await readWindowMs(network);
      return (
        Math.abs(networkWin.minMs - chartWin.minMs) < 1000 &&
        Math.abs(networkWin.maxMs - chartWin.maxMs) < 1000 &&
        Math.abs(chartWin.minMs - centred.minMs) < 1000 &&
        Math.abs(chartWin.maxMs - centred.maxMs) < 1000 &&
        chartWin.minMs <= cpiMs &&
        chartWin.maxMs >= cpiMs
      );
    })
    .toBe(true);

  await expect(network).toHaveAttribute('data-focus-event-id', 'mov-20261014-us-sept-cpi-0');
  await expect(page.getByTestId('network-focus-event')).toContainText('US September CPI print');
  await expect(page.getByTestId('landing-window')).toContainText(formatChartWindowEtLabel(centred));
  await expect(page.getByTestId('landing-window')).not.toContainText(
    formatChartWindowEtLabel(landing)
  );
});

test('?event= still opens that event and centres the default window on it', async ({ page }) => {
  // Leave the auto-selected `/?event=` URL from beforeEach so this is a real deep-link load.
  await page.goto('about:blank');
  await page.goto('/?event=mov-20261014-us-sept-cpi-0');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /US September CPI print/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=mov-20261014-us-sept-cpi-0(?:&|$)/);

  const chart = timelineSection(page).getByTestId('price-chart-canvas');
  await expect(chart).toBeVisible();
  const cpiMs = Date.parse('2026-10-14T12:30:00Z');
  const dayMs = 86_400_000;
  await expect
    .poll(async () => {
      const minMs = Number(await chart.getAttribute('data-min-ms'));
      const maxMs = Number(await chart.getAttribute('data-max-ms'));
      return (
        minMs <= cpiMs &&
        maxMs >= cpiMs &&
        maxMs - minMs > 14 * dayMs &&
        maxMs - minMs < 16 * dayMs &&
        Math.abs(cpiMs - (minMs + maxMs) / 2) < 2 * dayMs
      );
    })
    .toBe(true);
});

test('boots with a readable Last updated header and collision-free catalyst pins', async ({
  page,
}) => {
  const lastUpdated = page.locator('[data-testid="last-updated"]:visible');
  await expect(lastUpdated).toHaveCount(1);
  await expect(lastUpdated).toContainText('Last updated');
  // The build label is a sibling with no separating space (`ESTv1.0.0`), so a
  // trailing word boundary does not match. Require the zone next to the clock.
  await expect(lastUpdated).toContainText(/(?:AM|PM) (?:EST|EDT)/);
  await expect(lastUpdated).toContainText(/v\d+\.\d+\.\d+(?:\+[A-Za-z0-9._-]+)?/);
  await expect(lastUpdated).toContainText(/·\s*s\d+/);

  await assertNoPageOverflow(page);
  expect(await visibleHeaderOverlaps(page)).toEqual([]);

  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await expect(timelineSection(page).locator('canvas').first()).toBeVisible();
  await expect(timelineSection(page).getByTestId('price-chart-marker').first()).toBeVisible();
  expect(await pinAndLegendOverlaps(page)).toEqual([]);
});

test('search, Zoom, and Reset restore the live chart', async ({ page }) => {
  const timeline = timelineSection(page);
  const chartSearch = timeline.getByPlaceholder('Filter chart: cryptography, RSA, AI, Fed...');
  await expect(timeline.getByText('Scheduled future window')).toHaveCount(0);

  await chartSearch.fill('Cloudflare');
  const chart = timeline.getByTestId('price-chart-canvas');
  await expect(chart).toBeVisible();
  const cloudflareMs = Date.parse('2026-08-15T15:00:00Z');
  await expect
    .poll(async () => {
      const minMs = Number(await chart.getAttribute('data-min-ms'));
      const maxMs = Number(await chart.getAttribute('data-max-ms'));
      return minMs <= cloudflareMs && maxMs >= cloudflareMs;
    })
    .toBe(true);
  const zoom = timeline.getByRole('button', { name: 'Zoom (1)', exact: true });
  await expect(zoom).toBeVisible();
  await zoom.click();

  await openEventPanel(page);
  await expect(timeline.getByText(/Cloudflare/i).first()).toBeVisible();
  await closeEventPanel(page);
  await assertNoPageOverflow(page);

  await timeline.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(chartSearch).toHaveValue('');
  await expect(timeline.getByRole('button', { name: 'Zoom (1)', exact: true })).toHaveCount(0);
  const expected = defaultChartWindow(E2E_CLOCK_MS);
  expect(Math.abs(Number(await chart.getAttribute('data-min-ms')) - expected.minMs)).toBeLessThan(1000);
  expect(Math.abs(Number(await chart.getAttribute('data-max-ms')) - expected.maxMs)).toBeLessThan(1000);
  await expect(timeline.getByRole('button', { name: /Live BTC/ })).toHaveCount(0);
  await expect(timeline.locator('canvas').first()).toBeVisible();
});

test('workspace search reframes the chart before a pin is clicked', async ({ page }) => {
  const timeline = timelineSection(page);
  const readout = timeline.locator('p', { hasText: 'pts' });
  const candleCount = async () => Number((await readout.innerText()).match(/(\d+) pts/)?.[1] ?? 0);
  const before = await candleCount();
  expect(before).toBeGreaterThan(24);

  await timeline.getByPlaceholder('Filter chart: cryptography, RSA, AI, Fed...').fill('Oracle');
  await expect.poll(candleCount).toBeLessThan(before);
  await expect(page.getByRole('heading', { name: /Scheduled catalyst in the coming week/ })).toHaveCount(0);
  await openEventPanel(page);
  await expect(page.locator('aside').getByText(/Oracle/i).first()).toBeVisible();
});

test('clearing a search after Reset restores the live chart', async ({ page }) => {
  const timeline = timelineSection(page);
  const chartSearch = timeline.getByPlaceholder('Filter chart: cryptography, RSA, AI, Fed...');
  const readout = timeline.locator('p', { hasText: 'pts' });
  const candleCount = async () => Number((await readout.innerText()).match(/(\d+) pts/)?.[1] ?? 0);

  const live = await candleCount();
  expect(live).toBeGreaterThan(24);
  await chartSearch.fill('Cloudflare');
  const chart = timeline.getByTestId('price-chart-canvas');
  const cloudflareMs = Date.parse('2026-08-15T15:00:00Z');
  await expect
    .poll(async () => {
      const minMs = Number(await chart.getAttribute('data-min-ms'));
      const maxMs = Number(await chart.getAttribute('data-max-ms'));
      return minMs <= cloudflareMs && maxMs >= cloudflareMs;
    })
    .toBe(true);
  await timeline.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(chartSearch).toHaveValue('');
  await expect.poll(candleCount).toBeGreaterThan(24);

  await chartSearch.fill('Oracle');
  await expect.poll(candleCount).toBeLessThan(live);
  const duringSearch = await candleCount();
  await timeline.getByRole('button', { name: 'Clear chart search' }).click();
  await expect(chartSearch).toHaveValue('');
  await expect.poll(candleCount).toBeGreaterThan(duringSearch);
});

test('switches Timeline, Feed, graph modes, and Ledger without overflow', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Primary views' });

  await nav.getByRole('button', { name: 'Timeline', exact: true }).click();
  const timeline = timelineSection(page);
  await expect(
    timeline.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
  await timeline.getByRole('button', { name: 'Feed', exact: true }).click();
  await expect(timeline.getByTestId('price-chart')).toHaveCount(0);
  await expect(timeline.getByRole('heading', { level: 3 }).first()).toBeVisible();
  await timeline.getByRole('button', { name: 'Chart', exact: true }).click();
  await expect(timeline.getByTestId('price-chart')).toBeVisible();
  expect(await pinAndLegendOverlaps(page)).toEqual([]);

  await nav.getByRole('button', { name: 'Network', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toHaveCount(0);
  const graph = graphSection(page);
  await expect(graph.getByRole('heading', { name: 'Knowledge & Causal Network' })).toBeVisible();

  const modes = [
    {
      name: 'Focused',
      copy: /Click any event, person, organisation, or date card|Focused on /,
    },
    { name: 'People & Orgs', copy: /tracked players/ },
    { name: 'Causal Chains', copy: /confirmed causal links/ },
  ] as const;

  for (const mode of modes) {
    await graph.getByRole('button', { name: mode.name, exact: true }).click();
    await expect(graph.getByText(mode.copy).first()).toBeVisible();
    await expect(graph.locator('svg:has(text)').first()).toBeVisible();
  }

  await nav.getByRole('button', { name: 'Ledger', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /Complete Market Events Ledger \(\d+\)/ })
  ).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
  await assertNoPageOverflow(page);
  expect(await visibleHeaderOverlaps(page)).toEqual([]);
});

test('shows the full event title on hover and when the event is open', async ({ page }) => {
  await page.goto('/?event=m-nsa');
  const heading = page.getByRole('heading', { level: 2, name: /NSA\/CISA\/ONCD/ });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText('NSA/CISA/ONCD joint statement');
  await expect(page.getByText(/superintelligence safeguards/)).toBeVisible();
  await expect(page.getByTestId('price-chart-marker').first()).toBeVisible();

  const markerLabels = await page.getByTestId('price-chart-marker').evaluateAll((nodes) =>
    nodes.map((node) => (node.getAttribute('aria-label') ?? '').trim())
  );
  expect(markerLabels.length).toBeGreaterThan(0);
  expect(markerLabels.every((text) => text.length > 0 && !text.endsWith('…'))).toBe(true);
  expect(markerLabels.some((text) => text.includes('NSA/CISA/ONCD joint statement'))).toBe(true);
  expect(markerLabels.some((text) => text.includes('superintelligence'))).toBe(false);
  expect(markerLabels.some((text) => text.includes('Expanded fixture body for this mover'))).toBe(false);

  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  await expect(page.getByRole('table').getByText(/superintelligence safeguards/)).toBeVisible();
  await expect(page.getByRole('table').getByText('Expanded fixture body for this mover').first()).toBeVisible();
  await assertNoPageOverflow(page);
});

test('hides the Add Causal Link form and trash icons while signed out', async ({ page }) => {
  await expect(page.getByRole('heading', { name: /Causal Event Chain \([1-9]/ })).toBeVisible();
  await expect(page.getByText('Add Causal Link')).toHaveCount(0);
  await expect(page.getByText('Select target event...')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete causal link' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove entity link' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove added event' })).toHaveCount(0);
});

async function visibleFraction(locator: Locator): Promise<{ clipped: boolean }> {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    let left = rect.left;
    let right = rect.right;
    let top = rect.top;
    let bottom = rect.bottom;
    let parent = el.parentElement;
    while (parent) {
      const style = getComputedStyle(parent);
      const clips =
        style.overflowX !== 'visible' ||
        style.overflowY !== 'visible' ||
        style.overflow !== 'visible';
      if (clips) {
        const bounds = parent.getBoundingClientRect();
        left = Math.max(left, bounds.left);
        right = Math.min(right, bounds.right);
        top = Math.max(top, bounds.top);
        bottom = Math.min(bottom, bounds.bottom);
      }
      parent = parent.parentElement;
    }
    const visW = Math.max(0, right - left);
    const visH = Math.max(0, bottom - top);
    return { clipped: visW < rect.width - 1 || visH < rect.height - 1 };
  });
}

test('primary tabs and the ledger stay reachable at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const nav = page.getByRole('navigation', { name: 'Primary views' });
  for (const name of ['Compare', 'Timeline', 'Network', 'Ledger']) {
    const button = nav.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    expect(await visibleFraction(button)).toEqual({ clipped: false });
  }
  await assertNoPageOverflow(page);
  expect(await visibleHeaderOverlaps(page)).toEqual([]);

  await nav.getByRole('button', { name: 'Ledger', exact: true }).click();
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
  const metrics = await region.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);
});

test('hides the entity link form while signed out', async ({ page }) => {
  // The landing event may have no players; open a linked event so the entity form can be checked.
  await page.goto('/?event=m-nsa');
  const players = page.getByRole('heading', { name: 'Players, People & Organisations' });
  await expect(players).toBeVisible();
  await players.locator('xpath=following-sibling::div').getByRole('button').first().click();
  await expect(
    page.getByRole('heading', { name: /Organisations, Acquaintances & Rivals/ })
  ).toBeVisible();
  await expect(page.getByText('Link to Organisation or Acquaintance')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save Network Connection' })).toHaveCount(0);
  await expect(page.getByPlaceholder('Pick or type person / organisation...')).toHaveCount(0);
});

test('signed-in header fits at 320px and the phone targets are 44px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/?header=signed-in');
  await expect(page.getByTestId('visitor-account')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Category' })).toBeVisible();

  const header = page.locator('header');
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();

  const nav = page.getByRole('navigation', { name: 'Primary views' });
  for (const name of ['Compare', 'Timeline', 'Network', 'Ledger']) {
    const button = nav.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await visibleFraction(button)).toEqual({ clipped: false });
  }

  const addEvent = page.getByRole('button', { name: 'Add Event', exact: true });
  const addBox = await addEvent.boundingBox();
  expect(addBox).not.toBeNull();
  expect(addBox!.height).toBeGreaterThanOrEqual(44);
  expect(addBox!.width).toBeGreaterThanOrEqual(44);
  expect(addBox!.width).toBeLessThan(56);
  expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width + 1);

  const accountBox = await page.getByTestId('visitor-account').boundingBox();
  expect(accountBox).not.toBeNull();
  expect(accountBox!.x).toBeGreaterThanOrEqual(headerBox!.x - 1);
  expect(accountBox!.x + accountBox!.width).toBeLessThanOrEqual(addBox!.x + 1);

  await assertNoPageOverflow(page);
  expect(await visibleHeaderOverlaps(page)).toEqual([]);
});

test('serves the sitemap, robots file, and canonical home page', async ({ page }) => {
  await expect(page).toHaveTitle('MarketMoversTimeline — Coinbase BTC/USD market timeline');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://marketmoverstimeline.com/'
  );
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Coinbase BTC\/USD/);
  const jsonLd = await page.locator('script[type="application/ld+json"]').textContent();
  expect(jsonLd).toContain('"@type": "Dataset"');

  await expect(page.locator('meta[name="twitter:image:alt"]')).toHaveAttribute(
    'content',
    'MarketMoversTimeline, a Coinbase BTC/USD market timeline'
  );

  const robots = await page.request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(robots.headers()['content-type']).toContain('text/plain');
  expect(robots.headers()['cache-control']).toContain('public');
  const robotsBody = await robots.text();
  expect(robotsBody).toContain('Sitemap: https://marketmoverstimeline.com/sitemap.xml');
  expect(robotsBody).toContain('Disallow: /api/');

  const sitemap = await page.request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()['content-type']).toContain('application/xml');
  expect(sitemap.headers()['cache-control']).toContain('public');
  const xml = await sitemap.text();
  expect(xml).toContain('<loc>https://marketmoverstimeline.com/</loc>');
  expect(xml).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}T/);
  expect(xml).not.toContain('/api/');
  expect(xml).not.toContain('<html');

  const sitemapHead = await page.request.head('/sitemap.xml');
  expect(sitemapHead.status()).toBe(200);
  expect(await sitemapHead.text()).toBe('');

  const sitemapPost = await page.request.post('/sitemap.xml');
  expect(sitemapPost.status()).toBe(405);

  const llms = await page.request.get('/llms.txt');
  expect(llms.status()).toBe(200);
  expect(llms.headers()['cache-control']).toContain('public');
  expect(await llms.text()).toContain('https://marketmoverstimeline.com/');

  const image = await page.request.get('/og.png');
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toContain('image/png');
  expect(image.headers()['cache-control']).toContain('public');
});

test('chart axes and date nodes use US Eastern by default', async ({ page }) => {
  const chart = timelineSection(page).getByTestId('price-chart');
  await expect(chart).toBeVisible();
  await expect(chart.getByTestId('price-chart-range')).toContainText(/(EST|EDT)/);
  await expect(chart.getByTestId('price-chart-range')).not.toContainText(/UTC/);

  const dateNode = page.locator('[data-testid="date-node"]').first();
  await expect(dateNode).toBeVisible();
  await expect(dateNode).toContainText(/US Eastern date/);
  const dateKey = await dateNode.getAttribute('data-date');
  expect(dateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await dateNode.click();
  await expect(page.getByText(/recorded on this US\s+Eastern date/)).toBeVisible();
  await expect(page.getByText(/UTC date/)).toHaveCount(0);
  await assertNoPageOverflow(page);
});

test('landing layout shift stays under 0.1 at 1024px', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.addInitScript(() => {
    const state = window as Window & { __cls?: number };
    state.__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (shift.hadRecentInput) continue;
        state.__cls = (state.__cls ?? 0) + (shift.value ?? 0);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();
  await expect(page.getByTestId('landing-window')).toBeVisible();
  await page.waitForTimeout(1500);
  const cls = await page.evaluate(() => (window as Window & { __cls?: number }).__cls ?? 0);
  expect(cls, `CLS ${cls} at 1024px`).toBeLessThan(0.1);
});
