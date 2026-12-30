/**
 * V3 incremental sheet sync (`server/v3-sheet-sync.ts`)
 *
 * Upserts new or changed rows from the same seven public tabs as `reset:v3`
 * into an existing v3 database. Unchanged rows stay untouched. Rows marked
 * `staging=delete` are soft-retired; touching edges are also marked delete
 * (D4, D10, D14), including a live sheet edge whose other end is already
 * retired. A later identical sync leaves those retired rows unchanged.
 * Never drops or recreates tables, and never writes
 * `price_bars` or `pending_submissions`.
 *
 * MotherDuck (`md:…` or `motherduck:…`) is refused unless `--i-really-mean-prod`
 * is passed. Local and CI never open prod from `MOTHERDUCK_TOKEN` alone (#135).
 */

import fs from 'node:fs';
import { DuckDBInstance, LIST, VARCHAR, listValue, type DuckDBConnection } from '@duckdb/node-api';
import {
  cascadeSoftDelete,
  fetchV3SheetTabs,
  isBlankRow,
  parseV3Tabs,
  v3CsvTabsToData,
  validateLoadedV3Database,
  type ParsedBatch,
  type V3LoadError,
  type V3NodeType,
  type V3SqlConnection,
  type V3TabData,
} from './v3-sheet-loader.js';
import {
  assertV3WriteTargetAllowed,
  isMotherDuckTarget,
  motherDuckDatabaseName,
  readCliFlag,
  readMotherDuckToken,
  readV3TabDirectory,
  redactV3OperatorError,
  requireCliValue,
  resolveOperatorDbPath,
  V3SheetSourceError,
} from './v3-sheet-source.js';

export const V3_SYNC_TABLES = [
  'actors',
  'movers',
  'event_groups',
  'price_move',
  'sources',
  'verified',
  'edges',
] as const;

export type V3SyncTable = (typeof V3_SYNC_TABLES)[number];

export interface SyncCliOptions {
  db: string;
  dir?: string;
  sheetId?: string;
  dryRun: boolean;
  iReallyMeanProd: boolean;
}

export interface SyncTableCounts {
  inserted: number;
  updated: number;
  unchanged: number;
  retired: number;
  skippedBlank: number;
}

export interface SyncSummary {
  success: boolean;
  dryRun: boolean;
  target: string;
  errors: string[];
  counts: Record<V3SyncTable, SyncTableCounts>;
}

export interface SyncSqlConnection {
  run(sql: string, values?: unknown[], types?: unknown[]): Promise<unknown>;
  runAndReadAll(sql: string, values?: unknown[], types?: unknown[]): Promise<{ getRowObjectsJS(): Record<string, unknown>[] }>;
}

export interface OpenedSyncDb {
  conn: SyncSqlConnection;
  close(): void;
}

export interface SyncDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  loadedAt?: Date;
  openLocal?: (target: string) => Promise<OpenedSyncDb>;
  openMotherDuck?: (database: string, token: string) => Promise<OpenedSyncDb>;
}

export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncError';
  }
}

const EMPTY_TABLE_COUNTS: SyncTableCounts = {
  inserted: 0,
  updated: 0,
  unchanged: 0,
  retired: 0,
  skippedBlank: 0,
};

const NODE_TABLE: Record<V3NodeType, V3SyncTable> = {
  mover: 'movers',
  price_move: 'price_move',
  event_group: 'event_groups',
  actor: 'actors',
  verified: 'verified',
  source: 'sources',
};

const TABLE_NODE: Partial<Record<V3SyncTable, V3NodeType>> = {
  movers: 'mover',
  price_move: 'price_move',
  event_groups: 'event_group',
  actors: 'actor',
  verified: 'verified',
  sources: 'source',
};

