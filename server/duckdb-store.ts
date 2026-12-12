/**
 * DuckDB / MotherDuck persistence for closed price bars (`server/duckdb-store.ts`).
 *
 * - `MOTHERDUCK_TOKEN` set  -> MotherDuck (`md:<MOTHERDUCK_DB>`, default `market-movers-db`).
 * - else `DUCKDB_PATH` set  -> local DuckDB file.
 * - else                    -> in-memory DuckDB (tests, CI and a bare local run create no files).
 *
 * Connecting is lazy and never throws: a bad token or outage leaves the store in a "not connected"
 * state (retried after a cool-down) so the HTTP server and the in-memory price cache keep working.
 *
 * Security invariant: the MotherDuck token is held in a JS private field and is never logged,
 * serialized or returned. Every error that leaves this module is passed through `redactSecrets`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance, BIGINT, DOUBLE, LIST, VARCHAR, listValue } from '@duckdb/node-api';

export type DbBackend = 'motherduck' | 'duckdb-local' | 'duckdb-memory';

export const DEFAULT_MOTHERDUCK_DB = 'market-movers-db';
export const HEALTH_CACHE_TTL_MS = 30_000;
export const HEALTH_TIMEOUT_MS = 3_000;
export const RECONNECT_COOLDOWN_MS = 60_000;
export const UPSERT_CHUNK_SIZE = 5_000;
const MAX_ERROR_LENGTH = 300;

export interface DbHealth {
  backend: DbBackend;
  connected: boolean;
  database: string;
  barCount?: number;
  /** Sanitized, only present when `connected` is false. */
  error?: string;
}

export interface StoredBars {
  t: number[];
  c: number[];
  /** Source label of the most recently fetched stored bar, or null when nothing is stored. */
  source: string | null;
  latestFetchedAtMs: number | null;
}

/** Storage seam used by `MultiTickerPriceService`. */
export interface PriceBarStore {
  isConnected(): boolean;
  getBars(ticker: string, interval: string, fromMs: number, toMs: number): Promise<StoredBars>;
  upsertBars(
    ticker: string,
    interval: string,
    bars: { t: number[]; c: number[] },
    source: string,
    fetchedAtMs: number
  ): Promise<number>;
}

export interface DuckDbStoreConfig {
  backend: DbBackend;
  /** Safe-to-display database name (MotherDuck db, file base name or `:memory:`). */
  database: string;
  /** Path handed to DuckDB. For MotherDuck this is `md:<db>` and never contains the token. */
  target: string;
  /** MotherDuck token (only for the `motherduck` backend). */
  token?: string;
  /** Set when an env var is unusable; surfaces as a not-connected health error. */
  configError?: string;
}

