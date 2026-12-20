import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isV3ReadEnabled, READ_V3_DEFAULT } from '../server/v3-read-flag.js';

describe('MMT_READ_V3', () => {
  it('defaults off and turns on only for true or 1', () => {
    assert.equal(READ_V3_DEFAULT, false);
    assert.equal(isV3ReadEnabled(undefined), false);
    assert.equal(isV3ReadEnabled(''), false);
    assert.equal(isV3ReadEnabled('true'), true);
    assert.equal(isV3ReadEnabled('1'), true);
  });

  it('treats invalid values as off', () => {
    for (const value of ['TRUE', 'True', 'yes', 'on', '0', 'false', '2', ' true', 'true ']) {
      assert.equal(isV3ReadEnabled(value), false, value);
    }
  });

  it('lets a later cutover make an unset flag read v3', () => {
    assert.equal(isV3ReadEnabled(undefined, true), true);
    assert.equal(isV3ReadEnabled('false', true), false);
    assert.equal(isV3ReadEnabled('1', true), true);
  });
});
