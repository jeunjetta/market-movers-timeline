import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EMAIL_REDACTION,
  containsPublicEmail,
  isPrivateDisplayName,
  redactPublicEmails,
  redactPublicEmailsOrNull,
} from '../src/lib/public-email.js';

describe('public email redaction', () => {
  it('strips standard, full-width, and obfuscated emails from served text', () => {
    assert.equal(
      redactPublicEmails('Byline desk@example.com and Jane Doe'),
      'Byline ' + EMAIL_REDACTION + ' and Jane Doe'
    );
    assert.equal(redactPublicEmails('contact desk＠example.com'), 'contact ' + EMAIL_REDACTION);
    assert.equal(redactPublicEmails('reach desk [at] example.com today'), 'reach ' + EMAIL_REDACTION + ' today');
    assert.equal(redactPublicEmails('reach desk(at)example.com'), 'reach ' + EMAIL_REDACTION);
    assert.equal(redactPublicEmails('user@localhost'), EMAIL_REDACTION);
    assert.equal(redactPublicEmails('desk\u200b@example.com'), EMAIL_REDACTION);
  });

  it('leaves ordinary names, tickers, and @handles unchanged', () => {
    assert.equal(redactPublicEmails('Karin'), 'Karin');
    assert.equal(redactPublicEmails('Market Hound'), 'Market Hound');
    assert.equal(redactPublicEmails('Follow @desk for the note'), 'Follow @desk for the note');
    assert.equal(containsPublicEmail('BTC-USD'), false);
  });

  it('hides display names that are emails and keeps public creator names', () => {
    assert.equal(isPrivateDisplayName('desk@example.com'), true);
    assert.equal(isPrivateDisplayName('desk＠example.com'), true);
    assert.equal(isPrivateDisplayName('desk [at] example.com'), true);
    assert.equal(isPrivateDisplayName('Karin'), false);
    assert.equal(isPrivateDisplayName('Market Hound'), false);
  });

  it('returns null for blank redacted fields', () => {
    assert.equal(redactPublicEmailsOrNull(null), null);
    assert.equal(redactPublicEmailsOrNull('   '), null);
    assert.equal(redactPublicEmailsOrNull('see desk@example.com'), 'see ' + EMAIL_REDACTION);
  });
});
