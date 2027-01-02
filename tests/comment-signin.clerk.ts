/**
 * Signed-out comment box opens the Clerk sign-in modal. Refs #65.
 * The anonymous suite does not load this file. Run `npm run test:e2e:clerk`.
 */

import { setupClerkTestingToken } from '@clerk/testing/playwright';
import { expect, test } from './e2e-test';

test('Sign in to continue opens the Clerk sign-in modal', async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Coinbase BTC/USD Trend & Market Movers' })
  ).toBeVisible();

  await page.getByTestId('event-details').getByText('Details', { exact: true }).click();
  const comment = page.locator('form').filter({ has: page.locator('#visitor-comment') });
  await expect(comment.getByText('Comment', { exact: true })).toBeVisible();
  const signIn = comment.getByRole('button', { name: 'Sign in to continue', exact: true });
  await expect(signIn).toBeVisible();
  await expect(comment.getByRole('button', { name: 'Submit', exact: true })).toHaveCount(0);

  await signIn.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.cl-signIn-root')).toBeVisible();
});