const COMPARE_FIELDS: Record<V3SyncTable, readonly string[]> = {
  actors: [
    'name', 'entity_type', 'tags', 'clerk_user_id', 'credibility', 'bio', 'ticker',
    'staging', 'staging_note', 'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  movers: [
    'content_hash', 'start_at', 'start_variance', 'end_at', 'end_variance', 'short_text',
    'long_text', 'type', 'num_views', 'potential_impact', 'perceived_impact_pathway',
    'who_benefits', 'is_commentary', 'is_forecast', 'staging', 'staging_note',
    'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  event_groups: [
    'short_text', 'long_text', 'group_type', 'start_at', 'end_at', 'staging', 'staging_note',
    'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  price_move: [
    'ticker', 'start_at', 'start_variance', 'end_at', 'end_variance', 'price_before',
    'price_after', 'price_delta', 'price_delta_pct', 'bounce_back', 'staging', 'staging_note',
    'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  sources: [
    'url', 'publisher', 'source_type', 'title', 'published_at', 'staging', 'staging_note',
    'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  verified: [
    'id_mover', 'confidence', 'conclusion', 'short_text', 'long_text', 'other_motive',
    'staging', 'staging_note', 'created_by', 'updated_by', 'verified_by', 'verified_at',
  ],
  edges: [
    'from_id', 'from_type', 'to_id', 'to_type', 'type', 'skew', 'confidence',
    'context_title', 'context_at', 'staging', 'staging_note', 'created_by', 'updated_by',
    'verified_by', 'verified_at',
  ],
};

function emptyCounts(): Record<V3SyncTable, SyncTableCounts> {
  return {
    actors: { ...EMPTY_TABLE_COUNTS },
    movers: { ...EMPTY_TABLE_COUNTS },
    event_groups: { ...EMPTY_TABLE_COUNTS },
    price_move: { ...EMPTY_TABLE_COUNTS },
    sources: { ...EMPTY_TABLE_COUNTS },
    verified: { ...EMPTY_TABLE_COUNTS },
    edges: { ...EMPTY_TABLE_COUNTS },
  };
}

function formatLoadError(error: V3LoadError): string {
  const field = error.field ? ` ${error.field}` : '';
  return `${error.tab} row ${error.row}${field}: ${error.message}`;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function asIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? text : date.toISOString();
}

function asStringList(value: unknown): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === 'object' && value !== null && 'items' in value) {
    return asStringList((value as { items: unknown }).items);
  }
  const text = String(value).trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      return asStringList(JSON.parse(text) as unknown);
    } catch {
      // Fall through to comma-separated parsing.
    }
  }
  return text.split(',').map((item) => item.trim()).filter(Boolean);
}

function normalizeCompareValue(field: string, value: unknown): string {
  if (field === 'tags') return JSON.stringify(asStringList(value));
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'bigint') return String(value);
  if (
    field.endsWith('_at') ||
    field === 'start_at' ||
    field === 'end_at' ||
    field === 'published_at' ||
    field === 'context_at'
  ) {
    return asIso(value) ?? '';
  }
  return String(value);
}

function rowsEqual(
  table: V3SyncTable,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>
): boolean {
  return COMPARE_FIELDS[table].every(
    (field) => normalizeCompareValue(field, incoming[field]) === normalizeCompareValue(field, existing[field])
  );
}

function countBlankRowsByTable(data: V3TabData): Record<V3SyncTable, number> {
  const counts = {
    actors: 0,
    movers: 0,
    event_groups: 0,
    price_move: 0,
    sources: 0,
    verified: 0,
    edges: 0,
  };
  const tabToTable: Record<string, V3SyncTable> = {
    actors: 'actors',
    movers: 'movers',
    event_groups: 'event_groups',
    price_move: 'price_move',
    sources: 'sources',
    verified: 'verified',
    links: 'edges',
  };
  for (const [tab, table] of Object.entries(tabToTable)) {
    for (const row of data[tab as keyof V3TabData] ?? []) {
      if (Object.keys(row).length === 0) {
        counts[table] += 1;
        continue;
      }
      if (isBlankRow(row)) counts[table] += 1;
    }
  }
  return counts;
}

