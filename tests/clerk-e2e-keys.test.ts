import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clerkE2eInitArgs,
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

  it('uses the CI secret pair and ignores a second pair', () => {
    assert.deepEqual(
      developmentClerkKeys({
        CLERK_PUBLISHABLE_KEY_TEST: 'pk_test_ci',
        CLERK_SECRET_KEY_TEST: 'sk_test_ci',
        CLERK_PUBLISHABLE_KEY: 'pk_test_other',
        CLERK_SECRET_KEY: 'sk_test_other',
      }),
      { publishableKey: 'pk_test_ci', secretKey: 'sk_test_ci' }
    );
  });

  it('falls through when the CI secret pair is missing', () => {
    assert.equal(
      developmentClerkKeys({
        CLERK_PUBLISHABLE_KEY_TEST: '',
        CLERK_SECRET_KEY_TEST: '   ',
      }),
      null
    );
    assert.throws(
      () =>
        developmentClerkKeys({
          CLERK_PUBLISHABLE_KEY_TEST: 'pk_test_ci',
          CLERK_SECRET_KEY_TEST: '',
        }),
      /must both be development keys/
    );
  });

  it('pins the Clerk CLI to an exact release', () => {
    const args = clerkE2eInitArgs();
    assert.equal(args[1], 'clerk@4.7.1');
    assert.equal(
      args.some((arg) => arg.includes('@latest')),
      false
    );
  });

  it('redacts key material', () => {
    assert.equal(
      redactClerkSecrets('pk_test_abc sk_live_def'),
      'pk_test_[redacted] sk_live_[redacted]'
    );
  });
});