/** Remove token-like material from text before it is logged or returned. */
export function redactSecrets(input: string, secrets: readonly string[] = []): string {
  let out = input;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join('[redacted]');
  }
  out = out
    .replace(/bearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(motherduck_token|token|authorization|api[_-]?key)\s*[=:]\s*[^\s"'&]+/gi, '$1=[redacted]')
    .replace(/eyJ[\w-]{6,}(?:\.[\w-]+){0,2}/g, '[redacted]')
    .replace(/md:[^\s"']*\?[^\s"']*/g, 'md:[redacted]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]')
    .replace(/(?<![\w:/])\/(?:[\w.-]+\/)+[\w.-]+/g, '[path]');
  return out;
}

/** One-line, length-capped, secret-free description of an error. */
export function sanitizeError(err: unknown, secrets: readonly string[] = []): string {
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = raw.split('\n')[0] ?? '';
  const clean = redactSecrets(firstLine, secrets).trim() || 'unknown error';
  return clean.length > MAX_ERROR_LENGTH ? clean.slice(0, MAX_ERROR_LENGTH) + '…' : clean;
}

/** Resolve the connection target from environment variables. Never throws. */
export function resolveDuckDbConfig(env: NodeJS.ProcessEnv = process.env): DuckDbStoreConfig {
  const token = env.MOTHERDUCK_TOKEN?.trim();
  if (token) {
    const rawDb = (env.MOTHERDUCK_DB?.trim() || DEFAULT_MOTHERDUCK_DB).replace(/^md:/i, '');
    const valid = /^[A-Za-z0-9_-]{1,64}$/.test(rawDb);
    const database = valid ? rawDb : DEFAULT_MOTHERDUCK_DB;
    return {
      backend: 'motherduck',
      database,
      target: 'md:' + database,
      token,
      ...(valid ? {} : { configError: 'MOTHERDUCK_DB must be a plain database name (letters, digits, - and _)' }),
    };
  }
  const filePath = env.DUCKDB_PATH?.trim();
  if (filePath && filePath !== ':memory:') {
    return { backend: 'duckdb-local', database: path.basename(filePath), target: filePath };
  }
  return { backend: 'duckdb-memory', database: ':memory:', target: ':memory:' };
}

export const PRICE_BARS_DDL = `CREATE TABLE IF NOT EXISTS price_bars (
  ticker VARCHAR NOT NULL,
  "interval" VARCHAR NOT NULL,
  ts_ms BIGINT NOT NULL,
  close DOUBLE NOT NULL,
  source VARCHAR NOT NULL,
  fetched_at BIGINT NOT NULL,
  PRIMARY KEY (ticker, "interval", ts_ms)
)`;

interface ResultLike {
  getRowObjectsJS(): Record<string, unknown>[];
}
export interface ConnectionLike {
  run(sql: string, values?: unknown[], types?: unknown[]): Promise<unknown>;
  runAndReadAll(sql: string, values?: unknown[], types?: unknown[]): Promise<ResultLike>;
  closeSync(): void;
}
export interface InstanceLike {
  connect(): Promise<ConnectionLike>;
  closeSync(): void;
}
export type CreateInstance = (target: string, options?: Record<string, string>) => Promise<InstanceLike>;

const defaultCreateInstance: CreateInstance = (target, options) =>
  DuckDBInstance.create(target, options) as unknown as Promise<InstanceLike>;

export interface DuckDbStoreDeps {
  createInstance?: CreateInstance;
  now?: () => number;
  healthTtlMs?: number;
  healthTimeoutMs?: number;
  reconnectCooldownMs?: number;
  warn?: (message: string) => void;
}

/** Reject after `ms` so a slow remote database can never stall a request. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' timed out after ' + ms + ' ms')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

type StoreState = 'idle' | 'connecting' | 'ready' | 'failed' | 'closed';

const toNumber = (v: unknown): number => (typeof v === 'bigint' ? Number(v) : Number(v));

export class DuckDbStore implements PriceBarStore {
  readonly backend: DbBackend;
  readonly database: string;
  readonly #target: string;
  readonly #token: string | undefined;
  readonly #configError: string | undefined;
  readonly #createInstance: CreateInstance;
  readonly #now: () => number;
  readonly #healthTtlMs: number;
  readonly #healthTimeoutMs: number;
  readonly #cooldownMs: number;
  readonly #warn: (message: string) => void;

  #state: StoreState = 'idle';
  #lastError: string | undefined;
  #failedAtMs = 0;
  #connecting: Promise<boolean> | null = null;
  #instance: InstanceLike | null = null;
  #read: ConnectionLike | null = null;
  #write: ConnectionLike | null = null;
  #writeChain: Promise<unknown> = Promise.resolve();
  #healthCache: { at: number; value: DbHealth } | null = null;
  #healthInflight: Promise<DbHealth> | null = null;

  constructor(config: DuckDbStoreConfig = resolveDuckDbConfig(), deps: DuckDbStoreDeps = {}) {
    this.backend = config.backend;
    this.database = config.database;
    this.#target = config.target;
    this.#token = config.token;
    this.#configError = config.configError;
    this.#createInstance = deps.createInstance ?? defaultCreateInstance;
    this.#now = deps.now ?? (() => Date.now());
    this.#healthTtlMs = deps.healthTtlMs ?? HEALTH_CACHE_TTL_MS;
    this.#healthTimeoutMs = deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
    this.#cooldownMs = deps.reconnectCooldownMs ?? RECONNECT_COOLDOWN_MS;
    this.#warn = deps.warn ?? ((m) => console.warn(m));
  }

  /** Never serializes connection details. */
  toJSON(): { backend: DbBackend; database: string; connected: boolean } {
    return { backend: this.backend, database: this.database, connected: this.isConnected() };
  }

  isConnected(): boolean {
    return this.#state === 'ready';
  }

  #secrets(): string[] {
    return this.#token ? [this.#token] : [];
  }

  #clean(err: unknown): string {
    return sanitizeError(err, this.#secrets());
  }

  /**
   * Connect (once) and create the schema. Resolves `true` when usable, `false` otherwise; never rejects.
   * After a failure, later calls retry only once the reconnect cool-down has elapsed.
   */
  ready(): Promise<boolean> {
    if (this.#state === 'ready') return Promise.resolve(true);
    if (this.#state === 'closed') return Promise.resolve(false);
    if (this.#connecting) return this.#connecting;
    if (this.#state === 'failed' && this.#now() - this.#failedAtMs < this.#cooldownMs) {
      return Promise.resolve(false);
    }
    this.#state = 'connecting';
    this.#connecting = this.#connect()
      .then(() => {
        if (this.#state === 'closed') {
          this.#teardown();
          return false;
        }
        this.#state = 'ready';
        this.#lastError = undefined;
        return true;
      })
      .catch((err: unknown) => {
        if (this.#state === 'closed') {
          this.#teardown();
          return false;
        }
        this.#state = 'failed';
        this.#failedAtMs = this.#now();
        this.#lastError = this.#clean(err);
        this.#warn('[duckdb-store] ' + this.backend + ' unavailable, continuing without it: ' + this.#lastError);
        this.#teardown();
        return false;
      })
      .finally(() => {
        this.#connecting = null;
      });
    return this.#connecting;
  }

  async #open(): Promise<InstanceLike> {
    if (this.backend === 'duckdb-local') {
      fs.mkdirSync(path.dirname(path.resolve(this.#target)), { recursive: true });
    }
    if (this.backend !== 'motherduck') return this.#createInstance(this.#target);
    try {
      return await this.#createInstance(this.#target, { motherduck_token: this.#token ?? '' });
    } catch (err) {
      // Older bindings only accept the token as a connection-string parameter.
      if (!/not recognized|unrecognized/i.test(err instanceof Error ? err.message : String(err))) throw err;
      const url = this.#target + '?motherduck_token=' + encodeURIComponent(this.#token ?? '');
      return this.#createInstance(url);
    }
  }

  async #connect(): Promise<void> {
    if (this.#configError) throw new Error(this.#configError);
    const instance = await this.#open();
    this.#instance = instance;
    this.#read = await instance.connect();
    this.#write = await instance.connect();
    await this.#write.run(PRICE_BARS_DDL);
    await this.#read.runAndReadAll('SELECT 1 AS ok');
  }

  #teardown(): void {
    for (const closable of [this.#read, this.#write, this.#instance]) {
      try {
        closable?.closeSync();
      } catch {
        /* already closed */
      }
    }
    this.#read = this.#write = this.#instance = null;
  }

  /** Health snapshot (cached for `healthTtlMs`). Never throws and never includes secrets. */
  getHealth(): Promise<DbHealth> {
    const cached = this.#healthCache;
    if (cached && this.#now() - cached.at < this.#healthTtlMs) return Promise.resolve(cached.value);
    this.#healthInflight ??= this.#checkHealth().finally(() => {
      this.#healthInflight = null;
    });
    return this.#healthInflight;
  }

  /** Alias of `getHealth()`. */
  ping(): Promise<DbHealth> {
    return this.getHealth();
  }

  async #checkHealth(): Promise<DbHealth> {
    const base = { backend: this.backend, database: this.database };
    const down = (error: string): DbHealth => ({ ...base, connected: false, error });
    if (this.#state === 'closed') return down('store closed');
    let up: boolean;
    try {
      up = await withTimeout(this.ready(), this.#healthTimeoutMs, 'connect');
    } catch {
      return down('still connecting');
    }
    if (!up) return down(this.#lastError ?? 'not connected');
    try {
      const read = this.#read as ConnectionLike;
      const ping = await withTimeout(read.runAndReadAll('SELECT 1 AS ok'), this.#healthTimeoutMs, 'ping');
      if (toNumber(ping.getRowObjectsJS()[0]?.ok) !== 1) throw new Error('unexpected ping result');
      const count = await withTimeout(
        read.runAndReadAll('SELECT count(*) AS n FROM price_bars'),
        this.#healthTimeoutMs,
        'count'
      );
      const value: DbHealth = { ...base, connected: true, barCount: toNumber(count.getRowObjectsJS()[0]?.n) };
      this.#healthCache = { at: this.#now(), value };
      return value;
    } catch (err) {
      const value = down(this.#clean(err));
      this.#healthCache = { at: this.#now(), value };
      return value;
    }
  }

  #requireRead(): ConnectionLike {
    if (this.#state !== 'ready' || !this.#read) throw new Error('price store is not connected');
    return this.#read;
  }

  async getBars(ticker: string, interval: string, fromMs: number, toMs: number): Promise<StoredBars> {
    const read = this.#requireRead();
    try {
      const result = await read.runAndReadAll(
        'SELECT ts_ms, close, source, fetched_at FROM price_bars ' +
          'WHERE ticker = $1 AND "interval" = $2 AND ts_ms BETWEEN $3 AND $4 ORDER BY ts_ms',
        [ticker, interval, BigInt(Math.floor(fromMs)), BigInt(Math.ceil(toMs))]
      );
      const t: number[] = [];
      const c: number[] = [];
      let source: string | null = null;
      let latest: number | null = null;
      for (const row of result.getRowObjectsJS()) {
        t.push(toNumber(row.ts_ms));
        c.push(toNumber(row.close));
        const fetched = toNumber(row.fetched_at);
        if (latest === null || fetched >= latest) {
          latest = fetched;
          source = String(row.source);
        }
      }
      return { t, c, source, latestFetchedAtMs: latest };
    } catch (err) {
      throw new Error(this.#clean(err));
    }
  }

  async upsertBars(
    ticker: string,
    interval: string,
    bars: { t: number[]; c: number[] },
    source: string,
    fetchedAtMs: number
  ): Promise<number> {
    // De-duplicate by timestamp (last write wins) and drop non-finite values.
    const byTs = new Map<number, number>();
    const n = Math.min(bars.t.length, bars.c.length);
    for (let i = 0; i < n; i++) {
      const ts = bars.t[i]!;
      const close = bars.c[i]!;
      if (Number.isFinite(ts) && Number.isFinite(close)) byTs.set(Math.trunc(ts), close);
    }
    if (byTs.size === 0) return 0;
    this.#requireRead();
    const write = this.#write as ConnectionLike;
    const entries = [...byTs.entries()].sort((a, b) => a[0] - b[0]);

    const run = async (): Promise<number> => {
      await write.run('BEGIN TRANSACTION');
      try {
        for (let i = 0; i < entries.length; i += UPSERT_CHUNK_SIZE) {
          const chunk = entries.slice(i, i + UPSERT_CHUNK_SIZE);
          await write.run(
            'INSERT OR REPLACE INTO price_bars ' +
              'SELECT $1, $2, u.ts, u.close, $5, $6 FROM (SELECT UNNEST($3) AS ts, UNNEST($4) AS close) u',
            [
              ticker,
              interval,
              listValue(chunk.map(([ts]) => BigInt(ts))),
              listValue(chunk.map(([, close]) => close)),
              source,
              BigInt(Math.trunc(fetchedAtMs)),
            ],
            [VARCHAR, VARCHAR, LIST(BIGINT), LIST(DOUBLE), VARCHAR, BIGINT]
          );
        }
        await write.run('COMMIT');
        this.#healthCache = null;
        return entries.length;
      } catch (err) {
        try {
          await write.run('ROLLBACK');
        } catch {
          /* transaction already aborted */
        }
        throw new Error(this.#clean(err));
      }
    };
    // One writer at a time: transactions on a single connection must not interleave.
    const result = this.#writeChain.then(run, run);
    this.#writeChain = result.catch(() => undefined);
    return result;
  }

  async close(): Promise<void> {
    // A connection attempt that is still running tears itself down when it settles.
    this.#state = 'closed';
    await this.#writeChain;
    this.#teardown();
  }
}

let defaultStore: DuckDbStore | null = null;

/** Process-wide store configured from the environment; starts connecting in the background. */
export function getDefaultDuckDbStore(): DuckDbStore {
  if (!defaultStore) {
    defaultStore = new DuckDbStore(resolveDuckDbConfig());
    void defaultStore.ready();
  }
  return defaultStore;
}

export async function closeDefaultDuckDbStore(): Promise<void> {
  const store = defaultStore;
  defaultStore = null;
  await store?.close();
}
