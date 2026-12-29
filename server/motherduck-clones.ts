/**
 * MotherDuck timestamped clone naming, discovery, cloning, and pruning (#193).
 *
 * Clones are named `<sourceDb>-YYYYMMDD-HHMMSS` (with an optional `-<tag>`
 * suffix, e.g. `market-movers-db-20261227-153500-dev`). Cloud-to-cloud clones
 * use MotherDuck's zero-copy `CREATE DATABASE ... FROM ...`. Local `.duckdb`
 * snapshots use DuckDB hybrid `ATTACH` + `COPY FROM DATABASE`.
 *
 * Production (`market-movers-db`) is never allowed as a clone destination or
 * prune target.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';

export const PROD_MOTHERDUCK_DB = 'market-movers-db';
const DB_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ParsedClone {
  name: string;
  timestamp: string;
  createdAtMs: number;
  tag: string | null;
}

export interface ClonePrunePolicy {
  keep?: number;
  olderThanDays?: number;
  nowMs?: number;
  sourceDb?: string;
}

export interface ClonePrunePlan {
  kept: ParsedClone[];
  toDelete: ParsedClone[];
}

export interface CloneSqlConnection {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<{ getRowObjectsJS(): Record<string, unknown>[] }>;
}

export interface OpenedMotherDuckAccount {
  conn: CloneSqlConnection;
  close(): void;
}

export interface CloneOperationDeps {
  openAccount?: (token: string) => Promise<OpenedMotherDuckAccount>;
  now?: () => Date;
}

export function quoteDuckDbIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function quoteSqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Format a UTC timestamp as `YYYYMMDD-HHMMSS`. */
export function formatCloneTimestamp(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(at.getUTCFullYear()) +
    pad(at.getUTCMonth() + 1) +
    pad(at.getUTCDate()) +
    '-' +
    pad(at.getUTCHours()) +
    pad(at.getUTCMinutes()) +
    pad(at.getUTCSeconds())
  );
}

/** Validate a MotherDuck database identifier. */
export function assertValidMotherDuckDbName(name: string, label = 'database name'): string {
  const cleaned = name.trim().replace(/^(md:|motherduck:)/i, '');
  if (!DB_NAME_PATTERN.test(cleaned)) {
    throw new Error(`Invalid ${label} "${name}". Use 1–64 letters, digits, "-" or "_".`);
  }
  return cleaned;
}

