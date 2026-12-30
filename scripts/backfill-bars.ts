/**
 * Stored backfill of closed daily BTC-USD candles into v3 `price_bars` (#136).
 *
 *   npm run backfill:bars -- [--dry-run] [--prod]
 *
 * Pulls 1d BTC-USD candles from the Coinbase Exchange public candles API from
 * 2026-09-01 UTC through the last completed UTC day. Inserts only rows whose
 * (ticker, interval, ts_ms) key is not already stored. Existing rows are not
 * updated or deleted. 1h bars, 6h bars, and other symbols are not written.
 *
 * Today's open daily candle is left out: a later run must be able to insert
 * the closed close, and this script never rewrites a row.
 *
 * `DUCKDB_PATH` takes precedence over `MOTHERDUCK_TOKEN`. A MotherDuck target
 * is refused unless `--prod` is passed. The token is read only from the
 * environment and is never printed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIGINT, DOUBLE, DuckDBInstance, LIST, VARCHAR, listValue } from '@duckdb/node-api';
import {
  PRICE_BARS_DDL,
  redactSecrets,
  resolveDuckDbConfig,
  sanitizeError,
  type ConnectionLike,
  type CreateInstance,
  type DuckDbStoreConfig,
  type InstanceLike,
} from '../server/duckdb-store.js';

export const BACKFILL_TICKER = 'BTC-USD';
export const BACKFILL_INTERVAL = '1d';
export const BACKFILL_SOURCE = 'coinbase';
/** 2026-09-01 00:00:00.000 UTC. Coinbase daily candles open at UTC midnight. */
export const BACKFILL_START_MS = Date.UTC(2026, 8, 1);
export const DAY_MS = 86_400_000;
/** Coinbase rejects a candles request for more than 300 buckets. */
export const COINBASE_MAX_CANDLES = 300;
const INSERT_CHUNK = 300;
const COINBASE_ORIGIN = 'https://api.exchange.coinbase.com';

const scriptPath = fileURLToPath(import.meta.url);

const defaultCreateInstance: CreateInstance = (target, options) =>
  DuckDBInstance.create(target, options) as unknown as Promise<InstanceLike>;

export class BackfillBarsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackfillBarsError';
  }
}

export interface BackfillCliOptions {
  dryRun: boolean;
  prod: boolean;
  help: boolean;
}

export interface DailyBar {
  tsMs: number;
  close: number;
}

export interface CandlePage {
  startMs: number;
  endMs: number;
}

export interface BackfillCounts {
  fetched: number;
  inserted: number;
  skipped: number;
  startMs: number;
  endMs: number | null;
  requests: number;
}

export interface BackfillConnection {
  run(sql: string, values?: unknown[], types?: unknown[]): Promise<unknown>;
  runAndReadAll(
    sql: string,
    values?: unknown[],
    types?: unknown[]
  ): Promise<{ getRowObjectsJS(): Record<string, unknown>[] }>;
  close(): void;
}

export interface BackfillCliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface BackfillCliDeps {
  fetchImpl?: FetchLike;
  nowMs?: number;
  maxCandlesPerRequest?: number;
  openDb?: (config: DuckDbStoreConfig) => Promise<BackfillConnection>;
  createInstance?: CreateInstance;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function usageText(): string {
  return [
    'Usage: npm run backfill:bars -- [--dry-run] [--prod]',
    'Inserts missing closed daily BTC-USD candles into price_bars from 2026-09-01 UTC',
    'through the last completed UTC day. Existing rows, 1h bars, 6h bars, and other',
    'symbols are left unchanged. A second run inserts 0 rows.',
    'DUCKDB_PATH takes precedence over MOTHERDUCK_TOKEN.',
    'MotherDuck writes require --prod. The token is read from MOTHERDUCK_TOKEN and is never printed.',
  ].join('\n');
}

export function parseBackfillArgs(argv: readonly string[]): BackfillCliOptions {
  let dryRun = false;
  let prod = false;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--prod') {
      prod = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      return { dryRun: false, prod: false, help: true };
    }
    throw new BackfillBarsError('Unknown argument: ' + arg + '\n' + usageText());
  }
  return { dryRun, prod, help: false };
}

function isMotherDuckPath(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized.startsWith('md:') || normalized.startsWith('motherduck:');
}

/**
 * `DUCKDB_PATH` wins over `MOTHERDUCK_TOKEN`. A `md:` or `motherduck:` path is
 * still a MotherDuck target and keeps the token. The shared resolver supplies
 * the database name, file path, and memory default.
 */
