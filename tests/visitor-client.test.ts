import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  authorizedJsonHeaders,
  isClerkActive,
  markClerkActive,
  readClerkPublishableKey,
  setApiTokenProvider,
  visitorWriteErrorMessage,
} from '../src/lib/api-auth.js';
import { normalizeVisitorCategory, visitorCategoryOptions } from '../src/lib/visitor-categories.js';
import { showVisitorMutationControls } from '../src/lib/visitor-mutations.js';

describe('visitor categories', () => {
  it('lists one option per market category', () => {
    const options = visitorCategoryOptions();
    assert.ok(options.length > 5);
    assert.ok(options.every((option) => option.value && option.label));
    assert.equal(normalizeVisitorCategory('macro-fed'), 'macro-fed');
    assert.equal(normalizeVisitorCategory('  hack  '), 'hack');
    assert.equal(normalizeVisitorCategory(''), null);
    assert.equal(normalizeVisitorCategory('not-a-category'), null);
    assert.equal(normalizeVisitorCategory(12), null);
    assert.equal(normalizeVisitorCategory(null), null);
  });
});

describe('api auth helpers', () => {
  it('reads only publishable keys', () => {
    assert.equal(readClerkPublishableKey(' pk_test_public '), 'pk_test_public');
    assert.equal(readClerkPublishableKey('sk_test_secret'), '');
    assert.equal(readClerkPublishableKey('pk_test_public sk_test_secret'), '');
    assert.equal(readClerkPublishableKey(''), '');
    assert.equal(readClerkPublishableKey(null), '');
  });

  it('attaches a bearer token when a provider is registered', async () => {
    setApiTokenProvider(async () => ' session-token ');
    const headers = await authorizedJsonHeaders();
    assert.equal(headers.Authorization, 'Bearer session-token');
    assert.equal(headers['Content-Type'], 'application/json');

    setApiTokenProvider(async () => '   ');
    const blank = await authorizedJsonHeaders();
    assert.equal(blank.Authorization, undefined);

    setApiTokenProvider(async () => {
      throw new Error('clerk down');
    });
    const failed = await authorizedJsonHeaders();
    assert.equal(failed.Authorization, undefined);

    setApiTokenProvider(null);
    const anonymous = await authorizedJsonHeaders();
    assert.equal(anonymous.Authorization, undefined);
  });

  it('maps write failures to calm copy', () => {
    assert.equal(visitorWriteErrorMessage(401, 'Unauthorized'), 'Sign in to continue.');
    assert.equal(visitorWriteErrorMessage(403, 'Forbidden'), 'This action is limited to operator accounts.');
    assert.equal(visitorWriteErrorMessage(400, 'Both `title` and `date` are required.'), 'Both `title` and `date` are required.');
    assert.equal(visitorWriteErrorMessage(429, 'RESOURCE_EXHAUSTED'), 'Research quota reached, try later.');
  });

  it('shows graph edits only for a signed-in visitor', () => {
    assert.equal(showVisitorMutationControls(false, false), false);
    assert.equal(showVisitorMutationControls(false, true), false);
    assert.equal(showVisitorMutationControls(true, false), false);
    assert.equal(showVisitorMutationControls(true, true), true);
  });

  it('tracks whether the provider is mounted', () => {
    markClerkActive(false);
    assert.equal(isClerkActive(), false);
    markClerkActive(true);
    assert.equal(isClerkActive(), true);
    markClerkActive(false);
  });
});
