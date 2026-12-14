import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  developmentClerkKeys,
  parseDotenv,
  redactClerkSecrets,
} from '../scripts/clerk-e2e-keys.js';

describe('Clerk e2e key selection', () => {
  it('reads a development pair and ignores comments', () => {
    const parsed = parseDotenv(`
# comment
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="pk_test_public"
CLERK_SECRET_KEY='sk_test_secret'
EMPTY=
`);
    assert.equal(parsed.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, 'pk_test_public');
    assert.equal(parsed.CLERK_SECRET_KEY, 'sk_test_secret');
    assert.equal(parsed.EMPTY, '');
    assert.deepEqual(
      developmentClerkKeys({
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_public',
        CLERK_SECRET_KEY: 'sk_test_secret',
      }),
      { publishableKey: 'pk_test_public', secretKey: 'sk_test_secret' }
    );
  });

  it('refuses a live key and an incomplete pair', () => {
    assert.throws(
      () =>
        developmentClerkKeys({
          CLERK_PUBLISHABLE_KEY: 'pk_live_public',
          CLERK_SECRET_KEY: 'sk_test_secret',
        }),
      /development keys/
    );
    assert.equal(
      developmentClerkKeys({ CLERK_PUBLISHABLE_KEY: 'pk_test_public', CLERK_SECRET_KEY: '' }),
      null
    );
  });

  it('redacts key material', () => {
    assert.equal(
      redactClerkSecrets('pk_test_abc sk_live_def'),
      'pk_test_[redacted] sk_live_[redacted]'
    );
  });
});