export function resolveBackfillDbConfig(env: NodeJS.ProcessEnv = process.env): DuckDbStoreConfig {
  const duckPath = env.DUCKDB_PATH?.trim() ?? '';
  if (duckPath && isMotherDuckPath(duckPath)) {
    const name = duckPath.replace(/^(md:|motherduck:)/i, '');
    const next: NodeJS.ProcessEnv = { ...env };
    delete next.DUCKDB_PATH;
    if (name) next.MOTHERDUCK_DB = name;
    return resolveDuckDbConfig(next);
  }
  if (duckPath) {
    const next: NodeJS.ProcessEnv = { ...env, DUCKDB_PATH: duckPath };
    delete next.MOTHERDUCK_TOKEN;
    return resolveDuckDbConfig(next);
  }
  return resolveDuckDbConfig(env);
}

export function assertBackfillTargetAllowed(config: DuckDbStoreConfig, prod: boolean): void {
  if (config.backend !== 'motherduck' || prod) return;
  throw new BackfillBarsError(
    'Refusing to connect to MotherDuck outside production (' +
      config.target +
      '). Pass --prod to write to MotherDuck. ' +
      'DUCKDB_PATH takes precedence over MOTHERDUCK_TOKEN; unset DUCKDB_PATH only when you mean to write to MotherDuck.'
  );
}

/** Bucket start of the last daily candle that has fully closed at `nowMs`. */
export function lastClosedDailyBucketMs(nowMs: number): number {
  if (!Number.isFinite(nowMs)) {
    throw new BackfillBarsError('now must be a finite UTC timestamp');
  }
  const now = new Date(nowMs);
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return todayStart - DAY_MS;
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Inclusive UTC-midnight pages of at most `maxCandles` daily buckets.
 * Coinbase includes a candle when its bucket start is within [start, end].
 */
export function planDailyCandlePages(
  startMs: number,
  endMs: number,
  maxCandles: number
): CandlePage[] {
  const limit = Math.trunc(maxCandles);
  if (limit < 1 || limit > COINBASE_MAX_CANDLES) {
    throw new BackfillBarsError('Candle page size must be from 1 to ' + COINBASE_MAX_CANDLES);
  }
  if (endMs < startMs) return [];
  const pages: CandlePage[] = [];
  const span = (limit - 1) * DAY_MS;
  for (let cursor = startMs; cursor <= endMs; ) {
    const chunkEnd = Math.min(endMs, cursor + span);
    pages.push({ startMs: cursor, endMs: chunkEnd });
    cursor = chunkEnd + DAY_MS;
  }
  return pages;
}

function coinbaseDailyUrl(startMs: number, endMs: number): string {
  const url = new URL(
    COINBASE_ORIGIN + '/products/' + encodeURIComponent(BACKFILL_TICKER) + '/candles'
  );
  url.searchParams.set('granularity', '86400');
  url.searchParams.set('start', new Date(startMs).toISOString());
  url.searchParams.set('end', new Date(endMs).toISOString());
  return url.toString();
}

async function fetchCoinbaseJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'MarketMoversTimeline/1.0' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new BackfillBarsError('Coinbase candles request failed: ' + message);
  }
  if (!res.ok) {
    throw new BackfillBarsError('Coinbase candles HTTP ' + res.status);
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new BackfillBarsError('Coinbase candles body read failed: ' + message);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BackfillBarsError('Coinbase candles returned non-JSON data');
  }
}

function parseCandlePayload(
  payload: unknown,
  startMs: number,
  endMs: number,
  nowMs: number
): DailyBar[] {
  if (!Array.isArray(payload)) {
    throw new BackfillBarsError('Coinbase candles payload is not an array');
  }
  const bars: DailyBar[] = [];
  for (const entry of payload) {
    if (!Array.isArray(entry) || entry.length < 5) continue;
    const timeSec = Number(entry[0]);
    const close = Number(entry[4]);
    if (!Number.isFinite(timeSec) || !Number.isFinite(close) || close <= 0) continue;
    const tsMs = Math.trunc(timeSec * 1000);
    if (tsMs < startMs || tsMs > endMs) continue;
    if (tsMs + DAY_MS > nowMs) continue;
    bars.push({ tsMs, close });
  }
  return bars;
}

function dedupeBars(bars: readonly DailyBar[]): DailyBar[] {
  const byTs = new Map<number, DailyBar>();
  for (const bar of bars) {
    if (!byTs.has(bar.tsMs)) byTs.set(bar.tsMs, bar);
  }
  return [...byTs.values()].sort((a, b) => a.tsMs - b.tsMs);
}

