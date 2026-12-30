import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readNowMs } from '../server/now.js';

describe('readNowMs', () => {
  it('uses the wall clock when MMT_NOW_MS is unset', () => {
    const before = Date.now();
    const now = readNowMs({});
    const after = Date.now();
    assert.ok(now >= before && now <= after);
  });

  it('pins now when MMT_NOW_MS is a positive epoch', () => {
    assert.equal(readNowMs({ MMT_NOW_MS: '1797968400000' }), 1_797_968_400_000);
  });

  it('ignores blank or invalid MMT_NOW_MS values', () => {
    const before = Date.now();
    assert.ok(readNowMs({ MMT_NOW_MS: '  ' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: 'nope' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: '0' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: '-5' }) >= before);
  });
});
