/**
 * V3 reset-and-rebuild (`server/v3-reset-rebuild.ts`)
 *
 * Wipes a local DuckDB file (or in-memory database), recreates `db/schema-v3.sql`,
 * loads the seven sheet tabs with the #90 loader, restores `price_bars` and
 * `pending_submissions`, then runs the loader's post-load checks (#91, D13, D14).
 *
 * MotherDuck (`md:…`) is refused unless `--i-really-mean-prod` is passed.
 * The token is read only from `MOTHERDUCK_TOKEN` and is never printed.
 * Plain DuckDB has no DROP DATABASE; the MotherDuck path switches away,
 * drops and recreates the named database, then rebuilds.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance, listValue, type DuckDBConnection } from '@duckdb/node-api';
import { PRICE_BARS_DDL, redactSecrets } from './duckdb-store.js';
import { parseCSV } from './v2-sheet-importer.js';
import {
  applyV3Schema,
  cascadeHardDelete,
  loadV3Sheet,
  SYSTEM_IMPORT_ACTOR_ID,
  V3_TAB_NAMES,
  validateLoadedV3Database,
  type V3LoadError,
  type V3SqlConnection,
  type V3TabName,
} from './v3-sheet-loader.js';

export const DEFAULT_RESET_DB = ':memory:';
export const PROD_MOTHERDUCK_DB = 'market-movers-db';
export const RESET_SCRATCH_DB = 'mmt_reset_scratch';

export const V3_RESET_TABLES = [
  'actors',
  'movers',
  'event_groups',
  'price_move',
  'sources',
  'verified',
  'edges',
  'pending_submissions',
] as const;

const PENDING_COLUMNS = [
  'id',
  'submitter_id',
  'submitted_at',
  'status',
  'reviewed_by',
  'reviewed_at',
  'rejection_reason',
  'short_text',
  'long_text',
  'type',
  'start_at',
  'source_urls',
  'submitter_email',
  'submitter_name',
  'submitter_category',
  'submission_kind',
  'payload_json',
  'staging',
  'staging_note',
  'created_by',
  'updated_by',
  'verified_by',
  'created_at',
  'updated_at',
  'verified_at',
] as const;

export class ResetRebuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResetRebuildError';
  }
}

export interface ResetCliOptions {
  db: string;
  dir?: string;
  sheetId?: string;
  pendingCsv?: string;
  noPriceBars: boolean;
  dryRun: boolean;
  iReallyMeanProd: boolean;
}

export interface ResetTableCounts {
  actors: number;
  movers: number;
  event_groups: number;
  price_move: number;
  sources: number;
  verified: number;
  edges: number;
  pending_submissions: number;
  price_bars: number | null;
}

export interface ResetRebuildSummary {
  success: boolean;
  dryRun: boolean;
  target: string;
  errors: string[];
  counts: ResetTableCounts;
  restoredPriceBars: number;
  restoredPending: number;
}

export interface ResetSqlConnection {
  run(sql: string, values?: unknown[], types?: unknown[]): Promise<unknown>;
  runAndReadAll(sql: string, values?: unknown[], types?: unknown[]): Promise<{ getRowObjectsJS(): Record<string, unknown>[] }>;
}

export interface OpenedResetDb {
  conn: ResetSqlConnection;
  close(): void;
}

export interface ResetRebuildDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  loadedAt?: Date;
  log?: (line: string) => void;
  openLocal?: (target: string) => Promise<OpenedResetDb>;
  openMotherDuck?: (database: string, token: string) => Promise<OpenedResetDb>;
}

interface BackupSnapshot {
  priceBars: Record<string, unknown>[];
  pending: Record<string, unknown>[];
}

const EMPTY_COUNTS: ResetTableCounts = {
  actors: 0,
  movers: 0,
  event_groups: 0,
  price_move: 0,
  sources: 0,
  verified: 0,
  edges: 0,
  pending_submissions: 0,
  price_bars: null,
};

export function isMotherDuckTarget(db: string): boolean {
  return db.trim().toLowerCase().startsWith('md:');
}

export function motherDuckDatabaseName(db: string): string {
  const name = db.trim().replace(/^md:/i, '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new ResetRebuildError('MotherDuck database name must be letters, digits, "-" or "_"');
  }
  return name;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function redactResetError(err: unknown, token?: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSecrets(raw, token ? [token] : []);
}

export function parseResetCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): ResetCliOptions {
  let db = DEFAULT_RESET_DB;
  let dir: string | undefined;
  let sheetId = env.V2_SHEET_ID?.trim() || undefined;
  let pendingCsv: string | undefined;
  let noPriceBars = false;
  let dryRun = false;
  let iReallyMeanProd = false;
  let sheetFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--no-price-bars') {
      noPriceBars = true;
      continue;
    }
    if (arg === '--i-really-mean-prod') {
      iReallyMeanProd = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      throw new ResetRebuildError(resetUsageText());
    }
    const dbEq = readFlag(arg, '--db');
    if (dbEq.kind !== 'absent') {
      const raw = dbEq.kind === 'inline' ? dbEq.value : argv[++i];
      db = requireValue(raw, '--db');
      continue;
    }
    const dirEq = readFlag(arg, '--dir');
    if (dirEq.kind !== 'absent') {
      const raw = dirEq.kind === 'inline' ? dirEq.value : argv[++i];
      dir = requireValue(raw, '--dir');
      continue;
    }
    const sheetEq = readFlag(arg, '--sheet-id');
    if (sheetEq.kind !== 'absent') {
      sheetFlag = true;
      const raw = sheetEq.kind === 'inline' ? sheetEq.value : argv[++i];
      sheetId = requireValue(raw, '--sheet-id');
      continue;
    }
    const pendingEq = readFlag(arg, '--pending-csv');
    if (pendingEq.kind !== 'absent') {
      const raw = pendingEq.kind === 'inline' ? pendingEq.value : argv[++i];
      pendingCsv = requireValue(raw, '--pending-csv');
      continue;
    }
    throw new ResetRebuildError(`Unknown argument: ${arg}\n${resetUsageText()}`);
  }

  if (dir && sheetFlag) {
    throw new ResetRebuildError('Use either --sheet-id or --dir, not both');
  }
  if (!dir && !sheetId) {
    throw new ResetRebuildError('Provide --dir or --sheet-id, or set V2_SHEET_ID');
  }
  return { db, dir, sheetId: dir ? undefined : sheetId, pendingCsv, noPriceBars, dryRun, iReallyMeanProd };
}

export function resetUsageText(): string {
  return [
    'Usage: npm run reset:v3 -- --dir <folder> [--db PATH|:memory:|md:NAME]',
    '       npm run reset:v3 -- --sheet-id <id> [--db PATH|:memory:|md:NAME]',
    'Flags: --pending-csv FILE  --no-price-bars  --dry-run  --i-really-mean-prod',
    'Default --db is :memory:. MotherDuck targets require --i-really-mean-prod.',
  ].join('\n');
}

export function readV3TabDirectory(dir: string): Partial<Record<V3TabName, string>> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new ResetRebuildError(`Directory not found: ${dir}`);
  }
  const tabs: Partial<Record<V3TabName, string>> = {};
  for (const tab of V3_TAB_NAMES) {
    const file = path.join(abs, `${tab}.csv`);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      tabs[tab] = fs.readFileSync(file, 'utf8');
    }
  }
  if (Object.keys(tabs).length === 0) {
    throw new ResetRebuildError(`No v3 tab CSVs found in ${dir}`);
  }
  return tabs;
}

export function assertResetTargetAllowed(db: string, iReallyMeanProd: boolean): void {
  if (isMotherDuckTarget(db) && !iReallyMeanProd) {
    throw new ResetRebuildError(
      `refusing MotherDuck target ${db}: pass --i-really-mean-prod to allow it`
    );
  }
}

export function readMotherDuckToken(env: NodeJS.ProcessEnv): string {
  const token = env.MOTHERDUCK_TOKEN?.trim() ?? '';
  if (!token) throw new ResetRebuildError('MOTHERDUCK_TOKEN is not set');
  return token;
}

function wrapConnection(conn: DuckDBConnection): ResetSqlConnection {
  return {
    run: (sql, values, types) => conn.run(sql, values as never, types as never),
    runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
  };
}

async function defaultOpenLocal(target: string): Promise<OpenedResetDb> {
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  }
  const instance = await DuckDBInstance.create(target);
  const conn = await instance.connect();
  await conn.run("SET TimeZone='UTC'");
  return {
    conn: wrapConnection(conn),
    close() {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

async function defaultOpenMotherDuck(database: string, token: string): Promise<OpenedResetDb> {
  const instance = await DuckDBInstance.create(`md:${database}`, { motherduck_token: token });
  const conn = await instance.connect();
  await conn.run("SET TimeZone='UTC'");
  return {
    conn: wrapConnection(conn),
    close() {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

async function rows(conn: ResetSqlConnection, sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> {
  const result = await conn.runAndReadAll(sql, values);
  return result.getRowObjectsJS();
}

async function tableExists(conn: ResetSqlConnection, table: string): Promise<boolean> {
  const found = await rows(
    conn,
    `SELECT 1 AS ok FROM information_schema.tables
     WHERE table_schema = 'main' AND table_name = $1`,
    [table]
  );
  return found.length > 0;
}

async function backupPreservedTables(conn: ResetSqlConnection): Promise<BackupSnapshot> {
  const priceBars = (await tableExists(conn, 'price_bars'))
    ? await rows(conn, 'SELECT ticker, "interval", ts_ms, close, source, fetched_at FROM price_bars')
    : [];
  const pending = (await tableExists(conn, 'pending_submissions'))
    ? await rows(conn, 'SELECT * FROM pending_submissions')
    : [];
  return { priceBars, pending };
}

function asIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  return text === '' ? null : text;
}

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function asStringList(value: unknown): string[] | null {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean);
    return items.length > 0 ? items : null;
  }
  if (typeof value === 'object' && value !== null && 'items' in value) {
    return asStringList((value as { items: unknown }).items);
  }
  const text = String(value).trim();
  if (!text) return null;
  if (text.startsWith('[')) {
    try {
      return asStringList(JSON.parse(text) as unknown);
    } catch {
      // Fall through to comma-separated parsing.
    }
  }
  const items = text.split(',').map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : null;
}

async function restorePriceBars(conn: ResetSqlConnection, bars: Record<string, unknown>[]): Promise<number> {
  await conn.run(PRICE_BARS_DDL);
  for (const bar of bars) {
    await conn.run(
      `INSERT INTO price_bars (ticker, "interval", ts_ms, close, source, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        String(bar.ticker ?? ''),
        String(bar.interval ?? ''),
        Number(bar.ts_ms ?? 0),
        Number(bar.close ?? 0),
        String(bar.source ?? ''),
        Number(bar.fetched_at ?? 0),
      ]
    );
  }
  return bars.length;
}

function pendingValue(row: Record<string, unknown>, column: string): unknown {
  if (column === 'created_by') {
    return asString(row.created_by) ?? SYSTEM_IMPORT_ACTOR_ID;
  }
  if (column === 'source_urls') return asStringList(row.source_urls);
  if (column === 'submitted_at' || column === 'created_at' || column === 'start_at') {
    return asIso(row[column]) ?? new Date().toISOString();
  }
  if (column === 'reviewed_at' || column === 'updated_at' || column === 'verified_at') {
    return asIso(row[column]);
  }
  if (column === 'status') return asString(row.status) ?? 'pending';
  return asString(row[column]) ?? (column === 'id' || column === 'submitter_id' || column === 'short_text' || column === 'long_text' || column === 'type' ? '' : null);
}

async function restorePendingSubmissions(
  conn: ResetSqlConnection,
  pending: Record<string, unknown>[]
): Promise<number> {
  for (const row of pending) {
    const values = PENDING_COLUMNS.map((column) => {
      const value = pendingValue(row, column);
      return column === 'source_urls' && Array.isArray(value) ? listValue(value) : value;
    });
    const placeholders = PENDING_COLUMNS.map((_, index) => `$${index + 1}`).join(', ');
    await conn.run(
      `INSERT INTO pending_submissions (${PENDING_COLUMNS.map(quoteIdent).join(', ')})
       VALUES (${placeholders})`,
      values
    );
  }
  return pending.length;
}

function readPendingCsv(file: string): Record<string, unknown>[] {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new ResetRebuildError(`Pending CSV not found: ${file}`);
  }
  return parseCSV(fs.readFileSync(abs, 'utf8'));
}

async function readResetCounts(conn: ResetSqlConnection, includePriceBars: boolean): Promise<ResetTableCounts> {
  const counts = { ...EMPTY_COUNTS };
  for (const table of V3_RESET_TABLES) {
    if (!(await tableExists(conn, table))) continue;
    const result = await rows(conn, `SELECT count(*) AS n FROM ${quoteIdent(table)}`);
    counts[table] = Number(result[0]?.n ?? 0);
  }
  if (includePriceBars && (await tableExists(conn, 'price_bars'))) {
    const result = await rows(conn, 'SELECT count(*) AS n FROM price_bars');
    counts.price_bars = Number(result[0]?.n ?? 0);
  } else if (!includePriceBars) {
    counts.price_bars = null;
  } else {
    counts.price_bars = 0;
  }
  return counts;
}

export async function validateResetDatabase(
  conn: ResetSqlConnection,
  options?: { requirePriceBars?: boolean }
): Promise<string[]> {
  const errors: string[] = [];
  const existing = new Set(
    (await rows(
      conn,
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'`
    )).map((row) => String(row.table_name))
  );
  for (const table of V3_RESET_TABLES) {
    if (!existing.has(table)) errors.push(`missing table ${table}`);
  }
  if (options?.requirePriceBars && !existing.has('price_bars')) {
    errors.push('missing table price_bars');
  }

  const fks = await rows(
    conn,
    `SELECT table_name, constraint_text FROM duckdb_constraints()
     WHERE constraint_type = 'FOREIGN KEY'`
  );
  if (fks.length > 0) {
    errors.push(
      `${fks.length} foreign key(s) found; v3 must have none: ` +
        fks.map((row) => `${String(row.table_name)}: ${String(row.constraint_text)}`).join('; ')
    );
  }

  if (V3_RESET_TABLES.every((table) => existing.has(table))) {
    const loaderErrors = await validateLoadedV3Database(conn as V3SqlConnection);
    for (const error of loaderErrors) {
      errors.push(formatLoadError(error));
    }
    for (const column of ['created_by', 'updated_by', 'verified_by'] as const) {
      const missing = await rows(
        conn,
        `SELECT DISTINCT ${quoteIdent(column)} AS id FROM pending_submissions
         WHERE ${quoteIdent(column)} IS NOT NULL
           AND ${quoteIdent(column)} NOT IN (SELECT id FROM actors)`
      );
      if (missing.length > 0) {
        errors.push(
          `pending_submissions.${column}: unknown actor ids ${missing.map((row) => String(row.id)).join(', ')}`
        );
      }
    }
  }
  return errors;
}

function formatLoadError(error: V3LoadError): string {
  const field = error.field ? ` ${error.field}` : '';
  return `${error.tab} row ${error.row}${field}: ${error.message}`;
}

export async function dropAndRecreateMotherDuckDatabase(
  conn: ResetSqlConnection,
  database: string
): Promise<void> {
  const quoted = quoteIdent(database);
  await conn.run(`ATTACH ':memory:' AS ${quoteIdent(RESET_SCRATCH_DB)}`);
  await conn.run(`USE ${quoteIdent(RESET_SCRATCH_DB)}`);
  await conn.run(`DROP DATABASE IF EXISTS ${quoted}`);
  await conn.run(`CREATE DATABASE ${quoted}`);
  await conn.run(`USE ${quoted}`);
}

function deleteLocalDatabaseFiles(dbPath: string): void {
  for (const suffix of ['', '.wal', '.tmp']) {
    const file = dbPath + suffix;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

async function loadTabs(
  conn: ResetSqlConnection,
  options: ResetCliOptions,
  deps: ResetRebuildDeps
): Promise<{ success: boolean; errors: string[]; counts: ResetTableCounts }> {
  const input = options.dir
    ? { tabs: readV3TabDirectory(options.dir), dryRun: options.dryRun, loadedAt: deps.loadedAt, fetchImpl: deps.fetchImpl }
    : { sheetId: options.sheetId, dryRun: options.dryRun, loadedAt: deps.loadedAt, fetchImpl: deps.fetchImpl };
  const summary = await loadV3Sheet(conn as DuckDBConnection, input);
  return {
    success: summary.success,
    errors: summary.errors.map(formatLoadError),
    counts: {
      ...EMPTY_COUNTS,
      actors: summary.counts.actors,
      movers: summary.counts.movers,
      event_groups: summary.counts.event_groups,
      price_move: summary.counts.price_move,
      sources: summary.counts.sources,
      verified: summary.counts.verified,
      edges: summary.counts.edges,
    },
  };
}

async function rebuildOnConnection(
  conn: ResetSqlConnection,
  options: ResetCliOptions,
  backup: BackupSnapshot,
  deps: ResetRebuildDeps
): Promise<ResetRebuildSummary> {
  const log = deps.log ?? (() => undefined);
  if (options.dryRun) {
    const loaded = await loadTabs(conn, options, deps);
    return {
      success: loaded.success,
      dryRun: true,
      target: options.db,
      errors: loaded.errors,
      counts: {
        ...loaded.counts,
        pending_submissions: options.pendingCsv ? readPendingCsv(options.pendingCsv).length : backup.pending.length,
        price_bars: options.noPriceBars ? null : backup.priceBars.length,
      },
      restoredPriceBars: 0,
      restoredPending: 0,
    };
  }

  await applyV3Schema(conn as DuckDBConnection);
  const loaded = await loadTabs(conn, options, deps);
  if (!loaded.success) {
    return {
      success: false,
      dryRun: false,
      target: options.db,
      errors: loaded.errors,
      counts: EMPTY_COUNTS,
      restoredPriceBars: 0,
      restoredPending: 0,
    };
  }

  let restoredPriceBars = 0;
  if (!options.noPriceBars) {
    restoredPriceBars = await restorePriceBars(conn, backup.priceBars);
    log(`  restored price_bars: ${restoredPriceBars}`);
  }

  const pendingRows = options.pendingCsv ? readPendingCsv(options.pendingCsv) : backup.pending;
  const restoredPending = await restorePendingSubmissions(conn, pendingRows);
  log(`  restored pending_submissions: ${restoredPending}`);

  const errors = await validateResetDatabase(conn, { requirePriceBars: !options.noPriceBars });
  const counts = await readResetCounts(conn, !options.noPriceBars);
  return {
    success: errors.length === 0,
    dryRun: false,
    target: options.db,
    errors,
    counts,
    restoredPriceBars,
    restoredPending,
  };
}

async function backupFromLocalFile(
  dbPath: string,
  openLocal: (target: string) => Promise<OpenedResetDb>
): Promise<BackupSnapshot> {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return { priceBars: [], pending: [] };
  }
  const opened = await openLocal(dbPath);
  try {
    return await backupPreservedTables(opened.conn);
  } finally {
    opened.close();
  }
}

export async function runResetRebuild(
  options: ResetCliOptions,
  deps: ResetRebuildDeps = {}
): Promise<ResetRebuildSummary> {
  const env = deps.env ?? process.env;
  const openLocal = deps.openLocal ?? defaultOpenLocal;
  const openMotherDuck = deps.openMotherDuck ?? defaultOpenMotherDuck;
  assertResetTargetAllowed(options.db, options.iReallyMeanProd);

  if (isMotherDuckTarget(options.db)) {
    const database = motherDuckDatabaseName(options.db);
    const token = readMotherDuckToken(env);
    const opened = await openMotherDuck(database, token);
    try {
      const backup = await backupPreservedTables(opened.conn);
      if (!options.dryRun) {
        await dropAndRecreateMotherDuckDatabase(opened.conn, database);
      }
      return await rebuildOnConnection(opened.conn, options, backup, deps);
    } catch (err) {
      throw new ResetRebuildError(redactResetError(err, token));
    } finally {
      opened.close();
    }
  }

  const backup = await backupFromLocalFile(options.db, openLocal);
  if (options.dryRun) {
    const opened = await openLocal(':memory:');
    try {
      return await rebuildOnConnection(opened.conn, options, backup, deps);
    } catch (err) {
      throw new ResetRebuildError(redactResetError(err));
    } finally {
      opened.close();
    }
  }
  if (options.db !== ':memory:') {
    deleteLocalDatabaseFiles(path.resolve(options.db));
  }
  const opened = await openLocal(options.db);
  try {
    return await rebuildOnConnection(opened.conn, options, backup, deps);
  } catch (err) {
    throw new ResetRebuildError(redactResetError(err));
  } finally {
    opened.close();
  }
}

export function formatResetSummary(summary: ResetRebuildSummary): string {
  const headline = summary.success
    ? summary.dryRun
      ? 'V3 reset dry-run succeeded (no rows written).'
      : 'V3 reset-and-rebuild succeeded.'
    : 'V3 reset-and-rebuild failed.';
  const lines = [headline, `  target: ${summary.target}`];
  for (const [table, count] of Object.entries(summary.counts)) {
    if (count === null) continue;
    lines.push(`  ${table}: ${count}`);
  }
  if (!summary.dryRun) {
    lines.push(`  restored price_bars: ${summary.restoredPriceBars}`);
    lines.push(`  restored pending_submissions: ${summary.restoredPending}`);
  }
  for (const error of summary.errors) {
    lines.push(`  error ${error}`);
  }
  return lines.join('\n');
}

export async function runResetCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: ResetRebuildDeps = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const options = parseResetCliArgs(argv, env);
    const summary = await runResetRebuild(options, { ...deps, env });
    return {
      code: summary.success ? 0 : 1,
      stdout: formatResetSummary(summary),
      stderr: '',
    };
  } catch (err) {
    const token = env.MOTHERDUCK_TOKEN;
    return { code: 1, stdout: '', stderr: redactResetError(err, token) };
  }
}

/** Hard-delete a node and the edges that touch it (D14), then re-check the database. */
export async function hardDeleteWithCascade(
  conn: V3SqlConnection,
  nodeType: Parameters<typeof cascadeHardDelete>[1],
  nodeId: string
): Promise<string[]> {
  await cascadeHardDelete(conn, nodeType, nodeId);
  return validateResetDatabase({
    run: (sql, values, types) => conn.run(sql, values as never, types as never),
    runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
  });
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
  if (!trimmed) throw new ResetRebuildError(`${name} requires a value`);
  return trimmed;
}