export async function fetchClosedDailyBtcCandles(
  fetchImpl: FetchLike,
  nowMs: number,
  maxCandlesPerRequest = COINBASE_MAX_CANDLES
): Promise<{ bars: DailyBar[]; requests: number; startMs: number; endMs: number | null }> {
  const startMs = BACKFILL_START_MS;
  const endMs = lastClosedDailyBucketMs(nowMs);
  if (endMs < startMs) {
    return { bars: [], requests: 0, startMs, endMs: null };
  }
  const pages = planDailyCandlePages(startMs, endMs, maxCandlesPerRequest);
  const collected: DailyBar[] = [];
  for (const page of pages) {
    const payload = await fetchCoinbaseJson(fetchImpl, coinbaseDailyUrl(page.startMs, page.endMs));
    collected.push(...parseCandlePayload(payload, startMs, endMs, nowMs));
  }
  return { bars: dedupeBars(collected), requests: pages.length, startMs, endMs };
}

function toInt(value: unknown): number | null {
  if (typeof value === 'bigint') return Number(value);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function existingDailyStarts(
  conn: BackfillConnection,
  fromMs: number,
  toMs: number
): Promise<Set<number>> {
  const result = await conn.runAndReadAll(
    'SELECT ts_ms FROM price_bars WHERE ticker = $1 AND "interval" = $2 AND ts_ms >= $3 AND ts_ms <= $4',
    [BACKFILL_TICKER, BACKFILL_INTERVAL, BigInt(fromMs), BigInt(toMs)]
  );
  const found = new Set<number>();
  for (const row of result.getRowObjectsJS()) {
    const ts = toInt(row.ts_ms);
    if (ts !== null) found.add(ts);
  }
  return found;
}

async function insertMissing(
  conn: BackfillConnection,
  bars: readonly DailyBar[],
  fetchedAtMs: number
): Promise<void> {
  for (let i = 0; i < bars.length; i += INSERT_CHUNK) {
    const chunk = bars.slice(i, i + INSERT_CHUNK);
    await conn.run(
      'INSERT OR IGNORE INTO price_bars (ticker, "interval", ts_ms, close, source, fetched_at) ' +
        'SELECT $1, $2, u.ts, u.close, $5, $6 FROM (SELECT UNNEST($3) AS ts, UNNEST($4) AS close) u',
      [
        BACKFILL_TICKER,
        BACKFILL_INTERVAL,
        listValue(chunk.map((bar) => BigInt(bar.tsMs))),
        listValue(chunk.map((bar) => bar.close)),
        BACKFILL_SOURCE,
        BigInt(fetchedAtMs),
      ],
      [VARCHAR, VARCHAR, LIST(BIGINT), LIST(DOUBLE), VARCHAR, BIGINT]
    );
  }
}

export async function backfillStoredDailyBars(
  conn: BackfillConnection,
  options: {
    fetchImpl?: FetchLike;
    nowMs?: number;
    dryRun?: boolean;
    maxCandlesPerRequest?: number;
    fetchedAtMs?: number;
  } = {}
): Promise<BackfillCounts> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const dryRun = options.dryRun === true;
  const fetchedAtMs = Math.trunc(options.fetchedAtMs ?? nowMs);
  const fetched = await fetchClosedDailyBtcCandles(fetchImpl, nowMs, options.maxCandlesPerRequest);
  await conn.run(PRICE_BARS_DDL);
  if (fetched.bars.length === 0 || fetched.endMs === null) {
    return {
      fetched: 0,
      inserted: 0,
      skipped: 0,
      startMs: fetched.startMs,
      endMs: fetched.endMs,
      requests: fetched.requests,
    };
  }
  const existing = await existingDailyStarts(conn, fetched.startMs, fetched.endMs);
  const missing = fetched.bars.filter((bar) => !existing.has(bar.tsMs));
  const skipped = fetched.bars.length - missing.length;
  if (!dryRun && missing.length > 0) {
    await conn.run('BEGIN TRANSACTION');
    try {
      await insertMissing(conn, missing, fetchedAtMs);
      await conn.run('COMMIT');
    } catch (err) {
      try {
        await conn.run('ROLLBACK');
      } catch {
        // The insert error is the one to surface.
      }
      throw err;
    }
  }
  return {
    fetched: fetched.bars.length,
    inserted: dryRun ? 0 : missing.length,
    skipped,
    startMs: fetched.startMs,
    endMs: fetched.endMs,
    requests: fetched.requests,
  };
}

function targetLabel(config: DuckDbStoreConfig): string {
  if (config.backend === 'motherduck') return 'motherduck ' + config.database;
  if (config.backend === 'duckdb-memory') return 'duckdb-memory :memory:';
  return 'duckdb-local ' + config.target;
}

