/**
 * Shared Playwright fixture: pin the browser clock to the seed clock so
 * fixture future events stay in the future on every run.
 */
import { test as base, expect } from '@playwright/test';
import { E2E_CLOCK_MS } from './e2e-clock';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.clock.setFixedTime(E2E_CLOCK_MS);
    await page.addInitScript(() => {
      try {
        if (!localStorage.getItem('mmt-e2e-keep-journey')) {
          localStorage.setItem(
            'mmt-landing-journey',
            JSON.stringify({ choice: 'skipped', timestampMs: null })
          );
        }
      } catch {
        // Private mode can refuse storage writes.
      }
    });
    await use(page);
  },
});

export { expect };
export type { Locator, Page } from '@playwright/test';
