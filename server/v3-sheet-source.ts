/**
 * Shared v3 sheet source and operator-target helpers.
 *
 * `reset:v3` and `sync:v3` both read the seven public tabs from a CSV folder or
 * a Google Sheet id (`V2_SHEET_ID` / `--sheet-id`) and both refuse MotherDuck
 * unless `--i-really-mean-prod` is passed. Parsing and privacy checks stay in
 * `server/v3-sheet-loader.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './duckdb-store.js';
import { V3_TAB_NAMES, type V3TabName } from './v3-sheet-loader.js';

export class V3SheetSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'V3SheetSourceError';
  }
}

export function isMotherDuckTarget(db: string): boolean {
  const normalized = db.trim().toLowerCase();
  return normalized.startsWith('md:') || normalized.startsWith('motherduck:');
}

export function motherDuckDatabaseName(db: string): string {
  const name = db.trim().replace(/^(md:|motherduck:)/i, '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new V3SheetSourceError('MotherDuck database name must be letters, digits, "-" or "_"');
  }
  return name;
}

export function assertV3WriteTargetAllowed(db: string, iReallyMeanProd: boolean): void {
  if (isMotherDuckTarget(db) && !iReallyMeanProd) {
    throw new V3SheetSourceError(
      `refusing MotherDuck target ${db}: pass --i-really-mean-prod to allow it`
    );
  }
}

export function readMotherDuckToken(env: NodeJS.ProcessEnv): string {
  const token = env.MOTHERDUCK_TOKEN?.trim() ?? '';
  if (!token) throw new V3SheetSourceError('MOTHERDUCK_TOKEN is not set');
  return token;
}

export function redactV3OperatorError(err: unknown, token?: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSecrets(raw, token ? [token] : []);
}

export function readV3TabDirectory(dir: string): Partial<Record<V3TabName, string>> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new V3SheetSourceError(`Directory not found: ${dir}`);
  }
  const tabs: Partial<Record<V3TabName, string>> = {};
  for (const tab of V3_TAB_NAMES) {
    const file = path.join(abs, `${tab}.csv`);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      tabs[tab] = fs.readFileSync(file, 'utf8');
    }
  }
  if (Object.keys(tabs).length === 0) {
    throw new V3SheetSourceError(`No v3 tab CSVs found in ${dir}`);
  }
  return tabs;
}

export function readCliFlag(
  arg: string,
  name: string
): { kind: 'absent' } | { kind: 'space' } | { kind: 'inline'; value: string } {
  if (arg === name) return { kind: 'space' };
  const prefix = name + '=';
  if (arg.startsWith(prefix)) return { kind: 'inline', value: arg.slice(prefix.length) };
  return { kind: 'absent' };
}

export function requireCliValue(value: string | undefined, name: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw new V3SheetSourceError(`${name} requires a value`);
  return trimmed;
}

/**
 * Local and CI never open MotherDuck from a token alone (#135).
 * `--db` wins, then `DUCKDB_PATH`, otherwise `:memory:`.
 */
export function resolveOperatorDbPath(
  explicitDb: string | undefined,
  env: NodeJS.ProcessEnv
): string {
  if (explicitDb?.trim()) return explicitDb.trim();
  const duckdbPath = env.DUCKDB_PATH?.trim();
  if (duckdbPath) return duckdbPath;
  return ':memory:';
}
