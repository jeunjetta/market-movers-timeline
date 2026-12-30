import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  APP_ENVIRONMENTS,
  CLOUD_RUN_ENVIRONMENT_REQUIRED,
  isCloudRunMissingEnvironment,
  isProductionEnvironment,
  resolveAppEnvironment,
} from '../server/environment.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('resolveAppEnvironment (#193)', () => {
  it('defaults to dev when unset and test when NODE_ENV=test', () => {
    assert.deepEqual(APP_ENVIRONMENTS, ['dev', 'test', 'pre-prod', 'prod']);
    assert.equal(resolveAppEnvironment({}), 'dev');
    assert.equal(resolveAppEnvironment({ NODE_ENV: 'test' }), 'test');
  });

  it('refuses Cloud Run when ENVIRONMENT is unset', () => {
    assert.equal(isCloudRunMissingEnvironment({ K_SERVICE: 'ais-dev-abc' }), true);
    assert.equal(isCloudRunMissingEnvironment({ K_SERVICE: 'marketmoverstimeline' }), true);
    assert.equal(
      isCloudRunMissingEnvironment({ K_SERVICE: 'marketmoverstimeline', ENVIRONMENT: '  ' }),
      true
    );
    assert.equal(
      isCloudRunMissingEnvironment({ K_SERVICE: 'marketmoverstimeline', ENVIRONMENT: 'prod' }),
      false
    );
    assert.equal(isCloudRunMissingEnvironment({ ENVIRONMENT: 'prod' }), false);
    assert.throws(
      () => resolveAppEnvironment({ K_SERVICE: 'ais-dev-abc' }),
      (err: unknown) => err instanceof Error && err.message === CLOUD_RUN_ENVIRONMENT_REQUIRED
    );
    assert.throws(
      () => resolveAppEnvironment({ K_SERVICE: 'marketmoverstimeline' }),
      /K_SERVICE is set and ENVIRONMENT is unset/
    );
    assert.equal(
      resolveAppEnvironment({ K_SERVICE: 'ais-dev-abc', ENVIRONMENT: 'dev' }),
      'dev'
    );
    assert.equal(
      resolveAppEnvironment({ K_SERVICE: 'marketmoverstimeline', ENVIRONMENT: 'prod' }),
      'prod'
    );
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
    assert.throws(
      () => isProductionEnvironment({ K_SERVICE: 'marketmoverstimeline' }),
      /ENVIRONMENT is unset/
    );
  });

  it('exits non-zero and logs a clear error when the server starts on Cloud Run without ENVIRONMENT', async () => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, K_SERVICE: 'marketmoverstimeline', PORT: '0' };
    delete childEnv.ENVIRONMENT;
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: repoRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('server did not exit after Cloud Run ENVIRONMENT refusal'));
      }, 15_000);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('exit', (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    assert.equal(code, 1);
    assert.match(output, /Cloud Run requires ENVIRONMENT to be set/);
    assert.match(output, /K_SERVICE is set and ENVIRONMENT is unset/);
    assert.doesNotMatch(output, /listening on/i);
  });
});
