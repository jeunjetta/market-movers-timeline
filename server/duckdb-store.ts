/**
 * DuckDB / MotherDuck persistence for closed price bars (`server/duckdb-store.ts`).
 *
 * Backend selection (#135, #193):
 * - Explicit `DUCKDB_PATH` always wins (local file, `:memory:`, or `md:` / `motherduck:`).
 * - Production MotherDuck (`market-movers-db`) requires `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`).
 *   `K_SERVICE` alone NEVER grants production access because AI Studio previews also run on Cloud Run.
 * - Explicit non-prod `MOTHERDUCK_DB` or `DUCKDB_PATH=md:<clone>` connects directly to that clone.
 * - Non-prod (`dev`, `test`, `pre-prod`) with `MOTHERDUCK_TOKEN` and neither `MOTHERDUCK_DB` nor
 *   `DUCKDB_PATH` auto-selects the newest timestamped clone (`market-movers-db-YYYYMMDD-HHMMSS[-<tag>]`),
 *   falling back to `:memory:` if none exists, and logs a warning.
 * - Without `MOTHERDUCK_TOKEN` or `DUCKDB_PATH`, in-memory DuckDB is used (tests/CI create no files).
 *
 * Connecting is lazy and never throws: a bad token or outage leaves the store in a "not connected"
 * state (retried after a cool-down) so the HTTP server and the in-memory price cache keep working.
 * Resolving a prod target from a non-prod process throws before any connection is opened.
 *
 * Security invariant: the MotherDuck token is held in a JS private field and is never logged,
 * serialized or returned. Every error that leaves this module is passed through `redactSecrets`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance, BIGINT, DOUBLE, LIST, VARCHAR, listValue } from '@duckdb/node-api';
import {
  isPrivateDisplayName,
  redactPublicEmails,
  redactPublicEmailsOrNull,
} from '../src/lib/public-email.js';
import { compareVerificationLatest } from '../src/lib/verification-order.js';
import { isProductionEnvironment, resolveAppEnvironment } from './environment.js';
import { extractDatabaseNames, pickLatestTimestampedClone } from './motherduck-clones.js';

export type DbBackend = 'motherduck' | 'duckdb-local' | 'duckdb-memory';

export const DEFAULT_MOTHERDUCK_DB = 'market-movers-db';
export const HEALTH_CACHE_TTL_MS = 30_000;
export const HEALTH_TIMEOUT_MS = 3_000;
export const RECONNECT_COOLDOWN_MS = 60_000;
export const UPSERT_CHUNK_SIZE = 5_000;
const MAX_ERROR_LENGTH = 300;

/**
 * Row counts for the seven public editorial tables.
 * v2 databases report `links`; v3 databases report `edges` instead.
 */
export interface V2TableCounts {
  movers: number;
  verified: number;
  price_move: number;
  event_groups: number;
  actors: number;
  links?: number;
  edges?: number;
  sources: number;
}

/** Written to v3 `pending_submissions.created_by` (NOT NULL, no FK). */
export const PENDING_SUBMISSION_CREATED_BY = 'act-system-import';

export interface DbHealth {
  backend: DbBackend;
  connected: boolean;
  database: string;
  barCount?: number;
  /**
   * Filled by `GET /api/health` when the store is connected.
   * Omitted when the count query fails so a count error cannot fail the health check.
   */
  counts?: V2TableCounts;
  /** Sanitized, only present when `connected` is false. */
  error?: string;
  /** True when a non-prod run auto-selected the latest MotherDuck clone or fell back to `:memory:`. */
  autoSelected?: boolean;
  /** Developer guidance emitted alongside `autoSelected: true`. */
  warning?: string;
}

export interface StoredBars {
  t: number[];
  c: number[];
  v?: number[];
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
    bars: { t: number[]; c: number[]; v?: number[] },
    source: string,
    fetchedAtMs: number
  ): Promise<number>;
  /**
   * Get the latest bar timestamp for a ticker and interval (for delta-fetch).
   * Returns null if no bars are stored or the store is not connected.
   */
  getLatestBarTimestamp(ticker: string, interval: string): Promise<number | null>;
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
  /** True when non-prod startup should inspect MotherDuck for the newest timestamped clone. */
  autoSelectLatestClone?: boolean;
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

const VARIANCE_UNITS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
};

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

/**
 * Parse a variance value into integer seconds.
 * Accepts:
 * - Numbers (returned as-is, truncated to integer)
 * - Duration shorthand strings: "30s", "5m", "1h", "1d", "2w"
 * - Optional leading sign: "±1h", "+5m", "-30s"
 * - Plain integers as strings: "0", "60", "-120"
 * Returns null for null, undefined, or empty string.
 * Throws on invalid non-empty strings or values outside 32-bit signed INTEGER range.
 */
export function parseVarianceSeconds(input: number | string | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`Invalid variance: ${input}`);
    const truncated = Math.trunc(input);
    if (truncated < INT32_MIN || truncated > INT32_MAX) {
      throw new Error(`Variance ${truncated} exceeds 32-bit signed INTEGER range (${INT32_MIN} to ${INT32_MAX})`);
    }
    return truncated;
  }
  const trimmed = input.trim();
  if (trimmed === '') return null;

  const match = trimmed.match(/^([±+-]?)(\d+)([smhdw]?)$/i);
  if (!match) {
    throw new Error(`Invalid variance format: "${input}"`);
  }
  const [, sign, digits, unit] = match;
  const value = parseInt(digits!, 10);
  const multiplier = unit ? VARIANCE_UNITS[unit.toLowerCase()]! : 1;
  const seconds = value * multiplier;
  if (seconds === 0) return 0;
  const result = sign === '-' ? -seconds : seconds;

  if (result < INT32_MIN || result > INT32_MAX) {
    throw new Error(`Variance ${result} exceeds 32-bit signed INTEGER range (${INT32_MIN} to ${INT32_MAX})`);
  }

  return result;
}

export const PROD_OPT_IN_ENV = 'MMT_ALLOW_PROD';

const PROD_REFUSAL =
  'Refusing to connect to MotherDuck production database ("' +
  DEFAULT_MOTHERDUCK_DB +
  '") outside production. ' +
  'Set ENVIRONMENT=prod on production services, point MOTHERDUCK_DB or DUCKDB_PATH at a dev/test database, ' +
  'or set MMT_ALLOW_PROD=1 only when you explicitly mean to reach prod.';

function isMotherDuckPath(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized.startsWith('md:') || normalized.startsWith('motherduck:');
}

/** Explicit operator opt-in for a CLI process that must reach production MotherDuck. */
export function hasProdOptIn(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[PROD_OPT_IN_ENV]?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/** Production MotherDuck (`market-movers-db`) is allowed only when `ENVIRONMENT=prod` or `MMT_ALLOW_PROD=1`. */
export function isProdMotherDuckAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return isProductionEnvironment(env) || hasProdOptIn(env);
}

function motherDuckConfig(env: NodeJS.ProcessEnv, dbOverride?: string): DuckDbStoreConfig {
  const token = env.MOTHERDUCK_TOKEN?.trim();
  const rawDb = (dbOverride || env.MOTHERDUCK_DB?.trim() || DEFAULT_MOTHERDUCK_DB).replace(
    /^(md:|motherduck:)/i,
    ''
  );
  const valid = /^[A-Za-z0-9_-]{1,64}$/.test(rawDb);
  const database = valid ? rawDb : DEFAULT_MOTHERDUCK_DB;
  return {
    backend: 'motherduck',
    database,
    target: 'md:' + database,
    ...(token ? { token } : {}),
    ...(!token
      ? { configError: 'MOTHERDUCK_TOKEN is not set' }
      : valid
        ? {}
        : { configError: 'MOTHERDUCK_DB must be a plain database name (letters, digits, - and _)' }),
  };
}

function localOrMemoryConfig(filePath: string | undefined): DuckDbStoreConfig {
  if (filePath && filePath !== ':memory:') {
    return { backend: 'duckdb-local', database: path.basename(filePath), target: filePath };
  }
  return { backend: 'duckdb-memory', database: ':memory:', target: ':memory:' };
}

/**
 * Resolve the connection target from environment variables.
 * Throws when a non-production process explicitly targets `market-movers-db` (prod)
 * or when `ENVIRONMENT` is set to an unrecognized value.
 */
export function resolveDuckDbConfig(env: NodeJS.ProcessEnv = process.env): DuckDbStoreConfig {
  // Validate ENVIRONMENT eagerly so typos fail loudly on startup.
  resolveAppEnvironment(env);

  const filePath = env.DUCKDB_PATH?.trim();
  if (filePath) {
    if (isMotherDuckPath(filePath)) {
      const name = filePath.replace(/^(md:|motherduck:)/i, '').trim();
      const cfg = motherDuckConfig(env, name || undefined);
      if (!cfg.configError && cfg.database === DEFAULT_MOTHERDUCK_DB && !isProdMotherDuckAllowed(env)) {
        throw new Error(PROD_REFUSAL);
      }
      return cfg;
    }
    return localOrMemoryConfig(filePath);
  }
  const token = env.MOTHERDUCK_TOKEN?.trim();
  if (token) {
    const explicitDb = env.MOTHERDUCK_DB?.trim();
    if (explicitDb) {
      const cfg = motherDuckConfig(env, explicitDb);
      if (!cfg.configError && cfg.database === DEFAULT_MOTHERDUCK_DB && !isProdMotherDuckAllowed(env)) {
        throw new Error(PROD_REFUSAL);
      }
      return cfg;
    }
    if (isProdMotherDuckAllowed(env)) {
      return motherDuckConfig(env);
    }
    return {
      backend: 'motherduck',
      database: 'auto',
      target: 'md:',
      token,
      autoSelectLatestClone: true,
    };
  }
  return localOrMemoryConfig(undefined);
}