/** Strip a known token without rewriting file paths or other text. */
function hideKnownSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join('[redacted]');
  }
  return out;
}

export function formatBackfillReport(input: {
  fetched: number;
  inserted: number;
  skipped: number;
  startMs: number;
  endMs: number | null;
  config: DuckDbStoreConfig;
  dryRun: boolean;
  secrets?: readonly string[];
}): string {
  const rangeEnd = input.endMs === null ? 'none' : utcDay(input.endMs);
  const lines = [
    'backfill:bars BTC-USD 1d',
    'target: ' + targetLabel(input.config),
    'range: ' + utcDay(input.startMs) + ' to ' + rangeEnd + ' UTC',
    'fetched: ' + input.fetched,
    'inserted: ' + input.inserted,
    'skipped: ' + input.skipped,
  ];
  if (input.dryRun) {
    lines.push('dry-run: no rows written (' + (input.fetched - input.skipped) + ' new bars)');
  }
  return hideKnownSecrets(lines.join('\n'), input.secrets ?? []);
}

async function openInstance(
  config: DuckDbStoreConfig,
  createInstance: CreateInstance
): Promise<InstanceLike> {
  if (config.backend !== 'motherduck') return createInstance(config.target);
  try {
    return await createInstance(config.target, { motherduck_token: config.token ?? '' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/not recognized|unrecognized/i.test(message)) throw err;
    const url = config.target + '?motherduck_token=' + encodeURIComponent(config.token ?? '');
    return createInstance(url);
  }
}

export async function openBackfillDatabase(
  config: DuckDbStoreConfig,
  createInstance: CreateInstance = defaultCreateInstance
): Promise<BackfillConnection> {
  if (config.configError) throw new BackfillBarsError(config.configError);
  if (config.backend === 'duckdb-local') {
    fs.mkdirSync(path.dirname(path.resolve(config.target)), { recursive: true });
  }
  const instance = await openInstance(config, createInstance);
  const conn = await instance.connect();
  return wrapConnection(conn, () => {
    conn.closeSync();
    instance.closeSync();
  });
}

function wrapConnection(conn: ConnectionLike, close: () => void): BackfillConnection {
  let closed = false;
  return {
    run: (sql, values, types) => conn.run(sql, values, types),
    runAndReadAll: (sql, values, types) => conn.runAndReadAll(sql, values, types),
    close() {
      if (closed) return;
      closed = true;
      close();
    },
  };
}

export async function backfillBarsMain(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: BackfillCliDeps = {}
): Promise<BackfillCliResult> {
  const token = env.MOTHERDUCK_TOKEN?.trim();
  const secrets = token ? [token] : [];
  try {
    const options = parseBackfillArgs(argv);
    if (options.help) return { code: 0, stdout: usageText(), stderr: '' };
    const resolveEnv = options.prod ? { ...env, MMT_ALLOW_PROD: env.MMT_ALLOW_PROD?.trim() || '1' } : env;
    const config = resolveBackfillDbConfig(resolveEnv);
    assertBackfillTargetAllowed(config, options.prod);
    if (config.configError) throw new BackfillBarsError(config.configError);
    const open = deps.openDb ?? ((cfg) => openBackfillDatabase(cfg, deps.createInstance));
    const conn = await open(config);
    try {
      const counts = await backfillStoredDailyBars(conn, {
        fetchImpl: deps.fetchImpl,
        nowMs: deps.nowMs,
        dryRun: options.dryRun,
        maxCandlesPerRequest: deps.maxCandlesPerRequest,
      });
      return {
        code: 0,
        stdout: formatBackfillReport({ ...counts, config, dryRun: options.dryRun, secrets }),
        stderr: '',
      };
    } finally {
      conn.close();
    }
  } catch (err) {
    if (err instanceof BackfillBarsError) {
      return { code: 1, stdout: '', stderr: hideKnownSecrets(err.message, secrets) };
    }
    return { code: 1, stdout: '', stderr: sanitizeError(err, secrets) };
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === scriptPath;
}

if (invokedDirectly()) {
  backfillBarsMain(process.argv.slice(2), process.env)
    .then((result) => {
      if (result.stdout) console.log(result.stdout);
      if (result.stderr) console.error(result.stderr);
      process.exit(result.code);
    })
    .catch((err: unknown) => {
      const token = process.env.MOTHERDUCK_TOKEN?.trim();
      const message = err instanceof Error ? err.message : String(err);
      console.error(redactSecrets(message, token ? [token] : []));
      process.exit(1);
    });
}
