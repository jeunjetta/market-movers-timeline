import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readNowMs } from '../server/now.js';

const PINNED_NOW_MS = '1797968400000';
const PINNED_NOW = 1_797_968_400_000;

describe('readNowMs', () => {
  it('uses the wall clock when MMT_NOW_MS is unset', () => {
    const before = Date.now();
    const now = readNowMs({});
    const after = Date.now();
    assert.ok(now >= before && now <= after);
  });

  it('pins now when MMT_NOW_MS is a positive epoch', () => {
    assert.equal(readNowMs({ MMT_NOW_MS: PINNED_NOW_MS }), PINNED_NOW);
  });

  it('ignores blank or invalid MMT_NOW_MS values', () => {
    const before = Date.now();
    assert.ok(readNowMs({ MMT_NOW_MS: '  ' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: 'nope' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: '0' }) >= before);
    assert.ok(readNowMs({ MMT_NOW_MS: '-5' }) >= before);
  });

  it('ignores MMT_NOW_MS when ENVIRONMENT resolves to prod', () => {
    const before = Date.now();
    const prod = readNowMs({ ENVIRONMENT: 'prod', MMT_NOW_MS: PINNED_NOW_MS });
    const production = readNowMs({ ENVIRONMENT: 'production', MMT_NOW_MS: PINNED_NOW_MS });
    const after = Date.now();
    assert.ok(prod >= before && prod <= after);
    assert.ok(production >= before && production <= after);
    assert.notEqual(prod, PINNED_NOW);
    assert.notEqual(production, PINNED_NOW);
  });

  it('honours MMT_NOW_MS in dev and test', () => {
    assert.equal(readNowMs({ ENVIRONMENT: 'dev', MMT_NOW_MS: PINNED_NOW_MS }), PINNED_NOW);
    assert.equal(readNowMs({ ENVIRONMENT: 'test', MMT_NOW_MS: PINNED_NOW_MS }), PINNED_NOW);
    assert.equal(readNowMs({ NODE_ENV: 'test', MMT_NOW_MS: PINNED_NOW_MS }), PINNED_NOW);
    assert.equal(readNowMs({ ENVIRONMENT: 'pre-prod', MMT_NOW_MS: PINNED_NOW_MS }), PINNED_NOW);
  });
});