/** One-line, token-free description of the resolved store target. */
export function describeDuckDbTarget(config: DuckDbStoreConfig): string {
  if (config.autoSelectLatestClone) {
    return 'motherduck (auto-select latest clone)';
  }
  return config.backend + ' ' + config.database;
}

export const PRICE_BARS_DDL = `CREATE TABLE IF NOT EXISTS price_bars (
  ticker VARCHAR NOT NULL,
  "interval" VARCHAR NOT NULL,
  ts_ms BIGINT NOT NULL,
  close DOUBLE NOT NULL,
  volume DOUBLE,
  source VARCHAR NOT NULL,
  fetched_at BIGINT NOT NULL,
  PRIMARY KEY (ticker, "interval", ts_ms)
)`;

export const MOVERS_DDL = `CREATE TABLE IF NOT EXISTS movers (
  id VARCHAR PRIMARY KEY,
  content_hash VARCHAR,
  start_at TIMESTAMPTZ NOT NULL,
  start_variance INTEGER,
  end_at TIMESTAMPTZ,
  end_variance INTEGER,
  short_text VARCHAR NOT NULL,
  long_text VARCHAR NOT NULL,
  type VARCHAR NOT NULL,
  num_views INTEGER,
  potential_impact VARCHAR,
  perceived_impact_pathway VARCHAR,
  who_benefits VARCHAR,
  is_commentary BOOLEAN NOT NULL DEFAULT false,
  is_forecast BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const VERIFIED_DDL = `CREATE TABLE IF NOT EXISTS verified (
  id_mover VARCHAR NOT NULL,
  id_verifier VARCHAR NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by VARCHAR NOT NULL,
  confidence SMALLINT NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  conclusion VARCHAR NOT NULL,
  short_text VARCHAR NOT NULL,
  long_text VARCHAR NOT NULL,
  other_motive VARCHAR,
  PRIMARY KEY (id_mover, id_verifier, created_at)
)`;

export const PRICE_MOVE_DDL = `CREATE TABLE IF NOT EXISTS price_move (
  id VARCHAR PRIMARY KEY,
  ticker VARCHAR NOT NULL,
  start_at TIMESTAMPTZ NOT NULL,
  start_variance INTEGER,
  end_at TIMESTAMPTZ,
  end_variance INTEGER,
  price_before DOUBLE,
  price_after DOUBLE,
  price_delta DOUBLE,
  price_delta_pct DOUBLE,
  bounce_back VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const EVENT_GROUPS_DDL = `CREATE TABLE IF NOT EXISTS event_groups (
  id VARCHAR PRIMARY KEY,
  short_text VARCHAR NOT NULL,
  long_text VARCHAR,
  group_type VARCHAR,
  start_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const ACTORS_DDL = `CREATE TABLE IF NOT EXISTS actors (
  id VARCHAR PRIMARY KEY,
  name VARCHAR NOT NULL,
  entity_type VARCHAR NOT NULL,
  credibility VARCHAR,
  bio VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const LINKS_DDL = `CREATE TABLE IF NOT EXISTS links (
  id VARCHAR PRIMARY KEY,
  from_id VARCHAR NOT NULL,
  from_type VARCHAR NOT NULL,
  to_id VARCHAR NOT NULL,
  to_type VARCHAR NOT NULL,
  type VARCHAR NOT NULL,
  skew VARCHAR,
  confidence SMALLINT CHECK (confidence IS NULL OR (confidence BETWEEN 0 AND 100)),
  created_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const SOURCES_DDL = `CREATE TABLE IF NOT EXISTS sources (
  id VARCHAR PRIMARY KEY,
  target_id VARCHAR NOT NULL,
  target_type VARCHAR NOT NULL,
  url VARCHAR NOT NULL,
  source_type VARCHAR,
  title VARCHAR,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const PENDING_SUBMISSIONS_DDL = `CREATE TABLE IF NOT EXISTS pending_submissions (
  id VARCHAR PRIMARY KEY,
  submitter_id VARCHAR NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status VARCHAR NOT NULL DEFAULT 'pending',
  reviewed_by VARCHAR,
  reviewed_at TIMESTAMPTZ,
  rejection_reason VARCHAR,
  short_text VARCHAR NOT NULL,
  long_text VARCHAR NOT NULL,
  type VARCHAR NOT NULL,
  start_at TIMESTAMPTZ NOT NULL,
  source_urls VARCHAR[],
  submitter_email VARCHAR,
  submitter_name VARCHAR,
  submitter_category VARCHAR,
  submission_kind VARCHAR,
  payload_json VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const ALL_DDL = [
  PRICE_BARS_DDL,
  MOVERS_DDL,
  VERIFIED_DDL,
  PRICE_MOVE_DDL,
  EVENT_GROUPS_DDL,
  ACTORS_DDL,
  LINKS_DDL,
  SOURCES_DDL,
  PENDING_SUBMISSIONS_DDL,
];

export const MOVERS_INDEX_DDL = [
  'CREATE INDEX IF NOT EXISTS idx_movers_start_at ON movers (start_at)',
  'CREATE INDEX IF NOT EXISTS idx_movers_type ON movers (type)',
];

export const VERIFIED_INDEX_DDL = ['CREATE INDEX IF NOT EXISTS idx_verified_mover ON verified (id_mover)'];

export const PRICE_MOVE_INDEX_DDL = [
  'CREATE INDEX IF NOT EXISTS idx_price_move_ticker ON price_move (ticker)',
  'CREATE INDEX IF NOT EXISTS idx_price_move_start ON price_move (start_at)',
];

export const ACTORS_INDEX_DDL = ['CREATE INDEX IF NOT EXISTS idx_actors_type ON actors (entity_type)'];

export const LINKS_INDEX_DDL = [
  'CREATE INDEX IF NOT EXISTS idx_links_from ON links (from_id, from_type)',
  'CREATE INDEX IF NOT EXISTS idx_links_to ON links (to_id, to_type)',
  'CREATE INDEX IF NOT EXISTS idx_links_type ON links (type)',
];

export const SOURCES_INDEX_DDL = ['CREATE INDEX IF NOT EXISTS idx_sources_target ON sources (target_id, target_type)'];

export const PENDING_SUBMISSIONS_INDEX_DDL = [
  'CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_submissions (status)',
  'CREATE INDEX IF NOT EXISTS idx_pending_submitter ON pending_submissions (submitter_id)',
];

/** Columns added for visitor attribution (#48). Applied to tables created before those columns existed. */
export const PENDING_SUBMISSION_ATTRIBUTION_COLUMNS = [
  'submitter_email',
  'submitter_name',
  'submitter_category',
  'submission_kind',
  'payload_json',
] as const;

export const ALL_INDEX_DDL = [
  ...MOVERS_INDEX_DDL,
  ...VERIFIED_INDEX_DDL,
  ...PRICE_MOVE_INDEX_DDL,
  ...ACTORS_INDEX_DDL,
  ...LINKS_INDEX_DDL,
  ...SOURCES_INDEX_DDL,
  ...PENDING_SUBMISSIONS_INDEX_DDL,
];

export interface Mover {
  id: string;
  content_hash?: string | null;
  start_at: Date;
  start_variance?: number | null;
  end_at?: Date | null;
  end_variance?: number | null;
  short_text: string;
  long_text: string;
  type: string;
  num_views?: number | null;
  potential_impact?: 'high' | 'medium' | 'low' | 'unknown' | null;
  perceived_impact_pathway?: string | null;
  who_benefits?: string | null;
  is_commentary?: boolean;
  is_forecast?: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface Verified {
  id_mover: string;
  id_verifier: string;
  created_at?: Date;
  verified_by: string;
  confidence: number;
  conclusion: 'confirmed' | 'refuted' | 'inconclusive' | 'pending';
  short_text: string;
  long_text: string;
  other_motive?: string | null;
}

export interface PriceMove {
  id: string;
  ticker: string;
  start_at: Date;
  start_variance?: number | null;
  end_at?: Date | null;
  end_variance?: number | null;
  price_before?: number | null;
  price_after?: number | null;
  price_delta?: number | null;
  price_delta_pct?: number | null;
  bounce_back?: 'no' | 'yes' | 'partial' | null;
  created_at?: Date;
  updated_at?: Date;
}

export interface EventGroup {
  id: string;
  short_text: string;
  long_text?: string | null;
  group_type?: string | null;
  start_at?: Date | null;
  end_at?: Date | null;
  created_at?: Date;
  updated_at?: Date;
}

export interface Actor {
  id: string;
  name: string;
  entity_type: 'person' | 'organisation' | 'regulator' | 'verifier';
  credibility?: 'high' | 'medium' | 'low' | 'unknown' | null;
  bio?: string | null;
  created_at?: Date;
  updated_at?: Date;
}

export interface Link {
  id: string;
  from_id: string;
  from_type: 'mover' | 'price_move' | 'event_group' | 'actor';
  to_id: string;
  to_type: 'mover' | 'price_move' | 'event_group' | 'actor';
  type: 'triggered_by' | 'in_response_to' | 'in_anticipation_of' | 'member_of' | 'friend_of' | 'motivated_by' | 'involves';
  skew?: 'positive' | 'negative' | 'neutral' | 'mixed' | null;
  confidence?: number | null;
  created_by?: string | null;
  created_at?: Date;
  updated_at?: Date;
}

export interface Source {
  id: string;
  target_id: string;
  target_type: 'mover' | 'verified';
  url: string;
  source_type?: 'article' | 'tweet' | 'filing' | 'video' | null;
  title?: string | null;
  published_at?: Date | null;
  created_at?: Date;
}

/** Display names for `created_by` / `updated_by` / `verified_by`. Actor ids stay off public rows. */
export interface PublicAuditNames {
  created_by_name: string | null;
  updated_by_name: string | null;
  verified_by_name: string | null;
}

/** Public v3 rows omit `staging`, `staging_note`, Clerk ids, and actor ids. */
export interface PublicMover extends PublicAuditNames {
  id: string;
  content_hash: string | null;
  start_at: Date;
  start_variance: number | null;
  end_at: Date | null;
  end_variance: number | null;
  short_text: string;
  long_text: string;
  type: string;
  num_views: number | null;
  potential_impact: Mover['potential_impact'];
  perceived_impact_pathway: string | null;
  who_benefits: string | null;
  is_commentary: boolean;
  is_forecast: boolean;
  created_at: Date;
  updated_at: Date | null;
}

export interface PublicVerified extends PublicAuditNames {
  id: string;
  id_mover: string;
  confidence: number;
  conclusion: 'confirmed' | 'refuted' | 'inconclusive' | 'pending';
  short_text: string;
  long_text: string;
  other_motive: string | null;
  verified_at: Date;
}

/** Latest live check plus the full live history, newest first. */
export interface PublicVerificationLookup {
  latest: PublicVerified | null;
  history: PublicVerified[];
}

export interface PublicPriceMove extends PublicAuditNames {
  id: string;
  ticker: string;
  start_at: Date;
  start_variance: number | null;
  end_at: Date | null;
  end_variance: number | null;
  price_before: number | null;
  price_after: number | null;
  price_delta: number | null;
  price_delta_pct: number | null;
  bounce_back: 'yes' | 'partial' | 'no' | null;
}

export interface PublicEventGroup extends PublicAuditNames {
  id: string;
  short_text: string;
  long_text: string | null;
  group_type: string | null;
  start_at: Date;
  end_at: Date;
}

export interface PublicActor extends PublicAuditNames {
  id: string;
  name: string | null;
  entity_type: string;
  tags: string[];
  credibility: string | null;
  bio: string | null;
}

export interface PublicEdge extends PublicAuditNames {
  id: string;
  from_id: string;
  from_type: string;
  to_id: string;
  to_type: string;
  type: string;
  skew: string | null;
  confidence: number | null;
  context_title: string | null;
  context_at: Date | null;
}

export interface PublicSource extends PublicAuditNames {
  id: string;
  url: string;
  publisher: string | null;
  source_type: string | null;
  title: string | null;
  published_at: Date | null;
}

export interface PendingSubmission {
  id: string;
  submitter_id: string;
  submitted_at?: Date;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by?: string | null;
  reviewed_at?: Date | null;
  rejection_reason?: string | null;
  short_text: string;
  long_text: string;
  type: string;
  start_at: Date;
  source_urls?: string[] | null;
  submitter_email?: string | null;
  submitter_name?: string | null;
  submitter_category?: string | null;
  submission_kind?: string | null;
  payload_json?: string | null;
  created_at?: Date;
}

export interface LatestVerification extends Verified {
  row_num?: number;
}

export interface CausalChainNode {
  id: string;
  short_text: string;
  start_at: Date;
  depth: number;
}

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

function toOptionalNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = toNumber(v);
  return Number.isFinite(n) ? n : null;
}

function toOptionalString(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function toBooleanFlag(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1' || v === 1n;
}

function toStringList(value: unknown): string[] | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === 'object' && value !== null && 'items' in value) {
    const items = (value as { items?: unknown }).items;
    if (Array.isArray(items)) return items.map((item) => String(item));
  }
  return null;
}

function toDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Public movers reads stay inside 1..500. Non-finite input uses the default of 100. */
/** Newest check first, using the same tie-break as the timeline mapper. */
function sortPublicVerified(rows: PublicVerified[]): PublicVerified[] {
  return rows.slice().sort((a, b) =>
    compareVerificationLatest(
      { id: a.id, verifiedAtMs: a.verified_at.getTime() },
      { id: b.id, verifiedAtMs: b.verified_at.getTime() }
    )
  );
}

function clampMoversLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 100;
  return Math.min(500, Math.max(1, Math.trunc(limit)));
}

/** An edge endpoint is public only when that node exists and `staging IS NULL`. */
function liveEndpointSql(idExpr: string, typeExpr: string): string {
  return `(
    (${typeExpr} = 'mover' AND EXISTS (SELECT 1 FROM movers n WHERE n.id = ${idExpr} AND n.staging IS NULL))
    OR (${typeExpr} = 'price_move' AND EXISTS (SELECT 1 FROM price_move n WHERE n.id = ${idExpr} AND n.staging IS NULL))
    OR (${typeExpr} = 'event_group' AND EXISTS (SELECT 1 FROM event_groups n WHERE n.id = ${idExpr} AND n.staging IS NULL))
    OR (${typeExpr} = 'actor' AND EXISTS (SELECT 1 FROM actors n WHERE n.id = ${idExpr} AND n.staging IS NULL))
    OR (${typeExpr} = 'verified' AND EXISTS (SELECT 1 FROM verified n WHERE n.id = ${idExpr} AND n.staging IS NULL))
    OR (${typeExpr} = 'source' AND EXISTS (SELECT 1 FROM sources n WHERE n.id = ${idExpr} AND n.staging IS NULL))
  )`;
}

const PUBLIC_EDGE_WHERE = `e.staging IS NULL
  AND ${liveEndpointSql('e.from_id', 'e.from_type')}
  AND ${liveEndpointSql('e.to_id', 'e.to_type')}`;

/** A verification is public only when it is live and its mover exists and is live. */
const PUBLIC_VERIFIED_WHERE = `v.staging IS NULL
  AND EXISTS (SELECT 1 FROM movers m WHERE m.id = v.id_mover AND m.staging IS NULL)`;

/** Resolve audit actor ids to display names. Missing or staged actors become null, never the raw id. */
function auditNameJoins(alias: string): string {
  return `
    LEFT JOIN actors creator ON creator.id = ${alias}.created_by AND creator.staging IS NULL
    LEFT JOIN actors updater ON updater.id = ${alias}.updated_by AND updater.staging IS NULL
    LEFT JOIN actors verifier ON verifier.id = ${alias}.verified_by AND verifier.staging IS NULL`;
}

const AUDIT_NAME_SELECT = `creator.name AS created_by_name,
              updater.name AS updated_by_name,
              verifier.name AS verified_by_name`;

/** Public display name, or null when the actor is missing, staged, or named like an email. */
function publicDisplayName(value: unknown): string | null {
  const name = toOptionalString(value);
  if (name === null || isPrivateDisplayName(name)) return null;
  return name;
}

function publicText(value: unknown): string {
  return redactPublicEmails(String(value ?? ''));
}

function publicOptionalText(value: unknown): string | null {
  return redactPublicEmailsOrNull(toOptionalString(value));
}

function auditNames(row: Record<string, unknown>): PublicAuditNames {
  return {
    created_by_name: publicDisplayName(row.created_by_name),
    updated_by_name: publicDisplayName(row.updated_by_name),
    verified_by_name: publicDisplayName(row.verified_by_name),
  };
}

const V3_EDITORIAL_TABLES = [
  'actors',
  'movers',
  'verified',
  'price_move',
  'event_groups',
  'sources',
  'edges',
] as const;

/** Convert a DuckDB timestamp value to ISO string format for re-insertion. */
function toIsoTimestamp(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export class DuckDbStore implements PriceBarStore {
  #backend: DbBackend;
  #database: string;
  #target: string;
  readonly #token: string | undefined;
  readonly #configError: string | undefined;
  readonly #autoSelectLatestClone: boolean;
  readonly #createInstance: CreateInstance;
  readonly #now: () => number;
  readonly #healthTtlMs: number;
  readonly #healthTimeoutMs: number;
  readonly #cooldownMs: number;
  readonly #warn: (message: string) => void;

  #autoSelected = false;
  #autoSelectWarning: string | undefined;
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
  #inTransaction = false;
  /** Set on connect: v3 when any v3 marker is present, otherwise the v2 bootstrap schema. */
  #schema: 'v2' | 'v3' = 'v2';

  constructor(config: DuckDbStoreConfig = resolveDuckDbConfig(), deps: DuckDbStoreDeps = {}) {
    this.#backend = config.backend;
    this.#database = config.database;
    this.#target = config.target;
    this.#token = config.token;
    this.#configError = config.configError;
    this.#autoSelectLatestClone = Boolean(config.autoSelectLatestClone);
    this.#createInstance = deps.createInstance ?? defaultCreateInstance;
    this.#now = deps.now ?? (() => Date.now());
    this.#healthTtlMs = deps.healthTtlMs ?? HEALTH_CACHE_TTL_MS;
    this.#healthTimeoutMs = deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
    this.#cooldownMs = deps.reconnectCooldownMs ?? RECONNECT_COOLDOWN_MS;
    this.#warn = deps.warn ?? ((m) => console.warn(m));
  }

  get backend(): DbBackend {
    return this.#backend;
  }

  get database(): string {
    return this.#database;
  }

  /** Never serializes connection details. */
  toJSON(): { backend: DbBackend; database: string; connected: boolean } {
    return { backend: this.#backend, database: this.#database, connected: this.isConnected() };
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

  async #openTarget(backend: DbBackend, target: string): Promise<InstanceLike> {
    if (backend === 'duckdb-local') {
      fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
    }
    if (backend !== 'motherduck') return this.#createInstance(target);
    try {
      return await this.#createInstance(target, { motherduck_token: this.#token ?? '' });
    } catch (err) {
      // Older bindings only accept the token as a connection-string parameter.
      if (!/not recognized|unrecognized/i.test(err instanceof Error ? err.message : String(err))) throw err;
      const url = target + '?motherduck_token=' + encodeURIComponent(this.#token ?? '');
      return this.#createInstance(url);
    }
  }

  async #resolveAutoSelectedClone(): Promise<void> {
    const account = await this.#openTarget('motherduck', 'md:');
    let conn: ConnectionLike | null = null;
    try {
      conn = await account.connect();
      const result = await conn.runAndReadAll('SHOW DATABASES');
      const names = extractDatabaseNames(result.getRowObjectsJS());
      const latest = pickLatestTimestampedClone(names, DEFAULT_MOTHERDUCK_DB);
      if (latest) {
        this.#backend = 'motherduck';
        this.#database = latest.name;
        this.#target = 'md:' + latest.name;
        this.#autoSelected = true;
        this.#autoSelectWarning =
          `No MOTHERDUCK_DB or DUCKDB_PATH set; auto-selected latest MotherDuck clone "${latest.name}". ` +
          `Set MOTHERDUCK_DB=${latest.name} in your environment variables to pin it.`;
      } else {
        this.#backend = 'duckdb-memory';
        this.#database = ':memory:';
        this.#target = ':memory:';
        this.#autoSelected = true;
        this.#autoSelectWarning =
          'No MOTHERDUCK_DB or DUCKDB_PATH set and no timestamped MotherDuck clone exists yet; ' +
          'falling back to :memory:. Run "npm run db:clone" to create a dev/test clone.';
      }
      this.#warn('[duckdb-store] ' + this.#autoSelectWarning);
    } finally {
      try {
        conn?.closeSync();
      } catch {
        /* already closed */
      }
      try {
        account.closeSync();
      } catch {
        /* already closed */
      }
    }
  }

  async #connect(): Promise<void> {
    if (this.#configError) throw new Error(this.#configError);
    if (this.#autoSelectLatestClone && !this.#autoSelected) {
      await this.#resolveAutoSelectedClone();
    }
    const instance = await this.#openTarget(this.#backend, this.#target);
    this.#instance = instance;
    this.#read = await instance.connect();
    this.#write = await instance.connect();
    // Any v3 marker means this is not a v2 database. Applying v2 DDL would
    // CREATE TABLE links and otherwise treat v3 tables as the old shape.
    // A partial v3 rebuild fails closed and is left unchanged.
    if (await this.#looksLikeV3()) {
      await this.#requireCompleteV3();
      this.#schema = 'v3';
      await this.#write.run(PRICE_BARS_DDL);
      await this.#ensurePriceBarVolumeColumn();
      await this.#ensureMoverCommentaryColumns();
      await this.#ensureActorTickerColumn();
    } else {
      this.#schema = 'v2';
      for (const ddl of ALL_DDL) {
        await this.#write.run(ddl);
      }
      await this.#ensurePriceBarVolumeColumn();
      await this.#write.run(
        'ALTER TABLE movers ADD COLUMN IF NOT EXISTS perceived_impact_pathway VARCHAR'
      );
      await this.#ensureMoverCommentaryColumns();
      for (const column of PENDING_SUBMISSION_ATTRIBUTION_COLUMNS) {
        await this.#write.run(
          `ALTER TABLE pending_submissions ADD COLUMN IF NOT EXISTS ${column} VARCHAR`
        );
      }
      await this.#migrateMoversLegacyColumns();
      await this.#migratePriceMoveColumns();
      for (const indexDdl of ALL_INDEX_DDL) {
        await this.#write.run(indexDdl);
      }
    }
    await this.#read.runAndReadAll('SELECT 1 AS ok');
  }

  async #tableExists(name: string): Promise<boolean> {
    const write = this.#write as ConnectionLike;
    const result = await write.runAndReadAll(
      `SELECT 1 AS ok FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_name = $1`,
      [name]
    );
    return result.getRowObjectsJS().length > 0;
  }

  /** Add actors.ticker on v3 databases created before that column existed. */
  async #ensureActorTickerColumn(): Promise<void> {
    const write = this.#write as ConnectionLike;
    await write.run('ALTER TABLE actors ADD COLUMN IF NOT EXISTS ticker VARCHAR');
  }

  /** Add price_bars.volume on databases created before the chart volume pane (#172). */
  async #ensurePriceBarVolumeColumn(): Promise<void> {
    const write = this.#write as ConnectionLike;
    await write.run('ALTER TABLE price_bars ADD COLUMN IF NOT EXISTS volume DOUBLE');
  }

  /** Add #120 / #139 mover columns on databases created before those columns existed. */
  async #ensureMoverCommentaryColumns(): Promise<void> {
    const write = this.#write as ConnectionLike;
    await write.run('ALTER TABLE movers ADD COLUMN IF NOT EXISTS who_benefits VARCHAR');
    await write.run(
      'ALTER TABLE movers ADD COLUMN IF NOT EXISTS is_commentary BOOLEAN DEFAULT false'
    );
    await write.run(
      'ALTER TABLE movers ADD COLUMN IF NOT EXISTS is_forecast BOOLEAN DEFAULT false'
    );
  }

  async #columnExists(table: string, column: string): Promise<boolean> {
    const write = this.#write as ConnectionLike;
    const result = await write.runAndReadAll(
      `SELECT 1 AS ok FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      [table, column]
    );
    return result.getRowObjectsJS().length > 0;
  }

  /** True when the database already shows a v3 shape, including a partial rebuild. */
  async #looksLikeV3(): Promise<boolean> {
    if (await this.#tableExists('edges')) return true;
    if (await this.#columnExists('movers', 'staging')) return true;
    if (await this.#columnExists('sources', 'publisher')) return true;
    if (await this.#columnExists('verified', 'id')) return true;
    if (await this.#columnExists('actors', 'staging')) return true;
    return false;
  }

  /** Refuse to serve or rewrite a v3 database that is missing required tables or columns. */
  async #requireCompleteV3(): Promise<void> {
    for (const table of V3_EDITORIAL_TABLES) {
      if (!(await this.#tableExists(table))) {
        throw new Error('incomplete v3 schema');
      }
    }
    if (!(await this.#columnExists('movers', 'staging'))) {
      throw new Error('incomplete v3 schema');
    }
  }

  #requireV3(): void {
    if (this.#schema !== 'v3') throw new Error('public v3 reads require a v3 database');
  }

  /**
   * Idempotent migration: drop legacy `person`, `person_cred`, `org` columns from `movers` table.
   * These columns were removed in PR #53; existing MotherDuck tables may still have them.
   * DuckDB's `DROP COLUMN IF EXISTS` is not supported, so we check `information_schema.columns` first.
   * Must run BEFORE indexes are created to avoid dependency errors.
   * Aborts if any legacy column contains non-null data to prevent silent data loss.
   */
  async #migrateMoversLegacyColumns(): Promise<void> {
    const write = this.#write as ConnectionLike;
    const read = this.#read as ConnectionLike;

    const hasLegacyCols = await read.runAndReadAll(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_schema = current_schema() 
         AND table_name = 'movers' 
         AND column_name IN ('person', 'person_cred', 'org')`
    );
    const presentCols = hasLegacyCols.getRowObjectsJS().map((r) => String(r.column_name));
    if (presentCols.length === 0) return;

    for (const col of presentCols) {
      const nonNullCheck = await read.runAndReadAll(
        `SELECT COUNT(*) AS cnt FROM movers WHERE "${col}" IS NOT NULL`
      );
      const nonNullCount = Number(nonNullCheck.getRowObjectsJS()[0]?.cnt ?? 0);
      if (nonNullCount > 0) {
        this.#warn(
          `[duckdb-store] Legacy column "${col}" contains ${nonNullCount} non-null rows; ` +
          `migration aborted to prevent data loss. Migrate data to actors/links tables first.`
        );
        return;
      }
    }

    for (const idx of MOVERS_INDEX_DDL) {
      const indexName = idx.match(/CREATE INDEX IF NOT EXISTS (\w+)/)?.[1];
      if (indexName) {
        await write.run(`DROP INDEX IF EXISTS ${indexName}`);
      }
    }

    for (const col of presentCols) {
      await write.run(`ALTER TABLE movers DROP COLUMN "${col}"`);
    }
  }

  /**
   * Idempotent migration for the price_move sheet edit.
   * Adds `price_delta`, `price_delta_pct`, and `bounce_back` when missing.
   * Copies legacy `pct_move` into `price_delta_pct` where the new column is still null,
   * then drops `pct_move` once every legacy value is preserved there.
   * If a row already has a different `price_delta_pct`, the legacy column stays so that
   * value is not discarded. Column lookup is scoped to `current_schema()`.
   */
  async #migratePriceMoveColumns(): Promise<void> {
    const write = this.#write as ConnectionLike;
    const read = this.#read as ConnectionLike;
    await write.run('ALTER TABLE price_move ADD COLUMN IF NOT EXISTS price_delta DOUBLE');
    await write.run('ALTER TABLE price_move ADD COLUMN IF NOT EXISTS price_delta_pct DOUBLE');
    await write.run('ALTER TABLE price_move ADD COLUMN IF NOT EXISTS bounce_back VARCHAR');

    const hasLegacy = await read.runAndReadAll(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'price_move'
         AND column_name = 'pct_move'`
    );
    if (hasLegacy.getRowObjectsJS().length === 0) return;

    await write.run(
      `UPDATE price_move
       SET price_delta_pct = pct_move
       WHERE price_delta_pct IS NULL AND pct_move IS NOT NULL`
    );

    const conflictCheck = await read.runAndReadAll(
      `SELECT COUNT(*) AS cnt FROM price_move
       WHERE pct_move IS NOT NULL
         AND (price_delta_pct IS NULL OR price_delta_pct <> pct_move)`
    );
    const conflictCount = toNumber(conflictCheck.getRowObjectsJS()[0]?.cnt ?? 0);
    if (conflictCount > 0) {
      this.#warn(
        `[duckdb-store] Legacy column "pct_move" has ${conflictCount} row(s) whose price_delta_pct ` +
          `does not match pct_move after backfill; leaving pct_move in place so those values are not dropped.`
      );
      return;
    }

    for (const idx of PRICE_MOVE_INDEX_DDL) {
      const indexName = idx.match(/CREATE INDEX IF NOT EXISTS (\w+)/)?.[1];
      if (indexName) {
        await write.run(`DROP INDEX IF EXISTS ${indexName}`);
      }
    }
    await write.run('ALTER TABLE price_move DROP COLUMN "pct_move"');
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

  async #beginTxnIfNeeded(write: ConnectionLike): Promise<void> {
    if (!this.#inTransaction) {
      await write.run('BEGIN TRANSACTION');
    }
  }

  async #commitIfNeeded(write: ConnectionLike): Promise<void> {
    if (!this.#inTransaction) {
      await write.run('COMMIT');
      this.#healthCache = null;
    }
  }

  async #rollbackIfNeeded(write: ConnectionLike): Promise<void> {
    if (!this.#inTransaction) {
      try {
        await write.run('ROLLBACK');
      } catch {
        /* transaction already aborted */
      }
    }
  }

  /**
   * Enqueue a write operation on the write chain.
   * When already inside a transaction (runInTransaction), executes immediately
   * to avoid deadlock. Otherwise, queues on #writeChain for serialization.
   */
  #enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#inTransaction) {
      return fn();
    }
    const result = this.#writeChain.then(fn, fn);
    this.#writeChain = result.catch(() => undefined) as Promise<unknown>;
    return result;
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
    const base = (): Pick<DbHealth, 'backend' | 'database' | 'autoSelected' | 'warning'> => ({
      backend: this.#backend,
      database: this.#database,
      ...(this.#autoSelected
        ? {
            autoSelected: true,
            ...(this.#autoSelectWarning ? { warning: this.#autoSelectWarning } : {}),
          }
        : {}),
    });
    const down = (error: string): DbHealth => ({ ...base(), connected: false, error });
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
      const value: DbHealth = { ...base(), connected: true, barCount: toNumber(count.getRowObjectsJS()[0]?.n) };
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
        'SELECT ts_ms, close, volume, source, fetched_at FROM price_bars ' +
          'WHERE ticker = $1 AND "interval" = $2 AND ts_ms BETWEEN $3 AND $4 ORDER BY ts_ms',
        [ticker, interval, BigInt(Math.floor(fromMs)), BigInt(Math.ceil(toMs))]
      );
      const t: number[] = [];
      const c: number[] = [];
      const v: number[] = [];
      let sawVolume = false;
      let source: string | null = null;
      let latest: number | null = null;
      for (const row of result.getRowObjectsJS()) {
        t.push(toNumber(row.ts_ms));
        c.push(toNumber(row.close));
        const volume = row.volume === null || row.volume === undefined ? Number.NaN : toNumber(row.volume);
        v.push(volume);
        if (Number.isFinite(volume) && volume >= 0) sawVolume = true;
        const fetched = toNumber(row.fetched_at);
        if (latest === null || fetched >= latest) {
          latest = fetched;
          source = String(row.source);
        }
      }
      return sawVolume
        ? { t, c, v: v.map((volume) => (Number.isFinite(volume) && volume >= 0 ? volume : 0)), source, latestFetchedAtMs: latest }
        : { t, c, source, latestFetchedAtMs: latest };
    } catch (err) {
      throw new Error(this.#clean(err));
    }
  }

  async upsertBars(
    ticker: string,
    interval: string,
    bars: { t: number[]; c: number[]; v?: number[] },
    source: string,
    fetchedAtMs: number
  ): Promise<number> {
    // De-duplicate by timestamp (last write wins) and drop non-finite values.
    const byTs = new Map<number, { close: number; volume: number | null }>();
    const n = Math.min(bars.t.length, bars.c.length);
    const hasVolume = Array.isArray(bars.v);
    for (let i = 0; i < n; i++) {
      const ts = bars.t[i]!;
      const close = bars.c[i]!;
      if (!Number.isFinite(ts) || !Number.isFinite(close)) continue;
      const rawVolume = hasVolume ? bars.v![i] : undefined;
      const volume =
        rawVolume !== undefined && Number.isFinite(rawVolume) && rawVolume >= 0 ? rawVolume : null;
      byTs.set(Math.trunc(ts), { close, volume });
    }
    if (byTs.size === 0) return 0;
    this.#requireRead();
    const write = this.#write as ConnectionLike;
    const entries = [...byTs.entries()].sort((a, b) => a[0] - b[0]);

    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (let i = 0; i < entries.length; i += UPSERT_CHUNK_SIZE) {
          const chunk = entries.slice(i, i + UPSERT_CHUNK_SIZE);
          await write.run(
            'INSERT OR REPLACE INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at) ' +
              'SELECT $1, $2, u.ts, u.close, u.volume, $6, $7 FROM (SELECT UNNEST($3) AS ts, UNNEST($4) AS close, UNNEST($5) AS volume) u',
            [
              ticker,
              interval,
              listValue(chunk.map(([ts]) => BigInt(ts))),
              listValue(chunk.map(([, row]) => row.close)),
              listValue(chunk.map(([, row]) => row.volume)),
              source,
              BigInt(Math.trunc(fetchedAtMs)),
            ],
            [VARCHAR, VARCHAR, LIST(BIGINT), LIST(DOUBLE), LIST(DOUBLE), VARCHAR, BIGINT]
          );
        }
        await this.#commitIfNeeded(write);
        return entries.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /**
   * Get the latest bar timestamp for a ticker and interval (for delta-fetch).
   * Returns null if no bars are stored or the store is not connected.
   */
  async getLatestBarTimestamp(ticker: string, interval: string): Promise<number | null> {
    if (!this.isConnected()) return null;
    try {
      const read = this.#requireRead();
      const result = await read.runAndReadAll(
        'SELECT MAX(ts_ms) AS max_ts FROM price_bars WHERE ticker = $1 AND "interval" = $2',
        [ticker, interval]
      );
      const row = result.getRowObjectsJS()[0];
      const maxTs = row?.max_ts;
      return maxTs !== null && maxTs !== undefined ? toNumber(maxTs) : null;
    } catch {
      return null;
    }
  }

  /**
   * Get the latest bar timestamps for multiple tickers and an interval (for batch delta-fetch).
   * Returns a map of ticker -> latest timestamp (or null if no bars stored).
   */
  async getLatestBarTimestamps(
    tickers: readonly string[],
    interval: string
  ): Promise<Map<string, number | null>> {
    const result = new Map<string, number | null>();
    for (const ticker of tickers) result.set(ticker, null);
    if (!this.isConnected() || tickers.length === 0) return result;
    try {
      const read = this.#requireRead();
      const rows = await read.runAndReadAll(
        'SELECT ticker, MAX(ts_ms) AS max_ts FROM price_bars WHERE "interval" = $1 GROUP BY ticker',
        [interval]
      );
      for (const row of rows.getRowObjectsJS()) {
        const ticker = String(row.ticker);
        const maxTs = row.max_ts;
        if (tickers.includes(ticker) && maxTs !== null && maxTs !== undefined) {
          result.set(ticker, toNumber(maxTs));
        }
      }
    } catch {
      // Fall back to null for all tickers on error
    }
    return result;
  }

  /**
   * Batch upsert movers using transactional DELETE + INSERT to work with secondary indexes.
   * Preserves `created_at` on existing rows.
   * Returns the number of rows upserted.
   */
  async upsertMovers(movers: readonly Mover[]): Promise<number> {
    if (movers.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (let i = 0; i < movers.length; i += UPSERT_CHUNK_SIZE) {
          const chunk = movers.slice(i, i + UPSERT_CHUNK_SIZE);
          for (const m of chunk) {
            const existing = await read.runAndReadAll(
              'SELECT created_at FROM movers WHERE id = $1',
              [m.id]
            );
            const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
            await write.run('DELETE FROM movers WHERE id = $1', [m.id]);
            const createdAt = toIsoTimestamp(existingCreatedAt) ?? (m.created_at?.toISOString() ?? null);
            await write.run(
              `INSERT INTO movers (id, content_hash, start_at, start_variance, end_at, end_variance,
               short_text, long_text, type, num_views, potential_impact, perceived_impact_pathway,
               who_benefits, is_commentary, is_forecast, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, COALESCE($16, now()), now())`,
              [
                m.id, m.content_hash ?? null, m.start_at.toISOString(), m.start_variance ?? null,
                m.end_at?.toISOString() ?? null, m.end_variance ?? null, m.short_text, m.long_text,
                m.type, m.num_views ?? null, m.potential_impact ?? null,
                m.perceived_impact_pathway ?? null, m.who_benefits ?? null, m.is_commentary === true,
                m.is_forecast === true, createdAt,
              ]
            );
          }
        }
        await this.#commitIfNeeded(write);
        return movers.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /**
   * Replace verified rows for each incoming mover, then insert.
   * A changed `created_at` must not leave the previous row in place.
   * Returns the number of rows inserted.
   */
  async insertVerified(rows: readonly Verified[]): Promise<number> {
    if (rows.length === 0) return 0;
    this.#requireRead();
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        const moverIds: string[] = [];
        const seen = new Set<string>();
        for (const row of rows) {
          if (seen.has(row.id_mover)) continue;
          seen.add(row.id_mover);
          moverIds.push(row.id_mover);
        }
        for (const idMover of moverIds) {
          await write.run('DELETE FROM verified WHERE id_mover = $1', [idMover]);
        }
        for (const v of rows) {
          await write.run(
            `INSERT INTO verified (id_mover, id_verifier, created_at, verified_by, confidence, conclusion, short_text, long_text, other_motive)
             VALUES ($1, $2, COALESCE($3, now()), $4, $5, $6, $7, $8, $9)`,
            [
              v.id_mover, v.id_verifier, v.created_at?.toISOString() ?? null, v.verified_by,
              v.confidence, v.conclusion, v.short_text, v.long_text, v.other_motive ?? null,
            ]
          );
        }
        await this.#commitIfNeeded(write);
        return rows.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /**
   * Query the latest verification per mover using QUALIFY ROW_NUMBER().
   * Optionally filter by conclusion.
   */
  async getLatestVerifications(options?: {
    conclusions?: readonly ('confirmed' | 'refuted' | 'inconclusive' | 'pending')[];
    limit?: number;
  }): Promise<LatestVerification[]> {
    const read = this.#requireRead();
    const conclusions = options?.conclusions;
    const limit = options?.limit ?? 100;
    let sql = `
      SELECT id_mover, id_verifier, created_at, verified_by, confidence, conclusion, short_text, long_text, other_motive
      FROM verified
    `;
    const params: unknown[] = [];
    if (conclusions && conclusions.length > 0) {
      sql += ` WHERE conclusion IN (${conclusions.map((_, i) => `$${i + 1}`).join(', ')})`;
      params.push(...conclusions);
    }
    sql += `
      QUALIFY ROW_NUMBER() OVER (PARTITION BY id_mover ORDER BY created_at DESC) = 1
      ORDER BY created_at DESC
      LIMIT $${params.length + 1}
    `;
    params.push(limit);
    try {
      const result = await read.runAndReadAll(sql, params);
      return result.getRowObjectsJS().map((row) => ({
        id_mover: String(row.id_mover),
        id_verifier: String(row.id_verifier),
        created_at: new Date(String(row.created_at)),
        verified_by: String(row.verified_by),
        confidence: toNumber(row.confidence),
        conclusion: String(row.conclusion) as 'confirmed' | 'refuted' | 'inconclusive' | 'pending',
        short_text: String(row.short_text),
        long_text: String(row.long_text),
        other_motive: row.other_motive ? String(row.other_motive) : null,
      }));
    } catch (err) {
      throw new Error(this.#clean(err));
    }
  }

  /** Batch upsert price_move rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertPriceMoves(moves: readonly PriceMove[]): Promise<number> {
    if (moves.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const pm of moves) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM price_move WHERE id = $1',
            [pm.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM price_move WHERE id = $1', [pm.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (pm.created_at?.toISOString() ?? null);
          await write.run(
            `INSERT INTO price_move (id, ticker, start_at, start_variance, end_at, end_variance,
             price_before, price_after, price_delta, price_delta_pct, bounce_back, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12, now()), now())`,
            [
              pm.id, pm.ticker, pm.start_at.toISOString(), pm.start_variance ?? null,
              pm.end_at?.toISOString() ?? null, pm.end_variance ?? null,
              pm.price_before ?? null, pm.price_after ?? null,
              pm.price_delta ?? null, pm.price_delta_pct ?? null, pm.bounce_back ?? null,
              createdAt,
            ]
          );
        }
        await this.#commitIfNeeded(write);
        return moves.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Batch upsert event_groups rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertEventGroups(groups: readonly EventGroup[]): Promise<number> {
    if (groups.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const g of groups) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM event_groups WHERE id = $1',
            [g.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM event_groups WHERE id = $1', [g.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (g.created_at?.toISOString() ?? null);
          await write.run(
            `INSERT INTO event_groups (id, short_text, long_text, group_type, start_at, end_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now()), now())`,
            [
              g.id, g.short_text, g.long_text ?? null, g.group_type ?? null,
              g.start_at?.toISOString() ?? null, g.end_at?.toISOString() ?? null,
              createdAt,
            ]
          );
        }
        await this.#commitIfNeeded(write);
        return groups.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Batch upsert actors rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertActors(actors: readonly Actor[]): Promise<number> {
    if (actors.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const a of actors) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM actors WHERE id = $1',
            [a.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM actors WHERE id = $1', [a.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (a.created_at?.toISOString() ?? null);
          await write.run(
            `INSERT INTO actors (id, name, entity_type, credibility, bio, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()), now())`,
            [a.id, a.name, a.entity_type, a.credibility ?? null, a.bio ?? null, createdAt]
          );
        }
        await this.#commitIfNeeded(write);
        return actors.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Batch upsert links rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertLinks(links: readonly Link[]): Promise<number> {
    if (links.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const l of links) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM links WHERE id = $1',
            [l.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM links WHERE id = $1', [l.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (l.created_at?.toISOString() ?? null);
          await write.run(
            `INSERT INTO links (id, from_id, from_type, to_id, to_type, type, skew, confidence, created_by, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, now()), now())`,
            [
              l.id, l.from_id, l.from_type, l.to_id, l.to_type, l.type,
              l.skew ?? null, l.confidence ?? null, l.created_by ?? null, createdAt,
            ]
          );
        }
        await this.#commitIfNeeded(write);
        return links.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Batch upsert sources rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertSources(sources: readonly Source[]): Promise<number> {
    if (sources.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const s of sources) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM sources WHERE id = $1',
            [s.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM sources WHERE id = $1', [s.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (s.created_at?.toISOString() ?? null);
          await write.run(
            `INSERT INTO sources (id, target_id, target_type, url, source_type, title, published_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, now()))`,
            [
              s.id, s.target_id, s.target_type, s.url, s.source_type ?? null,
              s.title ?? null, s.published_at?.toISOString() ?? null, createdAt,
            ]
          );
        }
        await this.#commitIfNeeded(write);
        return sources.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Batch upsert pending_submissions rows using transactional DELETE + INSERT. Preserves `created_at`. */
  async upsertPendingSubmissions(submissions: readonly PendingSubmission[]): Promise<number> {
    if (submissions.length === 0) return 0;
    this.#requireRead();
    const read = this.#read as ConnectionLike;
    const write = this.#write as ConnectionLike;
    const run = async (): Promise<number> => {
      await this.#beginTxnIfNeeded(write);
      try {
        for (const sub of submissions) {
          const existing = await read.runAndReadAll(
            'SELECT created_at FROM pending_submissions WHERE id = $1',
            [sub.id]
          );
          const existingCreatedAt = existing.getRowObjectsJS()[0]?.created_at;
          await write.run('DELETE FROM pending_submissions WHERE id = $1', [sub.id]);
          const createdAt = toIsoTimestamp(existingCreatedAt) ?? (sub.created_at?.toISOString() ?? null);
          const sourceUrls = sub.source_urls && sub.source_urls.length > 0
            ? listValue(sub.source_urls)
            : null;
          const pendingValues = [
            sub.id, sub.submitter_id, sub.submitted_at?.toISOString() ?? null, sub.status,
            sub.reviewed_by ?? null, sub.reviewed_at?.toISOString() ?? null, sub.rejection_reason ?? null,
            sub.short_text, sub.long_text, sub.type, sub.start_at.toISOString(),
            sourceUrls, sub.submitter_email ?? null, sub.submitter_name ?? null,
            sub.submitter_category ?? null, sub.submission_kind ?? null, sub.payload_json ?? null,
            createdAt,
          ];
          if (this.#schema === 'v3') {
            await write.run(
              `INSERT INTO pending_submissions (id, submitter_id, submitted_at, status, reviewed_by, reviewed_at,
               rejection_reason, short_text, long_text, type, start_at, source_urls,
               submitter_email, submitter_name, submitter_category, submission_kind, payload_json, created_at, created_by)
               VALUES ($1, $2, COALESCE($3, now()), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, COALESCE($18, now()), $19)`,
              [...pendingValues, PENDING_SUBMISSION_CREATED_BY]
            );
          } else {
            await write.run(
              `INSERT INTO pending_submissions (id, submitter_id, submitted_at, status, reviewed_by, reviewed_at,
               rejection_reason, short_text, long_text, type, start_at, source_urls,
               submitter_email, submitter_name, submitter_category, submission_kind, payload_json, created_at)
               VALUES ($1, $2, COALESCE($3, now()), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, COALESCE($18, now()))`,
              pendingValues
            );
          }
        }
        await this.#commitIfNeeded(write);
        return submissions.length;
      } catch (err) {
        await this.#rollbackIfNeeded(write);
        throw new Error(this.#clean(err));
      }
    };
    return this.#enqueueWrite(run);
  }

  /** Read one moderation row, including verified visitor attribution. */
  async getPendingSubmission(id: string): Promise<PendingSubmission | null> {
    const read = this.#requireRead();
    const result = await read.runAndReadAll(
      `SELECT id, submitter_id, submitted_at, status, reviewed_by, reviewed_at, rejection_reason,
              short_text, long_text, type, start_at, source_urls,
              submitter_email, submitter_name, submitter_category, submission_kind, payload_json, created_at
       FROM pending_submissions
       WHERE id = $1`,
      [id]
    );
    const row = result.getRowObjectsJS()[0];
    if (!row) return null;
    const status = String(row.status ?? 'pending');
    const normalizedStatus = status === 'approved' || status === 'rejected' ? status : 'pending';
    return {
      id: String(row.id),
      submitter_id: String(row.submitter_id ?? ''),
      submitted_at: toDate(row.submitted_at) ?? undefined,
      status: normalizedStatus,
      reviewed_by: toOptionalString(row.reviewed_by),
      reviewed_at: toDate(row.reviewed_at),
      rejection_reason: toOptionalString(row.rejection_reason),
      short_text: String(row.short_text ?? ''),
      long_text: String(row.long_text ?? ''),
      type: String(row.type ?? ''),
      start_at: toDate(row.start_at) ?? new Date(0),
      source_urls: toStringList(row.source_urls),
      submitter_email: toOptionalString(row.submitter_email),
      submitter_name: toOptionalString(row.submitter_name),
      submitter_category: toOptionalString(row.submitter_category),
      submission_kind: toOptionalString(row.submission_kind),
      payload_json: toOptionalString(row.payload_json),
      created_at: toDate(row.created_at) ?? undefined,
    };
  }

  /**
   * Multi-hop causal chain traversal using WITH RECURSIVE.
   * Finds all movers that transitively caused a given target (mover or price_move), up to maxDepth hops.
   * Uses list_contains for cycle protection.
   */
  async getCausalChain(
    targetId: string,
    targetType: 'mover' | 'price_move',
    options?: { maxDepth?: number; linkTypes?: readonly string[] }
  ): Promise<CausalChainNode[]> {
    const read = this.#requireRead();
    const maxDepth = options?.maxDepth ?? 5;
    const linkTypes = options?.linkTypes ?? ['triggered_by', 'in_response_to'];
    const linkTypePlaceholders = linkTypes.map((_, i) => `$${i + 3}`).join(', ');
    const maxDepthParam = `$${linkTypes.length + 3}`;
    const sql = `
      WITH RECURSIVE causal_chain AS (
        SELECT
          l.to_id AS mover_id,
          1 AS depth,
          [l.to_id] AS path
        FROM links l
        WHERE l.from_id = $1
          AND l.from_type = $2
          AND l.to_type = 'mover'
          AND l.type IN (${linkTypePlaceholders})

        UNION ALL

        SELECT
          l.to_id,
          cc.depth + 1,
          list_append(cc.path, l.to_id)
        FROM causal_chain cc
        JOIN links l
          ON l.from_id = cc.mover_id
         AND l.from_type = 'mover'
         AND l.to_type = 'mover'
         AND l.type IN (${linkTypePlaceholders})
        WHERE cc.depth < ${maxDepthParam}
          AND NOT list_contains(cc.path, l.to_id)
      )
      SELECT DISTINCT
        m.id,
        m.short_text,
        m.start_at,
        cc.depth
      FROM causal_chain cc
      JOIN movers m ON m.id = cc.mover_id
      ORDER BY cc.depth, m.start_at
    `;
    try {
      const result = await read.runAndReadAll(sql, [targetId, targetType, ...linkTypes, maxDepth]);
      return result.getRowObjectsJS().map((row) => ({
        id: String(row.id),
        short_text: String(row.short_text),
        start_at: new Date(String(row.start_at)),
        depth: toNumber(row.depth),
      }));
    } catch (err) {
      throw new Error(this.#clean(err));
    }
  }

  /**
   * Get the row count for a table (for health checks and diagnostics).
   */
  async getTableCount(
    table:
      | 'price_bars'
      | 'movers'
      | 'verified'
      | 'price_move'
      | 'event_groups'
      | 'actors'
      | 'links'
      | 'edges'
      | 'sources'
      | 'pending_submissions'
  ): Promise<number> {
    const read = this.#requireRead();
    const result = await read.runAndReadAll(`SELECT count(*) AS n FROM ${table}`);
    return toNumber(result.getRowObjectsJS()[0]?.n);
  }

  /** Counts for the seven editorial tables. Throws if the store is not connected. */
  async getV2TableCounts(): Promise<V2TableCounts> {
    const read = this.#requireRead();
    const conn = this.#inTransaction && this.#write ? this.#write : read;
    const sql =
      this.#schema === 'v3'
        ? `SELECT
             (SELECT count(*) FROM movers WHERE staging IS NULL) AS movers,
             (SELECT count(*) FROM verified v WHERE ${PUBLIC_VERIFIED_WHERE}) AS verified,
             (SELECT count(*) FROM price_move WHERE staging IS NULL) AS price_move,
             (SELECT count(*) FROM event_groups WHERE staging IS NULL) AS event_groups,
             (SELECT count(*) FROM actors WHERE staging IS NULL) AS actors,
             (SELECT count(*) FROM edges e WHERE ${PUBLIC_EDGE_WHERE}) AS edge_count,
             (SELECT count(*) FROM sources WHERE staging IS NULL) AS sources`
        : `SELECT
             (SELECT count(*) FROM movers) AS movers,
             (SELECT count(*) FROM verified) AS verified,
             (SELECT count(*) FROM price_move) AS price_move,
             (SELECT count(*) FROM event_groups) AS event_groups,
             (SELECT count(*) FROM actors) AS actors,
             (SELECT count(*) FROM links) AS edge_count,
             (SELECT count(*) FROM sources) AS sources`;
    const result = await conn.runAndReadAll(sql);
    const row = result.getRowObjectsJS()[0] ?? {};
    const counts: V2TableCounts = {
      movers: toNumber(row.movers ?? 0),
      verified: toNumber(row.verified ?? 0),
      price_move: toNumber(row.price_move ?? 0),
      event_groups: toNumber(row.event_groups ?? 0),
      actors: toNumber(row.actors ?? 0),
      sources: toNumber(row.sources ?? 0),
    };
    if (this.#schema === 'v3') counts.edges = toNumber(row.edge_count ?? 0);
    else counts.links = toNumber(row.edge_count ?? 0);
    return counts;
  }

  /**
   * Read public mover rows, newest `start_at` first.
   * `limit` is clamped to 1..500 (default 100). Only mover-table columns are returned.
   */
  async getMovers(limit = 100): Promise<Mover[]> {
    const read = this.#requireRead();
    const capped = clampMoversLimit(limit);
    const liveOnly = this.#schema === 'v3' ? 'WHERE staging IS NULL' : '';
    const result = await read.runAndReadAll(
      `SELECT id, content_hash, start_at, start_variance, end_at, end_variance,
              short_text, long_text, type, num_views, potential_impact, perceived_impact_pathway,
              who_benefits, is_commentary, is_forecast, created_at, updated_at
       FROM movers
       ${liveOnly}
       ORDER BY start_at DESC, id ASC
       LIMIT $1`,
      [capped]
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      content_hash: toOptionalString(row.content_hash),
      start_at: toDate(row.start_at) ?? new Date(0),
      start_variance: toOptionalNumber(row.start_variance),
      end_at: toDate(row.end_at),
      end_variance: toOptionalNumber(row.end_variance),
      short_text: String(row.short_text ?? ''),
      long_text: String(row.long_text ?? ''),
      type: String(row.type ?? ''),
      num_views: toOptionalNumber(row.num_views),
      potential_impact: toOptionalString(row.potential_impact) as Mover['potential_impact'],
      perceived_impact_pathway: toOptionalString(row.perceived_impact_pathway),
      who_benefits: toOptionalString(row.who_benefits),
      is_commentary: toBooleanFlag(row.is_commentary),
      is_forecast: toBooleanFlag(row.is_forecast),
      created_at: toDate(row.created_at) ?? undefined,
      updated_at: toDate(row.updated_at) ?? undefined,
    }));
  }

  /**
   * Live v3 mover rows with creator, updater and verifier display names.
   * Actor ids, Clerk ids and `staging_note` stay off the public read.
   */
  async getPublicMovers(limit = 100): Promise<PublicMover[]> {
    return this.#readPublicMovers(clampMoversLimit(limit));
  }

  /**
   * Every live public mover, for the site dataset. The public `/api/v3/movers`
   * route stays capped at 500; the timeline read must not drop older rows.
   */
  async getAllPublicMovers(): Promise<PublicMover[]> {
    return this.#readPublicMovers(null);
  }

  async #readPublicMovers(limit: number | null): Promise<PublicMover[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const limitSql = limit === null ? '' : ' LIMIT $1';
    const result = await read.runAndReadAll(
      `SELECT m.id, m.content_hash, m.start_at, m.start_variance, m.end_at, m.end_variance,
              m.short_text, m.long_text, m.type, m.num_views, m.potential_impact,
              m.perceived_impact_pathway, m.who_benefits, m.is_commentary, m.is_forecast, m.created_at, m.updated_at,
              ${AUDIT_NAME_SELECT}
       FROM movers m
       ${auditNameJoins('m')}
       WHERE m.staging IS NULL
       ORDER BY m.start_at DESC, m.id ASC${limitSql}`,
      limit === null ? [] : [limit]
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      content_hash: toOptionalString(row.content_hash),
      start_at: toDate(row.start_at) ?? new Date(0),
      start_variance: toOptionalNumber(row.start_variance),
      end_at: toDate(row.end_at),
      end_variance: toOptionalNumber(row.end_variance),
      short_text: publicText(row.short_text),
      long_text: publicText(row.long_text),
      type: String(row.type ?? ''),
      num_views: toOptionalNumber(row.num_views),
      potential_impact: toOptionalString(row.potential_impact) as Mover['potential_impact'],
      perceived_impact_pathway: publicOptionalText(row.perceived_impact_pathway),
      who_benefits: publicOptionalText(row.who_benefits),
      is_commentary: toBooleanFlag(row.is_commentary),
      is_forecast: toBooleanFlag(row.is_forecast),
      created_at: toDate(row.created_at) ?? new Date(0),
      updated_at: toDate(row.updated_at),
      ...auditNames(row),
    }));
  }

  /**
   * Live v3 verification rows whose mover is also live.
   * A live verification of a staged or missing mover is hidden.
   * `verified_by` is returned as a display name. `staging_note` is never selected.
   */
  async getPublicVerified(): Promise<PublicVerified[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT v.id, v.id_mover, v.confidence, v.conclusion, v.short_text, v.long_text, v.other_motive,
              v.verified_at, ${AUDIT_NAME_SELECT}
       FROM verified v
       ${auditNameJoins('v')}
       WHERE ${PUBLIC_VERIFIED_WHERE}
       ORDER BY v.verified_at DESC, v.id DESC`
    );
    return sortPublicVerified(result.getRowObjectsJS().map((row) => this.#mapPublicVerified(row)));
  }

  /**
   * Latest live verification for one mover, plus the full live history newest first.
   * Conclusion and confidence are included. A staged or missing mover returns no checks.
   */
  async getPublicVerificationLookup(idMover: string): Promise<PublicVerificationLookup> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT v.id, v.id_mover, v.confidence, v.conclusion, v.short_text, v.long_text, v.other_motive,
              v.verified_at, ${AUDIT_NAME_SELECT}
       FROM verified v
       ${auditNameJoins('v')}
       WHERE ${PUBLIC_VERIFIED_WHERE} AND v.id_mover = $1
       ORDER BY v.verified_at DESC, v.id DESC`,
      [idMover]
    );
    const history = sortPublicVerified(result.getRowObjectsJS().map((row) => this.#mapPublicVerified(row)));
    return { latest: history[0] ?? null, history };
  }

  #mapPublicVerified(row: Record<string, unknown>): PublicVerified {
    return {
      id: String(row.id),
      id_mover: String(row.id_mover),
      confidence: toNumber(row.confidence),
      conclusion: String(row.conclusion) as PublicVerified['conclusion'],
      short_text: publicText(row.short_text),
      long_text: publicText(row.long_text),
      other_motive: publicOptionalText(row.other_motive),
      verified_at: toDate(row.verified_at) ?? new Date(0),
      ...auditNames(row),
    };
  }

  /** Live v3 price-move rows. These annotate events; they are not timeline events. */
  async getPublicPriceMoves(): Promise<PublicPriceMove[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT p.id, p.ticker, p.start_at, p.start_variance, p.end_at, p.end_variance,
              p.price_before, p.price_after, p.price_delta, p.price_delta_pct, p.bounce_back,
              ${AUDIT_NAME_SELECT}
       FROM price_move p
       ${auditNameJoins('p')}
       WHERE p.staging IS NULL
       ORDER BY p.start_at DESC, p.id ASC`
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      ticker: String(row.ticker ?? ''),
      start_at: toDate(row.start_at) ?? new Date(0),
      start_variance: toOptionalNumber(row.start_variance),
      end_at: toDate(row.end_at),
      end_variance: toOptionalNumber(row.end_variance),
      price_before: toOptionalNumber(row.price_before),
      price_after: toOptionalNumber(row.price_after),
      price_delta: toOptionalNumber(row.price_delta),
      price_delta_pct: toOptionalNumber(row.price_delta_pct),
      bounce_back: toOptionalString(row.bounce_back) as PublicPriceMove['bounce_back'],
      ...auditNames(row),
    }));
  }

  /** Live v3 event-group rows. */
  async getPublicEventGroups(): Promise<PublicEventGroup[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT g.id, g.short_text, g.long_text, g.group_type, g.start_at, g.end_at,
              ${AUDIT_NAME_SELECT}
       FROM event_groups g
       ${auditNameJoins('g')}
       WHERE g.staging IS NULL
       ORDER BY g.start_at DESC, g.id ASC`
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      short_text: publicText(row.short_text),
      long_text: publicOptionalText(row.long_text),
      group_type: publicOptionalText(row.group_type),
      start_at: toDate(row.start_at) ?? new Date(0),
      end_at: toDate(row.end_at) ?? new Date(0),
      ...auditNames(row),
    }));
  }

  /** Live v3 actor rows. Clerk ids stay off the public read. */
  async getPublicActors(): Promise<PublicActor[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT a.id, a.name, a.entity_type, a.tags, a.credibility, a.bio,
              ${AUDIT_NAME_SELECT}
       FROM actors a
       ${auditNameJoins('a')}
       WHERE a.staging IS NULL
       ORDER BY a.id ASC`
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      name: publicDisplayName(row.name),
      entity_type: String(row.entity_type ?? ''),
      tags: (toStringList(row.tags) ?? []).map((tag) => redactPublicEmails(tag)),
      credibility: toOptionalString(row.credibility),
      bio: publicOptionalText(row.bio),
      ...auditNames(row),
    }));
  }

  /**
   * Live v3 edges whose both ends are live.
   * A live edge pointing at a staged or missing node is hidden.
   */
  async getPublicEdges(): Promise<PublicEdge[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT e.id, e.from_id, e.from_type, e.to_id, e.to_type, e.type,
              e.skew, e.confidence, e.context_title, e.context_at,
              ${AUDIT_NAME_SELECT}
       FROM edges e
       ${auditNameJoins('e')}
       WHERE ${PUBLIC_EDGE_WHERE}
       ORDER BY e.id ASC`
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      from_id: String(row.from_id),
      from_type: String(row.from_type),
      to_id: String(row.to_id),
      to_type: String(row.to_type),
      type: String(row.type),
      skew: toOptionalString(row.skew),
      confidence: toOptionalNumber(row.confidence),
      context_title: publicOptionalText(row.context_title),
      context_at: toDate(row.context_at),
      ...auditNames(row),
    }));
  }

  /** Live v3 source rows. */
  async getPublicSources(): Promise<PublicSource[]> {
    const read = this.#requireRead();
    this.#requireV3();
    const result = await read.runAndReadAll(
      `SELECT s.id, s.url, s.publisher, s.source_type, s.title, s.published_at,
              ${AUDIT_NAME_SELECT}
       FROM sources s
       ${auditNameJoins('s')}
       WHERE s.staging IS NULL
       ORDER BY s.id ASC`
    );
    return result.getRowObjectsJS().map((row) => ({
      id: String(row.id),
      url: publicText(row.url),
      publisher: publicOptionalText(row.publisher),
      source_type: toOptionalString(row.source_type),
      title: publicOptionalText(row.title),
      published_at: toDate(row.published_at),
      ...auditNames(row),
    }));
  }

  /**
   * Execute a callback function within a single database transaction.
   * If the callback throws, the transaction is rolled back.
   * Serializes with other write operations via the write chain.
   * While inside the transaction, upsert methods skip their own BEGIN/COMMIT.
   */
  async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    this.#requireRead();
    const write = this.#write as ConnectionLike;

    const run = async (): Promise<T> => {
      await write.run('BEGIN TRANSACTION');
      this.#inTransaction = true;
      try {
        const result = await fn();
        await write.run('COMMIT');
        this.#healthCache = null;
        return result;
      } catch (err) {
        try {
          await write.run('ROLLBACK');
        } catch {
          /* transaction already aborted */
        }
        throw err;
      } finally {
        this.#inTransaction = false;
      }
    };

    const result = this.#writeChain.then(run, run);
    this.#writeChain = result.catch(() => undefined) as Promise<unknown>;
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
    const config = resolveDuckDbConfig();
    console.log('[duckdb-store] using ' + describeDuckDbTarget(config));
    defaultStore = new DuckDbStore(config);
    void defaultStore.ready();
  }
  return defaultStore;
}

export async function closeDefaultDuckDbStore(): Promise<void> {
  const store = defaultStore;
  defaultStore = null;
  await store?.close();
}