/** Build a timestamped clone name like `market-movers-db-20261227-153500-test`. */
export function buildCloneName(options?: {
  sourceDb?: string;
  tag?: string;
  at?: Date;
}): string {
  const sourceDb = assertValidMotherDuckDbName(
    options?.sourceDb ?? PROD_MOTHERDUCK_DB,
    'source database'
  );
  const stamp = formatCloneTimestamp(options?.at ?? new Date());
  const rawTag = options?.tag?.trim();
  if (!rawTag) {
    return `${sourceDb}-${stamp}`;
  }
  const normalizedTag = rawTag.toLowerCase();
  if (!TAG_PATTERN.test(normalizedTag)) {
    throw new Error(
      `Invalid clone tag "${rawTag}". Use 1–24 letters, digits, "-" or "_" starting with a letter or digit.`
    );
  }
  const full = `${sourceDb}-${stamp}-${normalizedTag}`;
  return assertValidMotherDuckDbName(full, 'clone database name');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a timestamped clone name (`<sourceDb>-YYYYMMDD-HHMMSS[-<tag>]`).
 * Returns `null` for prod (`market-movers-db`), `*_backup_*`, and unrelated DBs.
 */
export function parseTimestampedClone(
  name: string,
  sourceDb: string = PROD_MOTHERDUCK_DB
): ParsedClone | null {
  const trimmed = name.trim();
  const pattern = new RegExp(
    `^${escapeRegExp(sourceDb)}-(\\d{4})(\\d{2})(\\d{2})-(\\d{2})(\\d{2})(\\d{2})(?:-([a-z0-9][a-z0-9_-]{0,23}))?$`,
    'i'
  );
  const match = trimmed.match(pattern);
  if (!match) return null;
  const [, yyyy, mm, dd, hh, mi, ss, tag] = match;
  const year = Number(yyyy);
  const month = Number(mm);
  const day = Number(dd);
  const hour = Number(hh);
  const minute = Number(mi);
  const second = Number(ss);
  const createdAtMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(createdAtMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return {
    name: trimmed,
    timestamp: `${yyyy}${mm}${dd}-${hh}${mi}${ss}`,
    createdAtMs,
    tag: tag ? tag.toLowerCase() : null,
  };
}

/** Return timestamped clones sorted newest first. */
export function listTimestampedClonesFromNames(
  names: readonly string[],
  sourceDb: string = PROD_MOTHERDUCK_DB
): ParsedClone[] {
  const parsed: ParsedClone[] = [];
  for (const name of names) {
    const item = parseTimestampedClone(name, sourceDb);
    if (item) parsed.push(item);
  }
  parsed.sort((a, b) => b.createdAtMs - a.createdAtMs || b.name.localeCompare(a.name));
  return parsed;
}

/** Pick the newest timestamped clone, or `null` when none exists. */
export function pickLatestTimestampedClone(
  names: readonly string[],
  sourceDb: string = PROD_MOTHERDUCK_DB
): ParsedClone | null {
  return listTimestampedClonesFromNames(names, sourceDb)[0] ?? null;
}

/**
 * Compute which timestamped clones to prune.
 * Requires an explicit `keep` or `olderThanDays` rule every time so callers
 * never delete clones by accident.
 */
export function selectClonesToPrune(
  names: readonly string[],
  policy: ClonePrunePolicy
): ClonePrunePlan {
  const hasKeep = policy.keep !== undefined;
  const hasOlderThan = policy.olderThanDays !== undefined;
  if (!hasKeep && !hasOlderThan) {
    throw new Error('Pruning requires an explicit --keep <N> or --older-than <days> rule.');
  }
  if (hasKeep && (!Number.isInteger(policy.keep) || (policy.keep as number) < 0)) {
    throw new Error('--keep must be a non-negative integer.');
  }
  if (
    hasOlderThan &&
    (!Number.isFinite(policy.olderThanDays) || (policy.olderThanDays as number) <= 0)
  ) {
    throw new Error('--older-than must be a positive number of days.');
  }
  const clones = listTimestampedClonesFromNames(names, policy.sourceDb ?? PROD_MOTHERDUCK_DB);
  const nowMs = policy.nowMs ?? Date.now();
  const cutoffMs = hasOlderThan ? nowMs - (policy.olderThanDays as number) * DAY_MS : null;

  const kept: ParsedClone[] = [];
  const toDelete: ParsedClone[] = [];
  for (let i = 0; i < clones.length; i++) {
    const clone = clones[i]!;
    const exceedsKeep = hasKeep && i >= (policy.keep as number);
    const exceedsAge = cutoffMs !== null && clone.createdAtMs < cutoffMs;
    if (exceedsKeep || exceedsAge) {
      toDelete.push(clone);
    } else {
      kept.push(clone);
    }
  }
  return { kept, toDelete };
}

/** Extract database names from a DuckDB `SHOW DATABASES` result set. */
export function extractDatabaseNames(rows: readonly Record<string, unknown>[]): string[] {
  const names: string[] = [];
  for (const row of rows) {
    const candidate = row.database_name ?? row.name ?? Object.values(row)[0];
    if (typeof candidate === 'string' && candidate.trim()) {
      names.push(candidate.trim());
    }
  }
  return names;
}

export async function defaultOpenMotherDuckAccount(token: string): Promise<OpenedMotherDuckAccount> {
  const instance = await DuckDBInstance.create('md:', { motherduck_token: token });
  const conn = await instance.connect();
  return {
    conn: {
      run: (sql: string) => conn.run(sql),
      runAndReadAll: (sql: string) => conn.runAndReadAll(sql),
    },
    close() {
      try {
        conn.closeSync();
      } finally {
        instance.closeSync();
      }
    },
  };
}

export interface CloneMotherDuckOptions {
  token: string;
  sourceDb?: string;
  targetDb?: string;
  tag?: string;
  localFile?: string;
  dryRun?: boolean;
}

export interface CloneMotherDuckResult {
  mode: 'motherduck' | 'local-file';
  sourceDb: string;
  target: string;
  dryRun: boolean;
}

/**
 * Clone a MotherDuck database either to a new zero-copy timestamped MotherDuck DB
 * or to a local `.duckdb` file via DuckDB hybrid `ATTACH` + `COPY FROM DATABASE`.
 */
export async function cloneMotherDuckDatabase(
  options: CloneMotherDuckOptions,
  deps: CloneOperationDeps = {}
): Promise<CloneMotherDuckResult> {
  const token = options.token.trim();
  if (!token) {
    throw new Error('MOTHERDUCK_TOKEN is required to clone from MotherDuck.');
  }
  const sourceDb = assertValidMotherDuckDbName(
    options.sourceDb ?? PROD_MOTHERDUCK_DB,
    'source database'
  );
  const dryRun = Boolean(options.dryRun);
  const now = deps.now ?? (() => new Date());

  if (options.localFile?.trim()) {
    const localTarget = path.resolve(options.localFile.trim());
    if (dryRun) {
      return { mode: 'local-file', sourceDb, target: localTarget, dryRun: true };
    }
    const openAccount = deps.openAccount ?? defaultOpenMotherDuckAccount;
    const account = await openAccount(token);
    const tmpPath = `${localTarget}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(path.dirname(localTarget), { recursive: true });
    try {
      await account.conn.run(`ATTACH ${quoteSqlLiteral(tmpPath)} AS local_snapshot`);
      try {
        await account.conn.run(
          `COPY FROM DATABASE ${quoteDuckDbIdent(sourceDb)} TO local_snapshot`
        );
      } finally {
        await account.conn.run('DETACH local_snapshot').catch(() => undefined);
      }
      fs.renameSync(tmpPath, localTarget);
      return { mode: 'local-file', sourceDb, target: localTarget, dryRun: false };
    } catch (err) {
      fs.rmSync(tmpPath, { force: true });
      fs.rmSync(`${tmpPath}.wal`, { force: true });
      throw err;
    } finally {
      account.close();
    }
  }

  const targetDb = options.targetDb?.trim()
    ? assertValidMotherDuckDbName(options.targetDb, 'target database')
    : buildCloneName({ sourceDb, tag: options.tag, at: now() });

  if (targetDb === PROD_MOTHERDUCK_DB) {
    throw new Error(
      `Refusing to overwrite production database "${PROD_MOTHERDUCK_DB}" as a clone target.`
    );
  }
  if (dryRun) {
    return { mode: 'motherduck', sourceDb, target: targetDb, dryRun: true };
  }
  const openAccount = deps.openAccount ?? defaultOpenMotherDuckAccount;
  const account = await openAccount(token);
  try {
    await account.conn.run(
      `CREATE DATABASE ${quoteDuckDbIdent(targetDb)} FROM ${quoteDuckDbIdent(sourceDb)}`
    );
    return { mode: 'motherduck', sourceDb, target: targetDb, dryRun: false };
  } finally {
    account.close();
  }
}

export async function listMotherDuckClones(
  token: string,
  options?: { sourceDb?: string },
  deps: CloneOperationDeps = {}
): Promise<ParsedClone[]> {
  const cleanedToken = token.trim();
  if (!cleanedToken) {
    throw new Error('MOTHERDUCK_TOKEN is required to list MotherDuck clones.');
  }
  const openAccount = deps.openAccount ?? defaultOpenMotherDuckAccount;
  const account = await openAccount(cleanedToken);
  try {
    const result = await account.conn.runAndReadAll('SHOW DATABASES');
    const names = extractDatabaseNames(result.getRowObjectsJS());
    return listTimestampedClonesFromNames(names, options?.sourceDb ?? PROD_MOTHERDUCK_DB);
  } finally {
    account.close();
  }
}

export interface PruneMotherDuckClonesOptions extends ClonePrunePolicy {
  token: string;
  dryRun?: boolean;
}

export interface PruneMotherDuckClonesResult extends ClonePrunePlan {
  dryRun: boolean;
  deleted: string[];
}

export async function pruneMotherDuckClones(
  options: PruneMotherDuckClonesOptions,
  deps: CloneOperationDeps = {}
): Promise<PruneMotherDuckClonesResult> {
  const cleanedToken = options.token.trim();
  if (!cleanedToken) {
    throw new Error('MOTHERDUCK_TOKEN is required to prune MotherDuck clones.');
  }
  // Validate policy before opening a remote connection.
  selectClonesToPrune([], options);

  const openAccount = deps.openAccount ?? defaultOpenMotherDuckAccount;
  const account = await openAccount(cleanedToken);
  try {
    const result = await account.conn.runAndReadAll('SHOW DATABASES');
    const names = extractDatabaseNames(result.getRowObjectsJS());
    const plan = selectClonesToPrune(names, {
      ...options,
      nowMs: options.nowMs ?? (deps.now ? deps.now().getTime() : Date.now()),
    });
    const dryRun = Boolean(options.dryRun);
    const deleted: string[] = [];
    if (!dryRun) {
      for (const clone of plan.toDelete) {
        if (clone.name === PROD_MOTHERDUCK_DB) continue;
        await account.conn.run(`DROP DATABASE ${quoteDuckDbIdent(clone.name)}`);
        deleted.push(clone.name);
      }
    }
    return { ...plan, dryRun, deleted };
  } finally {
    account.close();
  }
}