async function rows(conn: SyncSqlConnection, sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> {
  const result = await conn.runAndReadAll(sql, values);
  return result.getRowObjectsJS();
}

async function tableExists(conn: SyncSqlConnection, table: string): Promise<boolean> {
  const found = await rows(
    conn,
    `SELECT 1 AS ok FROM information_schema.tables
     WHERE table_schema = 'main' AND table_name = $1`,
    [table]
  );
  return found.length > 0;
}

async function requireEditorialTables(conn: SyncSqlConnection): Promise<void> {
  const missing: string[] = [];
  for (const table of V3_SYNC_TABLES) {
    if (!(await tableExists(conn, table))) missing.push(table);
  }
  if (missing.length > 0) {
    throw new SyncError(
      `sync:v3 requires existing v3 tables and never creates them; missing: ${missing.join(', ')}`
    );
  }
}

async function loadExisting(conn: SyncSqlConnection, table: V3SyncTable): Promise<Map<string, Record<string, unknown>>> {
  const existing = new Map<string, Record<string, unknown>>();
  for (const row of await rows(conn, `SELECT * FROM ${quoteIdent(table)}`)) {
    existing.set(String(row.id), row);
  }
  return existing;
}

function batchRows(batch: ParsedBatch): Record<V3SyncTable, Record<string, unknown>[]> {
  return {
    actors: batch.actors as unknown as Record<string, unknown>[],
    movers: batch.movers as unknown as Record<string, unknown>[],
    event_groups: batch.eventGroups as unknown as Record<string, unknown>[],
    price_move: batch.priceMoves as unknown as Record<string, unknown>[],
    sources: batch.sources as unknown as Record<string, unknown>[],
    verified: batch.verified as unknown as Record<string, unknown>[],
    edges: batch.edges as unknown as Record<string, unknown>[],
  };
}

type RowAction = 'inserted' | 'updated' | 'unchanged' | 'retired';

function classifyRow(
  table: V3SyncTable,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined
): RowAction {
  const retiring = incoming.staging === 'delete';
  if (!existing) return retiring ? 'retired' : 'inserted';
  if (rowsEqual(table, incoming, existing)) return 'unchanged';
  return retiring ? 'retired' : 'updated';
}

async function insertActor(conn: SyncSqlConnection, actor: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO actors (
       id, name, entity_type, tags, clerk_user_id, credibility, bio, ticker,
       staging, staging_note, created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      actor.id, actor.name, actor.entity_type, listValue(asStringList(actor.tags)), actor.clerk_user_id,
      actor.credibility, actor.bio, actor.ticker, actor.staging, actor.staging_note, actor.created_by,
      actor.updated_by, actor.verified_by, actor.created_at, actor.updated_at, actor.verified_at,
    ],
    [
      VARCHAR, VARCHAR, VARCHAR, LIST(VARCHAR), VARCHAR, VARCHAR, VARCHAR, VARCHAR,
      VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR,
    ]
  );
}

async function updateActor(
  conn: SyncSqlConnection,
  actor: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE actors SET
       name = $2, entity_type = $3, tags = $4, clerk_user_id = $5, credibility = $6, bio = $7, ticker = $8,
       staging = $9, staging_note = $10, created_by = $11, updated_by = $12, verified_by = $13,
       created_at = $14, updated_at = $15, verified_at = $16
     WHERE id = $1`,
    [
      actor.id, actor.name, actor.entity_type, listValue(asStringList(actor.tags)), actor.clerk_user_id,
      actor.credibility, actor.bio, actor.ticker, actor.staging, actor.staging_note, actor.created_by,
      actor.updated_by, actor.verified_by, asIso(existing.created_at) ?? actor.created_at,
      actor.updated_at, actor.verified_at,
    ],
    [
      VARCHAR, VARCHAR, VARCHAR, LIST(VARCHAR), VARCHAR, VARCHAR, VARCHAR, VARCHAR,
      VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR,
    ]
  );
}

async function insertMover(conn: SyncSqlConnection, mover: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO movers (
       id, content_hash, start_at, start_variance, end_at, end_variance, short_text, long_text, type,
       num_views, potential_impact, perceived_impact_pathway, who_benefits, is_commentary, is_forecast, staging, staging_note,
       created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
    [
      mover.id, mover.content_hash, mover.start_at, mover.start_variance, mover.end_at, mover.end_variance,
      mover.short_text, mover.long_text, mover.type, mover.num_views, mover.potential_impact,
      mover.perceived_impact_pathway, mover.who_benefits, mover.is_commentary, mover.is_forecast, mover.staging, mover.staging_note,
      mover.created_by, mover.updated_by, mover.verified_by, mover.created_at, mover.updated_at, mover.verified_at,
    ]
  );
}

async function updateMover(
  conn: SyncSqlConnection,
  mover: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE movers SET
       content_hash = $2, start_at = $3, start_variance = $4, end_at = $5, end_variance = $6,
       short_text = $7, long_text = $8, type = $9, num_views = $10, potential_impact = $11,
       perceived_impact_pathway = $12, who_benefits = $13, is_commentary = $14, is_forecast = $15,
       staging = $16, staging_note = $17, created_by = $18, updated_by = $19, verified_by = $20,
       created_at = $21, updated_at = $22, verified_at = $23
     WHERE id = $1`,
    [
      mover.id, mover.content_hash, mover.start_at, mover.start_variance, mover.end_at, mover.end_variance,
      mover.short_text, mover.long_text, mover.type, mover.num_views, mover.potential_impact,
      mover.perceived_impact_pathway, mover.who_benefits, mover.is_commentary, mover.is_forecast, mover.staging, mover.staging_note,
      mover.created_by, mover.updated_by, mover.verified_by, asIso(existing.created_at) ?? mover.created_at,
      mover.updated_at, mover.verified_at,
    ]
  );
}

