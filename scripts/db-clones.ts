/**
 * List and safely prune timestamped MotherDuck dev/test clones (#193).
 *
 *   npm run db:clones -- [--source <db>]
 *   npm run db:clones -- --prune --keep <N> [--dry-run]
 *   npm run db:clones -- --prune --older-than <days> [--dry-run]
 *
 * Safety invariants:
 * - `--prune` ALWAYS requires an explicit `--keep <N>` or `--older-than <days>` rule.
 * - Production (`market-movers-db`), `*_backup_*`, and unrelated databases are never touched.
 * - `MOTHERDUCK_TOKEN` is read from env (or `.env`) and is never printed.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeError } from '../server/duckdb-store.js';
import {
  PROD_MOTHERDUCK_DB,
  listMotherDuckClones,
  pruneMotherDuckClones,
  type CloneOperationDeps,
} from '../server/motherduck-clones.js';
import { resolveMotherDuckToken } from './db-clone.js';

const scriptPath = fileURLToPath(import.meta.url);

export interface DbClonesCliOptions {
  sourceDb: string;
  prune: boolean;
  keep?: number;
  olderThanDays?: number;
  dryRun: boolean;
  help: boolean;
}

export interface DbClonesCliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function dbClonesUsageText(): string {
  return [
    'Usage:',
    '  npm run db:clones -- [--source <db>]',
    '  npm run db:clones -- --prune --keep <N> [--dry-run]',
    '  npm run db:clones -- --prune --older-than <days> [--dry-run]',
    '',
    'Lists timestamped MotherDuck clones (newest first) or prunes old clones.',
    'Pruning requires an explicit --keep <N> or --older-than <days> flag every time.',
    'Production ("market-movers-db") and backup databases are never deleted.',
    '',
    'Options:',
    '  --prune              Delete timestamped clones matching --keep / --older-than',
    '  --keep <N>           Keep the newest N timestamped clones (non-negative integer)',
    '  --older-than <days>  Delete timestamped clones older than <days> days',
    '  --dry-run            Preview which clones would be deleted without dropping them',
    '  --source <db>        Base database name prefix (default: market-movers-db)',
    '  -h, --help           Show this help text',
  ].join('\n');
}

function parseStrictNumber(raw: string, flag: string): number {
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n)) {
    throw new Error(`Invalid numeric value "${raw}" for ${flag}.`);
  }
  return n;
}

function takeValue(argv: readonly string[], index: number, flag: string): { value: string; next: number } {
  const val = argv[index + 1];
  if (!val || val.startsWith('-')) {
    throw new Error(`Missing value for ${flag}.\n${dbClonesUsageText()}`);
  }
  return { value: val, next: index + 1 };
}

export function parseDbClonesArgs(argv: readonly string[]): DbClonesCliOptions {
  let sourceDb = PROD_MOTHERDUCK_DB;
  let prune = false;
  let keep: number | undefined;
  let olderThanDays: number | undefined;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      return { sourceDb, prune: false, dryRun: false, help: true };
    }
    if (arg === '--prune') {
      prune = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--keep') {
      const taken = takeValue(argv, i, '--keep');
      keep = parseStrictNumber(taken.value, '--keep');
      i = taken.next;
      continue;
    }
    if (arg.startsWith('--keep=')) {
      keep = parseStrictNumber(arg.slice('--keep='.length), '--keep');
      continue;
    }
    if (arg === '--older-than') {
      const taken = takeValue(argv, i, '--older-than');
      olderThanDays = parseStrictNumber(taken.value, '--older-than');
      i = taken.next;
      continue;
    }
    if (arg.startsWith('--older-than=')) {
      olderThanDays = parseStrictNumber(arg.slice('--older-than='.length), '--older-than');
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
    throw new Error(`Unknown argument: ${arg}\n${dbClonesUsageText()}`);
  }

  return { sourceDb, prune, keep, olderThanDays, dryRun, help: false };
}

export async function dbClonesMain(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: CloneOperationDeps = {}
): Promise<DbClonesCliResult> {
  const token = resolveMotherDuckToken(env);
  const secrets = token ? [token] : [];
  try {
    const opts = parseDbClonesArgs(argv);
    if (opts.help) {
      return { code: 0, stdout: dbClonesUsageText(), stderr: '' };
    }

    if (!opts.prune) {
      const clones = await listMotherDuckClones(token, { sourceDb: opts.sourceDb }, deps);
      if (clones.length === 0) {
        return {
          code: 0,
          stdout: `No timestamped clones found for "${opts.sourceDb}". Run "npm run db:clone" to create one.`,
          stderr: '',
        };
      }
      const lines = [
        `Timestamped clones for "${opts.sourceDb}" (newest first, ${clones.length} total):`,
        ...clones.map(
          (c, idx) =>
            `  ${idx === 0 ? '*' : '-'} ${c.name}  (created ${new Date(c.createdAtMs).toISOString()}${c.tag ? `, tag=${c.tag}` : ''})`
        ),
      ];
      return { code: 0, stdout: lines.join('\n'), stderr: '' };
    }

    const plan = await pruneMotherDuckClones(
      {
        token,
        sourceDb: opts.sourceDb,
        keep: opts.keep,
        olderThanDays: opts.olderThanDays,
        dryRun: opts.dryRun,
      },
      deps
    );
    const lines = [
      plan.dryRun
        ? `db:clones --prune (dry-run — no databases dropped)`
        : `db:clones --prune complete`,
      `kept:   ${plan.kept.length}`,
      `${plan.dryRun ? 'would delete' : 'deleted'}: ${plan.toDelete.length}`,
    ];
    for (const c of plan.toDelete) {
      lines.push(`  - ${c.name}`);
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
  dbClonesMain(process.argv.slice(2), process.env)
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
