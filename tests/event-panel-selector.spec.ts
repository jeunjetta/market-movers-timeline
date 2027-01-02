/**
 * Issue #234: the left list selects a day, a group, or one child.
 * The group arrow only expands the list.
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

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: E2E_CLOCK_MS });
});

test('a date selects the day, and the group arrow only expands the list', async ({ page }) => {
  await page.goto('/');
  const panel = await openEventPanel(page);
  const group = panel.getByTestId('event-panel-group').filter({ hasText: 'Quiet print and Coinbase' });
  await expect(group).toBeVisible();
  const dayKey = await group.evaluate(
    (node) => node.closest('[data-testid="event-panel-day"]')?.getAttribute('data-day') ?? ''
  );
  expect(dayKey).toBeTruthy();
  const day = panel.locator(`[data-testid="event-panel-day-header"][data-day="${dayKey}"]`);
  await expect(day).toBeVisible();

  const daysBefore = await panel.getByTestId('event-panel-day-header').count();
  expect(daysBefore).toBeGreaterThan(1);
  await day.click();
  await expect(day).toHaveAttribute('aria-selected', 'true');
  await expect(page).not.toHaveURL(/[?&]event=/);
  await expect(page.getByText('recorded on this US Eastern date')).toBeVisible();
  await expect(group).toBeVisible();
  await expect(panel.getByTestId('event-panel-day-header')).toHaveCount(daysBefore);
  await expect(day).toBeInViewport();
  const urlBeforeArrow = page.url();
  await expect(group.getByTestId('event-panel-row')).toHaveCount(0);
  await group.getByTestId('event-panel-group-arrow').click();
  await expect(group.getByTestId('event-panel-group-arrow')).toHaveAttribute('aria-expanded', 'true');
  await expect(group.getByTestId('event-panel-row')).toHaveCount(2);
  await expect(day).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toBe(urlBeforeArrow);

  const child = group.getByTestId('event-panel-row').first();
  await expect(child.getByTestId('event-panel-row-line')).not.toContainText(/2026/);
  const childId = await child.getAttribute('data-event-id');
  expect(childId).toBeTruthy();
  const childBox = await child.boundingBox();
  expect(childBox).not.toBeNull();
  expect(childBox!.height).toBeGreaterThanOrEqual(32);
  expect(childBox!.height).toBeLessThanOrEqual(36);

  await group.getByTestId('event-panel-group-header').click();
  await expect(group.getByTestId('event-panel-group-header')).toHaveAttribute('aria-selected', 'true');
  await expect(day).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByText('2 events in this group')).toBeVisible();
  await expect(panel.getByTestId('event-panel-day-header')).toHaveCount(daysBefore);
  await expect(group.getByTestId('event-panel-group-header')).toBeInViewport();

  await child.click();
  await expect(child).toHaveAttribute('aria-selected', 'true');
  await expect(group.getByTestId('event-panel-group-header')).toHaveAttribute('aria-selected', 'false');
  await expect(page).toHaveURL(new RegExp(`[?&]event=${childId}(?:&|$)`));
  await expect(panel.getByTestId('mover-long-text')).toHaveCount(0);
});

test('Enter selects a date and the arrow stays a separate tab stop', async ({ page }) => {
  await page.goto('/');
  const panel = await openEventPanel(page);
  const group = panel.getByTestId('event-panel-group').filter({ hasText: 'Quiet print and Coinbase' });
  await expect(group).toBeVisible();
  const dayKey = await group.evaluate(
    (node) => node.closest('[data-testid="event-panel-day"]')?.getAttribute('data-day') ?? ''
  );
  const day = panel.locator(`[data-testid="event-panel-day-header"][data-day="${dayKey}"]`);
  await day.focus();
  await day.press('Enter');
  await expect(day).toHaveAttribute('aria-selected', 'true');

  const arrow = group.getByTestId('event-panel-group-arrow');
  await arrow.focus();
  await expect(arrow).toBeFocused();
  await arrow.press(' ');
  await expect(arrow).toHaveAttribute('aria-expanded', 'true');
  await expect(day).toHaveAttribute('aria-selected', 'true');
});