async function insertGroup(conn: SyncSqlConnection, group: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO event_groups (
       id, short_text, long_text, group_type, start_at, end_at, staging, staging_note,
       created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      group.id, group.short_text, group.long_text, group.group_type, group.start_at, group.end_at,
      group.staging, group.staging_note, group.created_by, group.updated_by, group.verified_by,
      group.created_at, group.updated_at, group.verified_at,
    ]
  );
}

async function updateGroup(
  conn: SyncSqlConnection,
  group: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE event_groups SET
       short_text = $2, long_text = $3, group_type = $4, start_at = $5, end_at = $6,
       staging = $7, staging_note = $8, created_by = $9, updated_by = $10, verified_by = $11,
       created_at = $12, updated_at = $13, verified_at = $14
     WHERE id = $1`,
    [
      group.id, group.short_text, group.long_text, group.group_type, group.start_at, group.end_at,
      group.staging, group.staging_note, group.created_by, group.updated_by, group.verified_by,
      asIso(existing.created_at) ?? group.created_at, group.updated_at, group.verified_at,
    ]
  );
}

async function insertMove(conn: SyncSqlConnection, move: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO price_move (
       id, ticker, start_at, start_variance, end_at, end_variance, price_before, price_after,
       price_delta, price_delta_pct, bounce_back, staging, staging_note,
       created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      move.id, move.ticker, move.start_at, move.start_variance, move.end_at, move.end_variance,
      move.price_before, move.price_after, move.price_delta, move.price_delta_pct, move.bounce_back,
      move.staging, move.staging_note, move.created_by, move.updated_by, move.verified_by,
      move.created_at, move.updated_at, move.verified_at,
    ]
  );
}

async function updateMove(
  conn: SyncSqlConnection,
  move: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE price_move SET
       ticker = $2, start_at = $3, start_variance = $4, end_at = $5, end_variance = $6,
       price_before = $7, price_after = $8, price_delta = $9, price_delta_pct = $10, bounce_back = $11,
       staging = $12, staging_note = $13, created_by = $14, updated_by = $15, verified_by = $16,
       created_at = $17, updated_at = $18, verified_at = $19
     WHERE id = $1`,
    [
      move.id, move.ticker, move.start_at, move.start_variance, move.end_at, move.end_variance,
      move.price_before, move.price_after, move.price_delta, move.price_delta_pct, move.bounce_back,
      move.staging, move.staging_note, move.created_by, move.updated_by, move.verified_by,
      asIso(existing.created_at) ?? move.created_at, move.updated_at, move.verified_at,
    ]
  );
}

async function insertSource(conn: SyncSqlConnection, source: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO sources (
       id, url, publisher, source_type, title, published_at, staging, staging_note,
       created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      source.id, source.url, source.publisher, source.source_type, source.title, source.published_at,
      source.staging, source.staging_note, source.created_by, source.updated_by, source.verified_by,
      source.created_at, source.updated_at, source.verified_at,
    ]
  );
}

