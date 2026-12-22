import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LIGHTWEIGHT_CHARTS_MODULE_PATH,
  LIGHTWEIGHT_CHARTS_VERSION,
} from '../src/lib/lightweight-charts-loader.js';

describe('vendored Lightweight Charts path', () => {
  it('pins version 5.4.0 and loads from this origin', () => {
    assert.equal(LIGHTWEIGHT_CHARTS_VERSION, '5.4.0');
    assert.equal(
      LIGHTWEIGHT_CHARTS_MODULE_PATH,
      '/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs'
    );
    assert.equal(LIGHTWEIGHT_CHARTS_MODULE_PATH.startsWith('http'), false);
  });
});
