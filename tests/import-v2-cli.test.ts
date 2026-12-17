import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DuckDbStore, type DuckDbStoreConfig } from '../server/duckdb-store.js';
import { V2SheetInputError } from '../server/v2-sheet-importer.js';
import {
  formatV2ImportSummary,
  parseImportCliArgs,
  readV2TabDirectory,
  runImportCli,
  runV2SheetImport,
} from '../scripts/import-v2-sheet.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};
const stores: DuckDbStore[] = [];

function track(store: DuckDbStore): DuckDbStore {
  stores.push(store);
  return store;
}
async function memoryStore(): Promise<DuckDbStore> {
  const store = track(new DuckDbStore(memoryConfig, { warn: () => undefined }));
  assert.equal(await store.ready(), true);
  return store;
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
});

const moverCsv = [
  'id,start_at,short_text,long_text,type,perceived_impact_pathway',
  'm1,2026-12-01T10:00:00Z,Headline,Public details,announcement,rates channel',
].join('\n');

describe('parseImportCliArgs', () => {
  it('defaults the sheet id from the environment and honors flags', () => {
    assert.deepEqual(parseImportCliArgs(['--dry-run'], { V2_SHEET_ID: '  abcdefghij  ' }), {
      sheetId: 'abcdefghij',
      dryRun: true,
    });
    assert.deepEqual(parseImportCliArgs(['--sheet-id', 'sheet_id_01'], { V2_SHEET_ID: 'abcdefghij' }), {
      sheetId: 'sheet_id_01',
      dryRun: false,
    });
    assert.deepEqual(parseImportCliArgs(['--sheet-id=sheet_id_02', '--dry-run'], {}), {
      sheetId: 'sheet_id_02',
      dryRun: true,
    });
    assert.deepEqual(parseImportCliArgs(['--dir', 'tabs'], { V2_SHEET_ID: 'abcdefghij' }), {
      dir: 'tabs',
      dryRun: false,
    });
    assert.deepEqual(parseImportCliArgs(['--dir=./inbox'], {}), { dir: './inbox', dryRun: false });
  });

  it('rejects missing, conflicting, and unknown arguments', () => {
    assert.throws(() => parseImportCliArgs([], {}), /V2_SHEET_ID/);
    assert.throws(() => parseImportCliArgs(['--sheet-id'], {}), /--sheet-id requires a value/);
    assert.throws(() => parseImportCliArgs(['--sheet-id='], {}), /--sheet-id requires a value/);
    assert.throws(() => parseImportCliArgs(['--dir'], {}), /--dir requires a value/);
    assert.throws(() => parseImportCliArgs(['--sheet-id', 'abcdefghij', '--dir', 'tabs'], {}), /not both/);
    assert.throws(() => parseImportCliArgs(['--nope'], {}), /Unknown argument/);
    assert.throws(() => parseImportCliArgs(['--help'], {}), V2SheetInputError);
  });
});

describe('directory import', () => {
  it('reads known tab files and ignores anything else', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-tabs-'));
    try {
      fs.writeFileSync(path.join(dir, 'movers.csv'), moverCsv);
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignore me');
      const tabs = readV2TabDirectory(dir);
      assert.deepEqual(Object.keys(tabs), ['movers']);
      assert.equal(tabs.movers, moverCsv);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('errors when the folder is missing or has no tab CSVs', () => {
    assert.throws(() => readV2TabDirectory(path.join(os.tmpdir(), 'mmt-missing-v2-dir')), /Directory not found/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-empty-'));
    try {
      fs.writeFileSync(path.join(dir, 'readme.txt'), 'no tabs');
      assert.throws(() => readV2TabDirectory(dir), /No v2 tab CSVs/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dry-run prints a summary and leaves the store empty, then a real run writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-cli-'));
    try {
      fs.writeFileSync(path.join(dir, 'movers.csv'), moverCsv);
      const store = await memoryStore();
      const dry = await runImportCli(['--dir', dir, '--dry-run'], {}, store);
      assert.equal(dry.code, 0);
      assert.match(dry.stdout, /dry-run succeeded/);
      assert.match(dry.stdout, /movers: 1/);
      assert.equal(await store.getTableCount('movers'), 0);

      const written = await runV2SheetImport({ dir, dryRun: false }, store);
      assert.equal(written.success, true);
      assert.equal(await store.getTableCount('movers'), 1);
      assert.match(formatV2ImportSummary(written, false), /V2 import succeeded/);
      assert.match(formatV2ImportSummary(written, false), /table movers: 1/);
      assert.match(formatV2ImportSummary(written, false), /table verified: 0/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits non-zero when a tab fails the privacy check and writes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-cli-privacy-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'movers.csv'),
        [
          'id,start_at,short_text,long_text,type',
          'm1,2026-12-01T10:00:00Z,Headline,personal watchlist update,announcement',
        ].join('\n')
      );
      const store = await memoryStore();
      const result = await runImportCli(['--dir', dir], {}, store);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /V2 import failed/);
      assert.match(result.stdout, /personal portfolio\/trading data/);
      assert.equal(await store.getTableCount('movers'), 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a missing directory without writing', async () => {
    const store = await memoryStore();
    const result = await runImportCli(['--dir', path.join(os.tmpdir(), 'mmt-no-such-v2-dir')], {}, store);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Directory not found/);
  });
});

describe('import:v2 process', () => {
  function runProcess(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test' };
    delete env.MOTHERDUCK_TOKEN;
    delete env.DUCKDB_PATH;
    delete env.V2_SHEET_ID;
    delete env.V2_IMPORT_ADMIN_TOKEN;
    return new Promise((resolve, reject) => {
      const child = spawn(path.join(repoRoot, 'node_modules/.bin/tsx'), ['scripts/import-v2-sheet.ts', ...args], {
        cwd: repoRoot,
        env,
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('CLI timed out\n' + stdout + '\n' + stderr));
      }, 20000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, stdout, stderr });
      });
    });
  }

  it('exits 0 after a dry-run and closes the store', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-v2-cli-proc-'));
    try {
      fs.writeFileSync(path.join(dir, 'movers.csv'), moverCsv);
      const result = await runProcess(['--dir', dir, '--dry-run']);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /dry-run succeeded/);
      assert.match(result.stdout, /movers: 1/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits non-zero when arguments are missing', async () => {
    const result = await runProcess([]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /V2_SHEET_ID/);
  });
});
