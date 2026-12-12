import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { isValidApiKey, loadServerConfig, resolveRuntimeApiKey } from '../server/config.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-config-'));
const envFile = path.join(tempDir, 'app.env');
const devJson = path.join(tempDir, 'dev.env.json');
const savedEnv = {
  MODEL_API_KEY: process.env.MODEL_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  API_KEY: process.env.API_KEY,
  PORT: process.env.PORT,
  HOST: process.env.HOST,
  MODEL_NAME: process.env.MODEL_NAME,
  AGENT_MODEL: process.env.AGENT_MODEL,
  AGENT_ID: process.env.AGENT_ID,
  NODE_ENV: process.env.NODE_ENV,
  K_SERVICE: process.env.K_SERVICE,
};

function restoreEnv(): void {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('API key validation', () => {
  it('rejects placeholders and short values', () => {
    for (const bad of [null, 1, '', '   ', 'short', 'TODO', 'undefined', '  YOUR_API_KEY  ', 'null', 'MY_GEMINI_API_KEY']) {
      assert.equal(isValidApiKey(bad), false);
    }
    assert.equal(isValidApiKey('abcdefghij'), true);
    assert.equal(isValidApiKey('  abcdefghij  '), true);
  });

  it('reads the first valid key and ignores placeholders', () => {
    const key = resolveRuntimeApiKey({
      MODEL_API_KEY: 'TODO',
      GEMINI_API_KEY: 'short',
      API_KEY: 'abcdefghij',
    });
    assert.equal(key, 'abcdefghij');
  });
});

describe('loadServerConfig', () => {
  after(() => {
    restoreEnv();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('falls back when the port is unusable and binds production listeners openly', () => {
    process.env.PORT = 'nope';
    process.env.HOST = '';
    process.env.NODE_ENV = 'production';
    delete process.env.K_SERVICE;
    const config = loadServerConfig({ envFile: path.join(tempDir, 'missing.env') });
    assert.equal(config.port, 4174);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.modelName.length > 0, true);
    assert.equal(config.hasApiKey, config.apiKey !== null);
  });

  it('prefers a quoted .env model name over the built-in default', () => {
    delete process.env.MODEL_NAME;
    delete process.env.AGENT_MODEL;
    delete process.env.AGENT_ID;
    fs.writeFileSync(
      envFile,
      ['# comment', 'NOT_AN_ASSIGNMENT', 'MODEL_NAME="from-dotenv-file"', "AGENT_ID='agent-from-file'", ''].join('\n')
    );
    const config = loadServerConfig({ envFile });
    assert.equal(config.modelName, 'from-dotenv-file');
    assert.equal(config.agentId, 'agent-from-file');
  });

  it('accepts a dev JSON key only after environment placeholders are rejected', () => {
    delete process.env.MODEL_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.API_KEY;
    fs.writeFileSync(devJson, '{');
    assert.equal(resolveRuntimeApiKey({}, { devEnvJson: devJson }), null);
    fs.writeFileSync(devJson, JSON.stringify({ API_KEY: 'TODO', GEMINI_API_KEY: 'json-key-value' }));
    assert.equal(resolveRuntimeApiKey({ MODEL_API_KEY: 'PLACEHOLDER_API_KEY' }, { devEnvJson: devJson }), 'json-key-value');
  });
});