async function updateSource(
  conn: SyncSqlConnection,
  source: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE sources SET
       url = $2, publisher = $3, source_type = $4, title = $5, published_at = $6,
       staging = $7, staging_note = $8, created_by = $9, updated_by = $10, verified_by = $11,
       created_at = $12, updated_at = $13, verified_at = $14
     WHERE id = $1`,
    [
      source.id, source.url, source.publisher, source.source_type, source.title, source.published_at,
      source.staging, source.staging_note, source.created_by, source.updated_by, source.verified_by,
      asIso(existing.created_at) ?? source.created_at, source.updated_at, source.verified_at,
    ]
  );
}

async function insertVerified(conn: SyncSqlConnection, row: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO verified (
       id, id_mover, confidence, conclusion, short_text, long_text, other_motive, staging, staging_note,
       created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      row.id, row.id_mover, row.confidence, row.conclusion, row.short_text, row.long_text, row.other_motive,
      row.staging, row.staging_note, row.created_by, row.updated_by, row.verified_by,
      row.created_at, row.updated_at, row.verified_at,
    ]
  );
}

async function updateVerified(
  conn: SyncSqlConnection,
  row: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE verified SET
       id_mover = $2, confidence = $3, conclusion = $4, short_text = $5, long_text = $6, other_motive = $7,
       staging = $8, staging_note = $9, created_by = $10, updated_by = $11, verified_by = $12,
       created_at = $13, updated_at = $14, verified_at = $15
     WHERE id = $1`,
    [
      row.id, row.id_mover, row.confidence, row.conclusion, row.short_text, row.long_text, row.other_motive,
      row.staging, row.staging_note, row.created_by, row.updated_by, row.verified_by,
      asIso(existing.created_at) ?? row.created_at, row.updated_at, row.verified_at,
    ]
  );
}

