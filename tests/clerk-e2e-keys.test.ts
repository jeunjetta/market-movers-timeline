import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clerkModalTestPlan, SKIPPED_CLERK_TEST_SECRETS } from '../scripts/clerk-e2e-keys.js';

describe('Clerk modal test plan', () => {
  it('runs when both development secrets are set', () => {
    assert.deepEqual(
      clerkModalTestPlan({
        CLERK_PUBLISHABLE_KEY_TEST: 'pk_test_ci',
        CLERK_SECRET_KEY_TEST: 'sk_test_ci',
        CLERK_PUBLISHABLE_KEY: 'pk_test_other',
      }),
      { action: 'run', publishableKey: 'pk_test_ci', secretKey: 'sk_test_ci' }
    );
  });

  it('skips when the secret pair is missing', () => {
    assert.deepEqual(clerkModalTestPlan({}), { action: 'skip' });
    assert.deepEqual(
      clerkModalTestPlan({
        CLERK_PUBLISHABLE_KEY_TEST: 'pk_test_ci',
        CLERK_SECRET_KEY_TEST: '',
      }),
      { action: 'skip' }
    );
    assert.equal(SKIPPED_CLERK_TEST_SECRETS, 'skipped: Clerk test secrets not set');
  });

  it('refuses a live key', () => {
    assert.throws(
      () =>
        clerkModalTestPlan({
          CLERK_PUBLISHABLE_KEY_TEST: 'pk_live_public',
          CLERK_SECRET_KEY_TEST: 'sk_test_secret',
        }),
      /development keys/
    );
    assert.throws(
      () =>
        clerkModalTestPlan({
          CLERK_PUBLISHABLE_KEY_TEST: '',
          CLERK_SECRET_KEY_TEST: 'sk_live_secret',
        }),
      /development keys/
    );
  });
});
