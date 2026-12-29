import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  APP_ENVIRONMENTS,
  isProductionEnvironment,
  resolveAppEnvironment,
} from '../server/environment.js';

describe('resolveAppEnvironment (#193)', () => {
  it('defaults to dev when unset and test when NODE_ENV=test', () => {
    assert.deepEqual(APP_ENVIRONMENTS, ['dev', 'test', 'pre-prod', 'prod']);
    assert.equal(resolveAppEnvironment({}), 'dev');
    assert.equal(resolveAppEnvironment({ K_SERVICE: 'ais-dev-abc' }), 'dev');
    assert.equal(resolveAppEnvironment({ K_SERVICE: 'marketmoverstimeline' }), 'dev');
    assert.equal(resolveAppEnvironment({ NODE_ENV: 'test' }), 'test');
  });

  it('normalizes canonical values and common aliases', () => {
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'dev' }), 'dev');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'DEVELOPMENT' }), 'dev');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'test' }), 'test');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'pre-prod' }), 'pre-prod');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'preprod' }), 'pre-prod');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'staging' }), 'pre-prod');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: 'prod' }), 'prod');
    assert.equal(resolveAppEnvironment({ ENVIRONMENT: ' production ' }), 'prod');
  });

  it('rejects unrecognized ENVIRONMENT values instead of silently falling back', () => {
    assert.throws(
      () => resolveAppEnvironment({ ENVIRONMENT: 'prdo' }),
      /Invalid ENVIRONMENT "prdo"/
    );
  });

  it('reports production only when ENVIRONMENT resolves to prod', () => {
    assert.equal(isProductionEnvironment({ ENVIRONMENT: 'prod' }), true);
    assert.equal(isProductionEnvironment({ ENVIRONMENT: 'pre-prod' }), false);
    assert.equal(isProductionEnvironment({ ENVIRONMENT: 'dev', K_SERVICE: 'marketmoverstimeline' }), false);
    assert.equal(isProductionEnvironment({ K_SERVICE: 'marketmoverstimeline' }), false);
  });
});