async function insertEdge(conn: SyncSqlConnection, edge: Record<string, unknown>): Promise<void> {
  await conn.run(
    `INSERT INTO edges (
       id, from_id, from_type, to_id, to_type, type, skew, confidence, context_title, context_at,
       staging, staging_note, created_by, updated_by, verified_by, created_at, updated_at, verified_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      edge.id, edge.from_id, edge.from_type, edge.to_id, edge.to_type, edge.type, edge.skew, edge.confidence,
      edge.context_title, edge.context_at, edge.staging, edge.staging_note, edge.created_by, edge.updated_by,
      edge.verified_by, edge.created_at, edge.updated_at, edge.verified_at,
    ]
  );
}

async function updateEdge(
  conn: SyncSqlConnection,
  edge: Record<string, unknown>,
  existing: Record<string, unknown>
): Promise<void> {
  await conn.run(
    `UPDATE edges SET
       from_id = $2, from_type = $3, to_id = $4, to_type = $5, type = $6, skew = $7, confidence = $8,
       context_title = $9, context_at = $10, staging = $11, staging_note = $12, created_by = $13,
       updated_by = $14, verified_by = $15, created_at = $16, updated_at = $17, verified_at = $18
     WHERE id = $1`,
    [
      edge.id, edge.from_id, edge.from_type, edge.to_id, edge.to_type, edge.type, edge.skew, edge.confidence,
      edge.context_title, edge.context_at, edge.staging, edge.staging_note, edge.created_by, edge.updated_by,
      edge.verified_by, asIso(existing.created_at) ?? edge.created_at, edge.updated_at, edge.verified_at,
    ]
  );
}

async function writeRow(
  conn: SyncSqlConnection,
  table: V3SyncTable,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
  action: RowAction
): Promise<void> {
  if (action === 'unchanged') return;
  if (!existing) {
    if (table === 'actors') return insertActor(conn, incoming);
    if (table === 'movers') return insertMover(conn, incoming);
    if (table === 'event_groups') return insertGroup(conn, incoming);
    if (table === 'price_move') return insertMove(conn, incoming);
    if (table === 'sources') return insertSource(conn, incoming);
    if (table === 'verified') return insertVerified(conn, incoming);
    return insertEdge(conn, incoming);
  }
  if (table === 'actors') return updateActor(conn, incoming, existing);
  if (table === 'movers') return updateMover(conn, incoming, existing);
  if (table === 'event_groups') return updateGroup(conn, incoming, existing);
  if (table === 'price_move') return updateMove(conn, incoming, existing);
  if (table === 'sources') return updateSource(conn, incoming, existing);
  if (table === 'verified') return updateVerified(conn, incoming, existing);
  return updateEdge(conn, incoming, existing);
}

function nodeKey(type: string, id: string): string {
  return `${type}:${id}`;
}

async function loadRetiredNodeKeys(conn: SyncSqlConnection): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const table of V3_SYNC_TABLES) {
    const nodeType = TABLE_NODE[table];
    if (!nodeType) continue;
    for (const row of await rows(conn, `SELECT id FROM ${quoteIdent(table)} WHERE staging = 'delete'`)) {
      keys.add(nodeKey(nodeType, String(row.id)));
    }
  }
  return keys;
}

function retiredNodeKeys(batch: ParsedBatch, existingRetired: Set<string>): Set<string> {
  const keys = new Set(existingRetired);
  const incoming = batchRows(batch);
  for (const table of V3_SYNC_TABLES) {
    const nodeType = TABLE_NODE[table];
    if (!nodeType) continue;
    for (const row of incoming[table]) {
      if (row.staging === 'delete') keys.add(nodeKey(nodeType, String(row.id)));
    }
  }
  return keys;
}

function coerceEdgesTouchingRetired(batch: ParsedBatch, retiredKeys: Set<string>): void {
  for (const edge of batch.edges) {
    const fromRetired = retiredKeys.has(nodeKey(String(edge.from_type), String(edge.from_id)));
    const toRetired = retiredKeys.has(nodeKey(String(edge.to_type), String(edge.to_id)));
    if (fromRetired || toRetired) edge.staging = 'delete';
  }
}

async function cascadeRetiredNodes(
  conn: SyncSqlConnection,
  batch: ParsedBatch,
  dryRun: boolean,
  counts: Record<V3SyncTable, SyncTableCounts>,
  edgeActions: Map<string, RowAction>,
  nodeActions: Map<string, RowAction>
): Promise<void> {
  const retiredNodes: { type: V3NodeType; id: string }[] = [];
  for (const table of V3_SYNC_TABLES) {
    const nodeType = TABLE_NODE[table];
    if (!nodeType) continue;
    for (const row of batchRows(batch)[table]) {
      if (row.staging !== 'delete') continue;
      const id = String(row.id);
      if (nodeActions.get(nodeKey(nodeType, id)) !== 'retired') continue;
      retiredNodes.push({ type: nodeType, id });
    }
  }

  const liveEdges = await rows(
    conn,
    `SELECT id, from_id, from_type, to_id, to_type, staging FROM edges`
  );
  for (const node of retiredNodes) {
    if (!dryRun) {
      await cascadeSoftDelete(conn as unknown as V3SqlConnection, node.type, node.id);
    }
    for (const edge of liveEdges) {
      const touches =
        (String(edge.from_id) === node.id && String(edge.from_type) === node.type) ||
        (String(edge.to_id) === node.id && String(edge.to_type) === node.type);
      if (!touches) continue;
      if (edge.staging === 'delete') continue;
      const edgeId = String(edge.id);
      const prior = edgeActions.get(edgeId);
      if (prior === 'retired') continue;
      if (prior === 'inserted') counts.edges.inserted -= 1;
      else if (prior === 'updated') counts.edges.updated -= 1;
      else if (prior === 'unchanged') counts.edges.unchanged -= 1;
      counts.edges.retired += 1;
      edgeActions.set(edgeId, 'retired');
      edge.staging = 'delete';
    }
  }
}

async function planAndMaybeWrite(
  conn: SyncSqlConnection,
  batch: ParsedBatch,
  data: V3TabData,
  dryRun: boolean
): Promise<Record<V3SyncTable, SyncTableCounts>> {
  const counts = emptyCounts();
  const skipped = countBlankRowsByTable(data);
  for (const table of V3_SYNC_TABLES) counts[table].skippedBlank = skipped[table];

  const incoming = batchRows(batch);
  const edgeActions = new Map<string, RowAction>();
  const nodeActions = new Map<string, RowAction>();

  for (const table of V3_SYNC_TABLES) {
    const existing = await loadExisting(conn, table);
    const nodeType = TABLE_NODE[table];
    for (const row of incoming[table]) {
      const id = String(row.id);
      const current = existing.get(id);
      const action = classifyRow(table, row, current);
      counts[table][action] += 1;
      if (table === 'edges') edgeActions.set(id, action);
      if (nodeType) nodeActions.set(nodeKey(nodeType, id), action);
      if (!dryRun) await writeRow(conn, table, row, current, action);
    }
  }

  await cascadeRetiredNodes(conn, batch, dryRun, counts, edgeActions, nodeActions);
  return counts;
}

export async function syncV3Tabs(
  conn: SyncSqlConnection,
  data: V3TabData,
  options?: { dryRun?: boolean; loadedAt?: Date }
): Promise<SyncSummary> {
  const dryRun = options?.dryRun === true;
  const parsed = parseV3Tabs(data, options?.loadedAt ?? new Date(), {
    allowLiveEdgesToDeletedNodes: true,
  });
  if (!parsed.batch) {
    const counts = emptyCounts();
    const skipped = countBlankRowsByTable(data);
    for (const table of V3_SYNC_TABLES) counts[table].skippedBlank = skipped[table];
    return {
      success: false,
      dryRun,
      target: '',
      errors: parsed.errors.map(formatLoadError),
      counts,
    };
  }

  await requireEditorialTables(conn);
  coerceEdgesTouchingRetired(parsed.batch, retiredNodeKeys(parsed.batch, await loadRetiredNodeKeys(conn)));

  if (dryRun) {
    const counts = await planAndMaybeWrite(conn, parsed.batch, data, true);
    return { success: true, dryRun: true, target: '', errors: [], counts };
  }

  await conn.run('BEGIN');
  try {
    const counts = await planAndMaybeWrite(conn, parsed.batch, data, false);
    const postErrors = await validateLoadedV3Database(conn as unknown as V3SqlConnection);
    if (postErrors.length > 0) {
      await conn.run('ROLLBACK');
      return {
        success: false,
        dryRun: false,
        target: '',
        errors: postErrors.map(formatLoadError),
        counts: emptyCounts(),
      };
    }
    await conn.run('COMMIT');
    return { success: true, dryRun: false, target: '', errors: [], counts };
  } catch (err) {
    try {
      await conn.run('ROLLBACK');
    } catch {
      // The failed statement may already have aborted the transaction.
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      dryRun: false,
      target: '',
      errors: [message],
      counts: emptyCounts(),
    };
  }
}

export async function syncV3Sheet(
  conn: SyncSqlConnection,
  input: {
    sheetId?: string;
    tabs?: Partial<Record<string, string>>;
    dryRun?: boolean;
    fetchImpl?: typeof fetch;
    loadedAt?: Date;
  }
): Promise<SyncSummary> {
  const provided = input.tabs ?? {};
  let tabs: Partial<Record<string, string>>;
  if (Object.keys(provided).length > 0) {
    tabs = provided;
  } else {
    const sheetId = input.sheetId?.trim() ?? '';
    if (!sheetId) throw new SyncError('Provide sheetId or tabs');
    tabs = await fetchV3SheetTabs(sheetId, input.fetchImpl);
  }
  return syncV3Tabs(conn, v3CsvTabsToData(tabs), { dryRun: input.dryRun === true, loadedAt: input.loadedAt });
}

export function parseSyncCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): SyncCliOptions {
  let dbFlag: string | undefined;
  let dir: string | undefined;
  let sheetId = env.V2_SHEET_ID?.trim() || undefined;
  let dryRun = false;
  let iReallyMeanProd = false;
  let sheetFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--i-really-mean-prod') {
      iReallyMeanProd = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      throw new SyncError(syncUsageText());
    }
    const dbEq = readCliFlag(arg, '--db');
    if (dbEq.kind !== 'absent') {
      const raw = dbEq.kind === 'inline' ? dbEq.value : argv[++i];
      dbFlag = requireSyncValue(raw, '--db');
      continue;
    }
    const dirEq = readCliFlag(arg, '--dir');
    if (dirEq.kind !== 'absent') {
      const raw = dirEq.kind === 'inline' ? dirEq.value : argv[++i];
      dir = requireSyncValue(raw, '--dir');
      continue;
    }
    const sheetEq = readCliFlag(arg, '--sheet-id');
    if (sheetEq.kind !== 'absent') {
      sheetFlag = true;
      const raw = sheetEq.kind === 'inline' ? sheetEq.value : argv[++i];
      sheetId = requireSyncValue(raw, '--sheet-id');
      continue;
    }
    throw new SyncError(`Unknown argument: ${arg}\n${syncUsageText()}`);
  }

  if (dir && sheetFlag) {
    throw new SyncError('Use either --sheet-id or --dir, not both');
  }
  if (!dir && !sheetId) {
    throw new SyncError('Provide --dir or --sheet-id, or set V2_SHEET_ID');
  }
  return {
    db: resolveOperatorDbPath(dbFlag, env),
    dir,
    sheetId: dir ? undefined : sheetId,
    dryRun,
    iReallyMeanProd,
  };
}

function requireSyncValue(value: string | undefined, name: string): string {
  try {
    return requireCliValue(value, name);
  } catch (err) {
    throw new SyncError(err instanceof Error ? err.message : String(err));
  }
}

export function syncUsageText(): string {
  return [
    'Usage: npm run sync:v3 -- --dir <folder> [--db PATH|:memory:|md:NAME|motherduck:NAME]',
    '       npm run sync:v3 -- --sheet-id <id> [--db PATH|:memory:|md:NAME|motherduck:NAME]',
    'Flags: --dry-run  --i-really-mean-prod',
    'Default --db is DUCKDB_PATH, otherwise :memory:. MotherDuck targets require --i-really-mean-prod.',
  ].join('\n');
}

function wrapConnection(conn: DuckDBConnection): SyncSqlConnection {
  return {
    run: (sql, values, types) => conn.run(sql, values as never, types as never),
    runAndReadAll: async (sql, values, types) => conn.runAndReadAll(sql, values as never, types as never),
  };
}

async function defaultOpenLocal(target: string): Promise<OpenedSyncDb> {
  if (target !== ':memory:' && !fs.existsSync(target)) {
    throw new SyncError(`Database file not found: ${target}`);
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

async function defaultOpenMotherDuck(database: string, token: string): Promise<OpenedSyncDb> {
  const instance = await DuckDBInstance.create('md:', { motherduck_token: token });
  const conn = await instance.connect();
  await conn.run("SET TimeZone='UTC'");
  await conn.run(`USE ${quoteIdent(database)}`);
  return {
    conn: wrapConnection(conn),
    close() {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

export async function runV3Sync(options: SyncCliOptions, deps: SyncDeps = {}): Promise<SyncSummary> {
  const env = deps.env ?? process.env;
  try {
    assertV3WriteTargetAllowed(options.db, options.iReallyMeanProd);
  } catch (err) {
    throw new SyncError(err instanceof Error ? err.message : String(err));
  }

  const openLocal = deps.openLocal ?? defaultOpenLocal;
  const openMotherDuck = deps.openMotherDuck ?? defaultOpenMotherDuck;
  const tabs = options.dir
    ? readV3TabDirectory(options.dir)
    : undefined;

  let opened: OpenedSyncDb;
  if (isMotherDuckTarget(options.db)) {
    let token: string;
    try {
      token = readMotherDuckToken(env);
    } catch (err) {
      throw new SyncError(err instanceof Error ? err.message : String(err));
    }
    opened = await openMotherDuck(motherDuckDatabaseName(options.db), token);
  } else {
    opened = await openLocal(options.db);
  }

  try {
    const summary = options.dir
      ? await syncV3Sheet(opened.conn, {
          tabs,
          dryRun: options.dryRun,
          fetchImpl: deps.fetchImpl,
          loadedAt: deps.loadedAt,
        })
      : await syncV3Sheet(opened.conn, {
          sheetId: options.sheetId,
          dryRun: options.dryRun,
          fetchImpl: deps.fetchImpl,
          loadedAt: deps.loadedAt,
        });
    return { ...summary, target: options.db };
  } catch (err) {
    throw new SyncError(redactV3OperatorError(err, env.MOTHERDUCK_TOKEN));
  } finally {
    opened.close();
  }
}

export function formatSyncSummary(summary: SyncSummary): string {
  const headline = summary.success
    ? summary.dryRun
      ? 'V3 sync dry-run succeeded (no rows written).'
      : 'V3 incremental sync succeeded.'
    : 'V3 incremental sync failed.';
  const lines = [headline, `  target: ${summary.target}`];
  for (const table of V3_SYNC_TABLES) {
    const count = summary.counts[table];
    lines.push(
      `  ${table}: inserted ${count.inserted} / updated ${count.updated} / unchanged ${count.unchanged} / retired ${count.retired} / skipped-blank ${count.skippedBlank}`
    );
  }
  for (const error of summary.errors) {
    lines.push(`  error ${error}`);
  }
  return lines.join('\n');
}

export async function runSyncCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: SyncDeps = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const options = parseSyncCliArgs(argv, env);
    const summary = await runV3Sync(options, { ...deps, env });
    return {
      code: summary.success ? 0 : 1,
      stdout: formatSyncSummary(summary),
      stderr: '',
    };
  } catch (err) {
    const token = env.MOTHERDUCK_TOKEN;
    const message = err instanceof V3SheetSourceError || err instanceof SyncError
      ? err.message
      : redactV3OperatorError(err, token);
    return { code: 1, stdout: '', stderr: redactV3OperatorError(message, token) };
  }
}

export { NODE_TABLE };
