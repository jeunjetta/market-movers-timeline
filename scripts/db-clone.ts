/**
 * Clone the production MotherDuck database (`market-movers-db`) into a
 * timestamped MotherDuck dev/test clone or a local `.duckdb` snapshot (#193).
 *
 *   npm run db:clone -- [--tag <label>] [--to <local.duckdb | md:name>] [--source <db>] [--dry-run]
 *
 * Examples:
 *   npm run db:clone                          -> market-movers-db-YYYYMMDD-HHMMSS (zero-copy cloud clone)
 *   npm run db:clone -- --tag dev             -> market-movers-db-YYYYMMDD-HHMMSS-dev
 *   npm run db:clone -- --tag test            -> market-movers-db-YYYYMMDD-HHMMSS-test
 *   npm run db:clone -- --to ./data/dev.duckdb -> local DuckDB file via hybrid ATTACH + COPY FROM DATABASE
 *   npm run db:clone -- --dry-run             -> preview target without connecting
 *
 * Security invariant: `MOTHERDUCK_TOKEN` is read from env (or `.env`) and is never printed.
 * Production (`market-movers-db`) is never allowed as a clone destination.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeError } from '../server/duckdb-store.js';
import {
  PROD_MOTHERDUCK_DB,
  cloneMotherDuckDatabase,
  type CloneOperationDeps,
} from '../server/motherduck-clones.js';

const scriptPath = fileURLToPath(import.meta.url);

export interface DbCloneCliOptions {
  sourceDb: string;
  tag?: string;
  targetDb?: string;
  localFile?: string;
  dryRun: boolean;
  help: boolean;
}

export interface DbCloneCliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function dbCloneUsageText(): string {
  return [
    'Usage: npm run db:clone -- [--tag <label>] [--to <path.duckdb | md:name>] [--source <db>] [--dry-run]',
    '',
    'Clones MotherDuck production ("market-movers-db") into a timestamped cloud clone',
    '("market-movers-db-YYYYMMDD-HHMMSS[-<tag>]") or a local .duckdb file.',
    '',
    'Options:',
    '  --tag <label>     Optional suffix tag (e.g. dev, test, pr-193)',
    '  --to <target>     Local .duckdb file path OR explicit md:<db-name> target',
    '  --source <db>     Source MotherDuck database (default: market-movers-db)',
    '  --dry-run         Print the planned clone target without modifying anything',
    '  -h, --help        Show this help text',
    '',
    'Reads MOTHERDUCK_TOKEN from the environment (or local .env). Never prints the token.',
  ].join('\n');
}

function takeValue(argv: readonly string[], index: number, flag: string): { value: string; next: number } {
  const val = argv[index + 1];
  if (!val || val.startsWith('-')) {
    throw new Error(`Missing value for ${flag}.\n${dbCloneUsageText()}`);
  }
  return { value: val, next: index + 1 };
}

export function parseDbCloneArgs(argv: readonly string[]): DbCloneCliOptions {
  let sourceDb = PROD_MOTHERDUCK_DB;
  let tag: string | undefined;
  let targetDb: string | undefined;
  let localFile: string | undefined;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      return { sourceDb, dryRun: false, help: true };
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--tag') {
      const taken = takeValue(argv, i, '--tag');
      tag = taken.value;
      i = taken.next;
      continue;
    }
    if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
      continue;
    }
    if (arg === '--source') {
      const taken = takeValue(argv, i, '--source');
      sourceDb = taken.value;
      i = taken.next;
      continue;
    }
    if (arg.startsWith('--source=')) {
      sourceDb = arg.slice('--source='.length);
      continue;
    }
    if (arg === '--to') {
      const taken = takeValue(argv, i, '--to');
      const raw = taken.value.trim();
      if (/^(md:|motherduck:)/i.test(raw)) {
        targetDb = raw.replace(/^(md:|motherduck:)/i, '');
      } else {
        localFile = raw;
      }
      i = taken.next;
      continue;
    }
    if (arg.startsWith('--to=')) {
      const raw = arg.slice('--to='.length).trim();
      if (/^(md:|motherduck:)/i.test(raw)) {
        targetDb = raw.replace(/^(md:|motherduck:)/i, '');
      } else {
        localFile = raw;
      }
      continue;
    }
    throw new Error(`Unknown argument: ${arg}\n${dbCloneUsageText()}`);
  }

  return { sourceDb, tag, targetDb, localFile, dryRun, help: false };
}

/** Read MOTHERDUCK_TOKEN from `env`, falling back to a local `.env` file if present. */
export function resolveMotherDuckToken(env: NodeJS.ProcessEnv = process.env): string {
  const direct = env.MOTHERDUCK_TOKEN?.trim();
  if (direct) return direct;
  const dotEnvPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(dotEnvPath)) return '';
  try {
    const raw = fs.readFileSync(dotEnvPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      if (trimmed.slice(0, eq).trim() !== 'MOTHERDUCK_TOKEN') continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      return val.trim();
    }
  } catch {
    // Ignore unreadable .env file.
  }
  return '';
}

export async function dbCloneMain(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: CloneOperationDeps = {}
): Promise<DbCloneCliResult> {
  const token = resolveMotherDuckToken(env);
  const secrets = token ? [token] : [];
  try {
    const opts = parseDbCloneArgs(argv);
    if (opts.help) {
      return { code: 0, stdout: dbCloneUsageText(), stderr: '' };
    }
    const result = await cloneMotherDuckDatabase(
      {
        token,
        sourceDb: opts.sourceDb,
        tag: opts.tag,
        targetDb: opts.targetDb,
        localFile: opts.localFile,
        dryRun: opts.dryRun,
      },
      deps
    );
    const lines = [
      result.dryRun ? 'db:clone (dry-run — no changes made)' : 'db:clone complete',
      `mode:   ${result.mode}`,
      `source: ${result.sourceDb}`,
      `target: ${result.target}`,
    ];
    if (result.mode === 'motherduck') {
      lines.push(`env:    MOTHERDUCK_DB=${result.target}`);
    } else {
      lines.push(`env:    DUCKDB_PATH=${result.target}`);
    }
    return { code: 0, stdout: lines.join('\n'), stderr: '' };
  } catch (err) {
    return { code: 1, stdout: '', stderr: sanitizeError(err, secrets) };
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === scriptPath;
}

if (invokedDirectly()) {
  dbCloneMain(process.argv.slice(2), process.env)
    .then((res) => {
      if (res.stdout) console.log(res.stdout);
      if (res.stderr) console.error(res.stderr);
      process.exit(res.code);
    })
    .catch((err: unknown) => {
      const token = resolveMotherDuckToken(process.env);
      console.error(sanitizeError(err, token ? [token] : []));
      process.exit(1);
    });
}
