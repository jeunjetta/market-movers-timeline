/**
 * CLI for the v2 multi-tab sheet importer.
 *
 *   npm run import:v2 -- --sheet-id <id> [--dry-run]
 *   npm run import:v2 -- --dir <folder> [--dry-run]
 *
 * `--sheet-id` defaults to `V2_SHEET_ID`. `--dir` reads `<tab>.csv` files
 * (`movers.csv`, `verified.csv`, `price_move.csv`, `event_groups.csv`,
 * `actors.csv`, `links.csv`, `sources.csv`). `--dry-run` parses, checks
 * privacy, and validates foreign keys without writing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDefaultDuckDbStore, getDefaultDuckDbStore, type DuckDbStore } from '../server/duckdb-store.js';
import {
  importV2Sheet,
  V2_TAB_NAMES,
  V2SheetInputError,
  type V2ImportSummary,
  type V2TabName,
} from '../server/v2-sheet-importer.js';

const __filename = fileURLToPath(import.meta.url);

export interface ImportCliOptions {
  sheetId?: string;
  dir?: string;
  dryRun: boolean;
}

export function parseImportCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): ImportCliOptions {
  let sheetId = env.V2_SHEET_ID?.trim() || undefined;
  let dir: string | undefined;
  let dryRun = false;
  let sheetFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      throw new V2SheetInputError(usageText());
    }
    const sheetEq = readFlag(arg, '--sheet-id');
    if (sheetEq.kind !== 'absent') {
      sheetFlag = true;
      const raw = sheetEq.kind === 'inline' ? sheetEq.value : argv[++i];
      sheetId = requireValue(raw, '--sheet-id');
      continue;
    }
    const dirEq = readFlag(arg, '--dir');
    if (dirEq.kind !== 'absent') {
      const raw = dirEq.kind === 'inline' ? dirEq.value : argv[++i];
      dir = requireValue(raw, '--dir');
      continue;
    }
    throw new V2SheetInputError(`Unknown argument: ${arg}\n${usageText()}`);
  }

  if (dir && sheetFlag) {
    throw new V2SheetInputError('Use either --sheet-id or --dir, not both');
  }
  if (dir) {
    return { dir, dryRun };
  }
  if (!sheetId) {
    throw new V2SheetInputError('Provide --sheet-id or --dir, or set V2_SHEET_ID');
  }
  return { sheetId, dryRun };
}

function readFlag(
  arg: string,
  name: string
): { kind: 'absent' } | { kind: 'space' } | { kind: 'inline'; value: string } {
  if (arg === name) return { kind: 'space' };
  const prefix = name + '=';
  if (arg.startsWith(prefix)) return { kind: 'inline', value: arg.slice(prefix.length) };
  return { kind: 'absent' };
}

function requireValue(value: string | undefined, name: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw new V2SheetInputError(`${name} requires a value`);
  return trimmed;
}

function usageText(): string {
  return [
    'Usage: npm run import:v2 -- --sheet-id <id> [--dry-run]',
    '       npm run import:v2 -- --dir <folder> [--dry-run]',
    'Reads V2_SHEET_ID when --sheet-id is omitted.',
  ].join('\n');
}

export function readV2TabDirectory(dir: string): Partial<Record<V2TabName, string>> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new V2SheetInputError(`Directory not found: ${dir}`);
  }
  const tabs: Partial<Record<V2TabName, string>> = {};
  for (const tab of V2_TAB_NAMES) {
    const file = path.join(abs, `${tab}.csv`);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      tabs[tab] = fs.readFileSync(file, 'utf8');
    }
  }
  if (Object.keys(tabs).length === 0) {
    throw new V2SheetInputError(`No v2 tab CSVs found in ${dir}`);
  }
  return tabs;
}

export function formatV2ImportSummary(summary: V2ImportSummary, dryRun: boolean): string {
  const headline = summary.success
    ? dryRun
      ? 'V2 import dry-run succeeded (no rows written).'
      : 'V2 import succeeded.'
    : 'V2 import failed.';
  const lines = [headline];
  const prefix = !dryRun && summary.tableCounts ? 'table ' : '';
  for (const [tab, count] of Object.entries(summary.counts)) {
    lines.push(`  ${prefix}${tab}: ${count}`);
  }
  for (const err of summary.errors) {
    const field = err.field ? ` ${err.field}` : '';
    lines.push(`  error ${err.tab} row ${err.row}${field}: ${err.message}`);
  }
  return lines.join('\n');
}

export async function runV2SheetImport(
  options: ImportCliOptions,
  store: DuckDbStore,
  deps?: { fetchImpl?: typeof fetch }
): Promise<V2ImportSummary> {
  if (options.dir) {
    const tabs = readV2TabDirectory(options.dir);
    return importV2Sheet(store, { tabs, dryRun: options.dryRun, fetchImpl: deps?.fetchImpl });
  }
  if (!options.sheetId) {
    throw new V2SheetInputError('Provide --sheet-id or --dir, or set V2_SHEET_ID');
  }
  return importV2Sheet(store, {
    sheetId: options.sheetId,
    dryRun: options.dryRun,
    fetchImpl: deps?.fetchImpl,
  });
}

export async function runImportCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  store: DuckDbStore
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const options = parseImportCliArgs(argv, env);
    if (!(await store.ready())) {
      return { code: 1, stdout: '', stderr: 'DuckDB store unavailable' };
    }
    const summary = await runV2SheetImport(options, store);
    const stdout = formatV2ImportSummary(summary, options.dryRun);
    return { code: summary.success ? 0 : 1, stdout, stderr: '' };
  } catch (err) {
    const stderr = err instanceof Error ? err.message : String(err);
    return { code: 1, stdout: '', stderr };
  }
}

async function main(): Promise<number> {
  try {
    const options = parseImportCliArgs(process.argv.slice(2));
    const store = getDefaultDuckDbStore();
    if (!(await store.ready())) {
      console.error('DuckDB store unavailable');
      return 1;
    }
    const summary = await runV2SheetImport(options, store);
    console.log(formatV2ImportSummary(summary, options.dryRun));
    return summary.success ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await closeDefaultDuckDbStore();
  }
}

const invokedScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedScript === __filename) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
