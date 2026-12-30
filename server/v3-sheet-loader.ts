/**
 * V3 sheet loader (`server/v3-sheet-loader.ts`)
 *
 * Loads the seven v2 Google Sheet CSV tabs into the r5 rebuild schema
 * (`db/schema-v3.sql`). Replaces the v2 importer for the rebuild (#90;
 * supersedes #86). Zero foreign keys: this loader validates every reference.
 *
 * - `staging` / `staging_note` are loaded; blank staging is live (NULL).
 * - `created_by` / `updated_by` / `verified_by` names map to actor ids (D15).
 * - Blank `created_by` becomes `act-system-import`.
 * - Each sheet `sources` row becomes its own `sources` node plus a `cites` edge.
 *   Duplicate URLs are allowed; sources are keyed by sheet id (#175).
 * - Live edges pointing at a `staging='delete'` row fail the load.
 * - Deletes cascade to edges, soft or hard (D14).
 * - The `staging_shinycoin_events` tab is never loaded.
 * - Times are stored in UTC.
 * - The P0 privacy guard from the v2 importer is reused unchanged.
 * - Blank sheet rows (every meaningful field empty or whitespace) are skipped
 *   and counted; default-false `is_commentary` / `is_forecast` do not keep a row.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIST, VARCHAR, listValue, type DuckDBConnection } from '@duckdb/node-api';
import { parseVarianceSeconds } from './duckdb-store.js';
import {
  isPrivacyViolatingHeaders,
  isPrivacyViolatingRow,
  publicInstitutionNamesFromActors,
  publicTickersFromActors,
  type PrivacyCheckOptions,
} from './privacy-guard.js';
import { parseCSV, SheetInputError } from './sheet-csv.js';

export const V3_TAB_NAMES = [
  'movers',
  'verified',
  'price_move',
  'event_groups',
  'actors',
  'links',
  'sources',
] as const;

export type V3TabName = (typeof V3_TAB_NAMES)[number];

export const FORBIDDEN_TAB_NAMES = ['staging_shinycoin_events'] as const;

export const SYSTEM_IMPORT_ACTOR_ID = 'act-system-import';
export const MARKET_HOUND_ACTOR_ID = 'act-market-hound';
export const SHINY_COIN_ACTOR_ID = 'act-shiny-coin';

const SCHEMA_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema-v3.sql');

const STAGING_VALUES = new Set(['new', 'review', 'edit', 'delete', 'archive']);
const ACTOR_ENTITY_TYPES = new Set(['person', 'organisation', 'regulator', 'verifier', 'system']);
const ACTOR_CREDIBILITY = new Set(['high', 'medium', 'low', 'unknown']);
const ACTOR_TAGS = new Set(['registered_user', 'operator', 'agent', 'system']);
const VERIFIED_CONCLUSIONS = new Set(['confirmed', 'refuted', 'inconclusive', 'pending']);
const POTENTIAL_IMPACT_VALUES = new Set(['high', 'medium', 'low', 'unknown']);
const BOUNCE_BACK_VALUES = new Set(['no', 'yes', 'partial']);
const SOURCE_TYPES = new Set([
  'article', 'tweet', 'filing', 'video', 'press_release', 'report', 'blog', 'forum', 'data_feed',
]);
const SOURCE_TARGET_TYPES = new Set(['mover', 'verified']);
const EDGE_NODE_TYPES = new Set(['mover', 'price_move', 'event_group', 'actor', 'verified', 'source']);
const EDGE_TYPES = new Set([
  'triggered_by', 'contributes_to', 'in_response_to', 'in_anticipation_of', 'member_of', 'involves',
  'friend_of', 'motivated_by', 'cites', 'other',
]);
const EDGE_SKEW = new Set(['positive', 'negative', 'neutral', 'mixed']);
const SHEET_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

const NODE_TABLE: Record<V3NodeType, string> = {
  mover: 'movers',
  price_move: 'price_move',
  event_group: 'event_groups',
  actor: 'actors',
  verified: 'verified',
  source: 'sources',
};

export type V3NodeType = 'mover' | 'price_move' | 'event_group' | 'actor' | 'verified' | 'source';

export interface V3LoadError {
  tab: string;
  row: number;
  field?: string;
  message: string;
}

export interface V3TableCounts {
  actors: number;
  movers: number;
  event_groups: number;
  price_move: number;
  sources: number;
  verified: number;
  edges: number;
}

export interface V3LoadSummary {
  success: boolean;
  errors: V3LoadError[];
  counts: V3TableCounts;
  tableCounts?: boolean;
  skippedBlankRows: number;
}

export interface V3TabData {
  movers?: Record<string, unknown>[];
  verified?: Record<string, unknown>[];
  price_move?: Record<string, unknown>[];
  event_groups?: Record<string, unknown>[];
  actors?: Record<string, unknown>[];
  links?: Record<string, unknown>[];
  sources?: Record<string, unknown>[];
}

export type V3SqlConnection = DuckDBConnection;

export interface LoadV3SheetInput {
  sheetId?: string;
  tabs?: Partial<Record<string, string>>;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  /** Instant used for blank audit timestamps. Defaults to now. */
  loadedAt?: Date;
}

interface AuditFields {
  created_by: string;
  updated_by: string | null;
  verified_by: string | null;
  created_at: string;
  updated_at: string | null;
  verified_at: string | null;
  staging: string | null;
  staging_note: string | null;
}

interface ActorRow extends AuditFields {
  id: string;
  name: string;
  entity_type: 'person' | 'organisation' | 'regulator' | 'verifier' | 'system';
  tags: string[];
  clerk_user_id: string | null;
  credibility: 'high' | 'medium' | 'low' | 'unknown' | null;
  bio: string | null;
  ticker: string | null;
}

interface MoverRow extends AuditFields {
  id: string;
  content_hash: string | null;
  start_at: string;
  start_variance: number | null;
  end_at: string | null;
  end_variance: number | null;
  short_text: string;
  long_text: string;
  type: string;
  num_views: number | null;
  potential_impact: 'high' | 'medium' | 'low' | 'unknown' | null;
  perceived_impact_pathway: string | null;
  who_benefits: string | null;
  is_commentary: boolean;
  is_forecast: boolean;
}

interface PriceMoveRow extends AuditFields {
  id: string;
  ticker: string;
  start_at: string;
  start_variance: number | null;
  end_at: string | null;
  end_variance: number | null;
  price_before: number | null;
  price_after: number | null;
  price_delta: number | null;
  price_delta_pct: number | null;
  bounce_back: 'yes' | 'partial' | 'no' | null;
}

interface EventGroupRow extends AuditFields {
  id: string;
  short_text: string;
  long_text: string | null;
  group_type: string | null;
  start_at: string;
  end_at: string;
}

interface SourceRow extends AuditFields {
  id: string;
  url: string;
  publisher: string | null;
  source_type: string | null;
  title: string | null;
  published_at: string | null;
}

interface VerifiedRow extends AuditFields {
  id: string;
  id_mover: string;
  confidence: number;
  conclusion: 'confirmed' | 'refuted' | 'inconclusive' | 'pending';
  short_text: string;
  long_text: string;
  other_motive: string | null;
  verified_by: string;
  verified_at: string;
  sheetRow: number;
  blankVerifiedAt: boolean;
}

interface EdgeRow extends AuditFields {
  id: string;
  from_id: string;
  from_type: V3NodeType;
  to_id: string;
  to_type: V3NodeType;
  type: string;
  skew: 'positive' | 'negative' | 'neutral' | 'mixed' | null;
  confidence: number | null;
  context_title: string | null;
  context_at: string | null;
  sheetTab: string;
  sheetRow: number;
}

export interface ParsedBatch {
  actors: ActorRow[];
  movers: MoverRow[];
  eventGroups: EventGroupRow[];
  priceMoves: PriceMoveRow[];
  sources: SourceRow[];
  verified: VerifiedRow[];
  edges: EdgeRow[];
}

const EMPTY_COUNTS: V3TableCounts = {
  actors: 0,
  movers: 0,
  event_groups: 0,
  price_move: 0,
  sources: 0,
  verified: 0,
  edges: 0,
};

export function v3SheetTabUrl(sheetId: string, tab: V3TabName): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;
}

export function readV3SchemaSql(): string {
  return fs.readFileSync(SCHEMA_PATH, 'utf8');
}

export async function applyV3Schema(conn: V3SqlConnection): Promise<void> {
  await conn.run(readV3SchemaSql());
}

function getString(row: Record<string, unknown>, field: string): string | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

const COMMENTARY_TRUE = new Set(['true', 'yes', '1']);
const COMMENTARY_FALSE = new Set(['false', 'no', '0']);

/** Blank / missing is false. Accepts true/false/yes/no/1/0, case-insensitive. */
function parseBooleanFlag(
  row: Record<string, unknown>,
  field: 'is_commentary' | 'is_forecast',
  errors: V3LoadError[],
  rowNum: number
): boolean | null {
  const raw = row[field];
  if (raw === null || raw === undefined || raw === '') return false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) return false;
  if (COMMENTARY_TRUE.has(normalized)) return true;
  if (COMMENTARY_FALSE.has(normalized)) return false;
  errors.push({
    tab: 'movers',
    row: rowNum,
    field,
    message: `"${field}" must be one of [true, false, yes, no, 1, 0], got "${String(raw).trim()}"`,
  });
  return null;
}

const DEFAULT_FALSE_SHEET_FIELDS = new Set(['is_commentary', 'is_forecast']);

function isBlankSheetValue(field: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'boolean') {
    return DEFAULT_FALSE_SHEET_FIELDS.has(field) && value === false;
  }
  if (typeof value === 'number') {
    return DEFAULT_FALSE_SHEET_FIELDS.has(field) && value === 0;
  }
  const trimmed = String(value).trim();
  if (trimmed === '') return true;
  if (DEFAULT_FALSE_SHEET_FIELDS.has(field) && COMMENTARY_FALSE.has(trimmed.toLowerCase())) {
    return true;
  }
  return false;
}

/** True when every meaningful field is empty, whitespace, or a default-false flag. */
export function isBlankRow(row: Record<string, unknown>): boolean {
  return Object.entries(row).every(([field, value]) => isBlankSheetValue(field, value));
}

function countBlankRows(data: V3TabData): number {
  let skipped = 0;
  for (const tab of V3_TAB_NAMES) {
    for (const row of data[tab] ?? []) {
      if (isBlankRow(row)) skipped += 1;
    }
  }
  return skipped;
}

function utcIso(date: Date): string {
  return date.toISOString();
}

function isStrictUtcIsoTimestamp(str: string): boolean {
  return /Z$/.test(str) || /[+-]\d{2}:?\d{2}$/.test(str);
}

function parseTimestamp(
  value: unknown,
  field: string,
  errors: V3LoadError[],
  tab: string,
  rowNum: number
): string | null {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();
  if (!str) return null;
  if (!isStrictUtcIsoTimestamp(str)) {
    errors.push({
      tab,
      row: rowNum,
      field,
      message: `Timestamp "${str}" must be strict UTC ISO format (Z or explicit offset like +00:00)`,
    });
    return null;
  }
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) {
    errors.push({ tab, row: rowNum, field, message: `Invalid timestamp "${str}"` });
    return null;
  }
  return utcIso(date);
}

function parseRequiredTimestamp(
  row: Record<string, unknown>,
  field: string,
  errors: V3LoadError[],
  tab: string,
  rowNum: number
): string | null {
  const value = row[field];
  if (value === null || value === undefined || String(value).trim() === '') {
    errors.push({ tab, row: rowNum, field, message: `Required timestamp "${field}" is missing` });
    return null;
  }
  return parseTimestamp(value, field, errors, tab, rowNum);
}

function parseVariance(
  row: Record<string, unknown>,
  field: string,
  errors: V3LoadError[],
  tab: string,
  rowNum: number
): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  try {
    return parseVarianceSeconds(value as string | number);
  } catch (err) {
    errors.push({ tab, row: rowNum, field, message: (err as Error).message });
    return null;
  }
}

function parseStaging(
  row: Record<string, unknown>,
  errors: V3LoadError[],
  tab: string,
  rowNum: number
): { staging: string | null; staging_note: string | null } | null {
  const raw = getString(row, 'staging');
  if (raw && !STAGING_VALUES.has(raw)) {
    errors.push({
      tab,
      row: rowNum,
      field: 'staging',
      message: `"staging" must be one of [new, review, edit, delete, archive] or blank, got "${raw}"`,
    });
    return null;
  }
  return { staging: raw, staging_note: getString(row, 'staging_note') };
}

function parseNumber(row: Record<string, unknown>, field: string): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function publisherFromUrl(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return null;
  }
}

function compareSourceIds(a: string, b: string): number {
  const aMatch = a.match(/^(.*?)(\d+)$/);
  const bMatch = b.match(/^(.*?)(\d+)$/);
  if (aMatch && bMatch && aMatch[1] === bMatch[1]) {
    return Number(aMatch[2]) - Number(bMatch[2]);
  }
  return a.localeCompare(b);
}

function edgeShapeError(edge: Pick<EdgeRow, 'from_id' | 'from_type' | 'to_id' | 'to_type' | 'type' | 'context_title' | 'context_at'>): string | null {
  if (edge.from_id === edge.to_id && edge.from_type === edge.to_type) return 'self-loop edges are not allowed';
  if (edge.type === 'cites') {
    if (edge.to_type !== 'source') {
      return 'cites edges must point at a source';
    }
  } else if (edge.context_title !== null || edge.context_at !== null) {
    return 'context_title and context_at are only allowed on cites edges';
  }
  if (edge.type === 'member_of' && (!(edge.from_type === 'mover' || edge.from_type === 'price_move') || edge.to_type !== 'event_group')) {
    return 'member_of edges must run from mover or price_move to event_group';
  }
  if (edge.type === 'involves' && (!(edge.from_type === 'mover' || edge.from_type === 'event_group') || edge.to_type !== 'actor')) {
    return 'involves edges must run from mover or event_group to actor';
  }
  if (edge.type === 'triggered_by') {
    const priceMoveToMover = edge.from_type === 'price_move' && edge.to_type === 'mover';
    const moverToMover = edge.from_type === 'mover' && edge.to_type === 'mover';
    if (!priceMoveToMover && !moverToMover) {
      return 'triggered_by edges must run from price_move to mover, or from mover to mover';
    }
  }
  if (edge.type === 'contributes_to' && (edge.from_type !== 'mover' || edge.to_type !== 'mover')) {
    return 'contributes_to edges must run from mover to mover';
  }
  if (edge.type === 'in_anticipation_of' && (!(edge.from_type === 'mover' || edge.from_type === 'price_move') || edge.to_type !== 'mover')) {
    return 'in_anticipation_of edges must run from mover or price_move to mover';
  }
  if (!EDGE_TYPES.has(edge.type)) return `unknown edge type "${edge.type}"`;
  return null;
}

class ActorIndex {
  readonly byId = new Map<string, ActorRow>();
  readonly byName = new Map<string, string[]>();

  add(actor: ActorRow): void {
    this.byId.set(actor.id, actor);
    const key = actor.name.trim().toLowerCase();
    const list = this.byName.get(key) ?? [];
    if (!list.includes(actor.id)) list.push(actor.id);
    this.byName.set(key, list);
  }

  resolve(raw: string | null, fallback: string | null): { id: string | null; error: string | null } {
    if (!raw) return { id: fallback, error: null };
    if (this.byId.has(raw)) return { id: raw, error: null };
    const named = this.byName.get(raw.trim().toLowerCase()) ?? [];
    if (named.length === 1) return { id: named[0]!, error: null };
    if (named.length > 1) return { id: null, error: `Actor name "${raw}" matches more than one actor id` };
    return { id: null, error: `Actor "${raw}" does not exist in actors` };
  }
}

function seedActor(
  id: string,
  name: string,
  tags: string[],
  loadedAt: string
): ActorRow {
  return {
    id,
    name,
    entity_type: 'system',
    tags,
    clerk_user_id: null,
    credibility: null,
    bio: null,
    ticker: null,
    staging: null,
    staging_note: null,
    created_by: SYSTEM_IMPORT_ACTOR_ID,
    updated_by: null,
    verified_by: null,
    created_at: loadedAt,
    updated_at: null,
    verified_at: null,
  };
}

function parseAudit(
  row: Record<string, unknown>,
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  tab: string,
  rowNum: number,
  options?: { verifiedByRequired?: boolean; verifiedAt?: string | null }
): AuditFields | null {
  const created = index.resolve(getString(row, 'created_by'), SYSTEM_IMPORT_ACTOR_ID);
  if (created.error || !created.id) {
    errors.push({ tab, row: rowNum, field: 'created_by', message: created.error ?? 'created_by is required' });
    return null;
  }
  const updatedRaw = getString(row, 'updated_by');
  const updated = index.resolve(updatedRaw, null);
  if (updated.error) {
    errors.push({ tab, row: rowNum, field: 'updated_by', message: updated.error });
    return null;
  }
  const verifiedRaw = getString(row, 'verified_by');
  let verifiedId: string | null = null;
  if (verifiedRaw || options?.verifiedByRequired) {
    const verified = index.resolve(verifiedRaw, null);
    if (verified.error || !verified.id) {
      errors.push({
        tab,
        row: rowNum,
        field: 'verified_by',
        message: verified.error ?? 'verified_by is required',
      });
      return null;
    }
    verifiedId = verified.id;
  }
  const createdAt = parseTimestamp(row['created_at'], 'created_at', errors, tab, rowNum) ?? loadedAt;
  const updatedAt = parseTimestamp(row['updated_at'], 'updated_at', errors, tab, rowNum);
  const verifiedAt = options?.verifiedAt !== undefined
    ? options.verifiedAt
    : parseTimestamp(row['verified_at'], 'verified_at', errors, tab, rowNum);
  return {
    created_by: created.id,
    updated_by: updated.id,
    verified_by: verifiedId,
    created_at: createdAt,
    updated_at: updatedAt,
    verified_at: verifiedAt,
    staging: null,
    staging_note: null,
  };
}

function parseActors(
  rows: Record<string, unknown>[],
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): ActorRow[] {
  const actors: ActorRow[] = [];
  const index = new ActorIndex();
  for (const seed of [
    seedActor(SYSTEM_IMPORT_ACTOR_ID, 'System import', ['system'], loadedAt),
    seedActor(MARKET_HOUND_ACTOR_ID, 'Market Hound', ['agent'], loadedAt),
    seedActor(SHINY_COIN_ACTOR_ID, 'Shiny Coin', ['agent'], loadedAt),
  ]) {
    index.add(seed);
  }

  const pending: { row: Record<string, unknown>; rowNum: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    pending.push({ row, rowNum: i + 2 });
  }

  // First pass: collect ids and names so created_by can resolve against the sheet.
  const draft: ActorRow[] = [];
  for (const { row, rowNum } of pending) {
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'actors', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const name = getString(row, 'name');
    const entityTypeRaw = getString(row, 'entity_type');
    if (!id || !name || !entityTypeRaw) {
      if (!id) errors.push({ tab: 'actors', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
      if (!name) errors.push({ tab: 'actors', row: rowNum, field: 'name', message: 'Required field "name" is missing or empty' });
      if (!entityTypeRaw) errors.push({ tab: 'actors', row: rowNum, field: 'entity_type', message: 'Required field "entity_type" is missing or empty' });
      continue;
    }
    const entityTypeLookup = entityTypeRaw.toLowerCase() === 'organization' ? 'organisation' : entityTypeRaw;
    if (!ACTOR_ENTITY_TYPES.has(entityTypeLookup)) {
      errors.push({
        tab: 'actors',
        row: rowNum,
        field: 'entity_type',
        message: `"entity_type" must be one of [${[...ACTOR_ENTITY_TYPES].join(', ')}], got "${entityTypeRaw}"`,
      });
      continue;
    }
    const staging = parseStaging(row, errors, 'actors', rowNum);
    if (!staging) continue;
    let tags: string[] = [];
    const tagsRaw = getString(row, 'tags');
    if (tagsRaw) {
      tags = tagsRaw.split(/[|,]/).map((tag) => tag.trim()).filter(Boolean);
      const bad = tags.find((tag) => !ACTOR_TAGS.has(tag));
      if (bad) {
        errors.push({ tab: 'actors', row: rowNum, field: 'tags', message: `Unknown actor tag "${bad}"` });
        continue;
      }
    } else if (id === MARKET_HOUND_ACTOR_ID || id === SHINY_COIN_ACTOR_ID) {
      tags = ['agent'];
    } else if (id === SYSTEM_IMPORT_ACTOR_ID) {
      tags = ['system'];
    }
    const credibilityRaw = getString(row, 'credibility');
    let credibility: ActorRow['credibility'] = null;
    if (credibilityRaw) {
      if (!ACTOR_CREDIBILITY.has(credibilityRaw)) {
        errors.push({
          tab: 'actors',
          row: rowNum,
          field: 'credibility',
          message: `"credibility" must be one of [high, medium, low, unknown], got "${credibilityRaw}"`,
        });
        continue;
      }
      credibility = credibilityRaw as ActorRow['credibility'];
    }
    const actor: ActorRow = {
      id,
      name,
      entity_type: entityTypeLookup as ActorRow['entity_type'],
      tags,
      clerk_user_id: getString(row, 'clerk_user_id'),
      credibility,
      bio: getString(row, 'bio'),
      ticker: getString(row, 'ticker'),
      ...staging,
      created_by: SYSTEM_IMPORT_ACTOR_ID,
      updated_by: null,
      verified_by: null,
      created_at: loadedAt,
      updated_at: null,
      verified_at: null,
    };
    draft.push(actor);
    index.add(actor);
  }

  const seen = new Set<string>();
  for (const actor of draft) {
    if (seen.has(actor.id)) {
      errors.push({ tab: 'actors', row: 0, field: 'id', message: `Duplicate actor id "${actor.id}"` });
      continue;
    }
    seen.add(actor.id);
    const source = pending.find((item) => getString(item.row, 'id') === actor.id);
    if (!source) continue;
    const audit = parseAudit(source.row, index, loadedAt, errors, 'actors', source.rowNum);
    if (!audit) continue;
    actors.push({ ...actor, ...audit, staging: actor.staging, staging_note: actor.staging_note });
  }

  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  const merged: ActorRow[] = [];
  for (const seed of [
    seedActor(SYSTEM_IMPORT_ACTOR_ID, 'System import', ['system'], loadedAt),
    seedActor(MARKET_HOUND_ACTOR_ID, 'Market Hound', ['agent'], loadedAt),
    seedActor(SHINY_COIN_ACTOR_ID, 'Shiny Coin', ['agent'], loadedAt),
  ]) {
    merged.push(byId.get(seed.id) ?? seed);
    byId.delete(seed.id);
  }
  for (const actor of actors) {
    if (byId.has(actor.id)) {
      merged.push(actor);
      byId.delete(actor.id);
    }
  }
  return merged;
}

function parseMovers(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): MoverRow[] {
  const movers: MoverRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'movers', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const startAt = parseRequiredTimestamp(row, 'start_at', errors, 'movers', rowNum);
    const shortText = getString(row, 'short_text');
    const longText = getString(row, 'long_text');
    const type = getString(row, 'type');
    if (!id) errors.push({ tab: 'movers', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
    if (!shortText) errors.push({ tab: 'movers', row: rowNum, field: 'short_text', message: 'Required field "short_text" is missing or empty' });
    if (!longText) errors.push({ tab: 'movers', row: rowNum, field: 'long_text', message: 'Required field "long_text" is missing or empty' });
    if (!type) errors.push({ tab: 'movers', row: rowNum, field: 'type', message: 'Required field "type" is missing or empty' });
    if (!id || !startAt || !shortText || !longText || !type) continue;
    const endAt = parseTimestamp(row['end_at'], 'end_at', errors, 'movers', rowNum);
    if (endAt && endAt < startAt) {
      errors.push({ tab: 'movers', row: rowNum, field: 'end_at', message: 'end_at cannot be before start_at' });
      continue;
    }
    const before = errors.length;
    const startVariance = parseVariance(row, 'start_variance', errors, 'movers', rowNum);
    const endVariance = parseVariance(row, 'end_variance', errors, 'movers', rowNum);
    if (errors.length > before) continue;
    const staging = parseStaging(row, errors, 'movers', rowNum);
    if (!staging) continue;
    const audit = parseAudit(row, index, loadedAt, errors, 'movers', rowNum);
    if (!audit) continue;
    const impactRaw = getString(row, 'potential_impact');
    let potentialImpact: MoverRow['potential_impact'] = null;
    if (impactRaw) {
      if (!POTENTIAL_IMPACT_VALUES.has(impactRaw)) {
        errors.push({
          tab: 'movers',
          row: rowNum,
          field: 'potential_impact',
          message: `"potential_impact" must be one of [high, medium, low, unknown], got "${impactRaw}"`,
        });
        continue;
      }
      potentialImpact = impactRaw as MoverRow['potential_impact'];
    }
    const numViews = parseNumber(row, 'num_views');
    const isCommentary = parseBooleanFlag(row, 'is_commentary', errors, rowNum);
    if (isCommentary === null) continue;
    const isForecast = parseBooleanFlag(row, 'is_forecast', errors, rowNum);
    if (isForecast === null) continue;
    movers.push({
      id,
      content_hash: getString(row, 'content_hash'),
      start_at: startAt,
      start_variance: startVariance,
      end_at: endAt,
      end_variance: endVariance,
      short_text: shortText,
      long_text: longText,
      type,
      num_views: numViews !== null ? Math.trunc(numViews) : null,
      potential_impact: potentialImpact,
      perceived_impact_pathway: getString(row, 'perceived_impact_pathway'),
      who_benefits: getString(row, 'who_benefits'),
      is_commentary: isCommentary,
      is_forecast: isForecast,
      ...audit,
      ...staging,
    });
  }
  return movers;
}

function parsePriceMoves(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): PriceMoveRow[] {
  const moves: PriceMoveRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'price_move', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const ticker = getString(row, 'ticker');
    const startAt = parseRequiredTimestamp(row, 'start_at', errors, 'price_move', rowNum);
    if (!id) errors.push({ tab: 'price_move', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
    if (!ticker) errors.push({ tab: 'price_move', row: rowNum, field: 'ticker', message: 'Required field "ticker" is missing or empty' });
    if (!id || !ticker || !startAt) continue;
    const endAt = parseTimestamp(row['end_at'], 'end_at', errors, 'price_move', rowNum);
    if (endAt && endAt < startAt) {
      errors.push({ tab: 'price_move', row: rowNum, field: 'end_at', message: 'end_at cannot be before start_at' });
      continue;
    }
    const before = errors.length;
    const startVariance = parseVariance(row, 'start_variance', errors, 'price_move', rowNum);
    const endVariance = parseVariance(row, 'end_variance', errors, 'price_move', rowNum);
    if (errors.length > before) continue;
    const bounceRaw = getString(row, 'bounce_back');
    let bounceBack: PriceMoveRow['bounce_back'] = null;
    if (bounceRaw) {
      const normalized = bounceRaw.toLowerCase();
      if (!BOUNCE_BACK_VALUES.has(normalized)) {
        errors.push({
          tab: 'price_move',
          row: rowNum,
          field: 'bounce_back',
          message: `"bounce_back" must be one of [no, yes, partial], got "${bounceRaw}"`,
        });
        continue;
      }
      bounceBack = normalized as PriceMoveRow['bounce_back'];
    }
    const staging = parseStaging(row, errors, 'price_move', rowNum);
    if (!staging) continue;
    const audit = parseAudit(row, index, loadedAt, errors, 'price_move', rowNum);
    if (!audit) continue;
    const pct = row['price_delta_pct'] !== undefined && String(row['price_delta_pct']).trim() !== ''
      ? parseNumber(row, 'price_delta_pct')
      : parseNumber(row, 'pct_move');
    moves.push({
      id,
      ticker,
      start_at: startAt,
      start_variance: startVariance,
      end_at: endAt,
      end_variance: endVariance,
      price_before: parseNumber(row, 'price_before'),
      price_after: parseNumber(row, 'price_after'),
      price_delta: parseNumber(row, 'price_delta'),
      price_delta_pct: pct,
      bounce_back: bounceBack,
      ...audit,
      ...staging,
    });
  }
  return moves;
}

function parseEventGroups(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): EventGroupRow[] {
  const groups: EventGroupRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'event_groups', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const shortText = getString(row, 'short_text');
    const startAt = parseRequiredTimestamp(row, 'start_at', errors, 'event_groups', rowNum);
    const endAt = parseRequiredTimestamp(row, 'end_at', errors, 'event_groups', rowNum);
    if (!id) errors.push({ tab: 'event_groups', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
    if (!shortText) errors.push({ tab: 'event_groups', row: rowNum, field: 'short_text', message: 'Required field "short_text" is missing or empty' });
    if (!id || !shortText || !startAt || !endAt) continue;
    if (endAt < startAt) {
      errors.push({ tab: 'event_groups', row: rowNum, field: 'end_at', message: 'end_at cannot be before start_at' });
      continue;
    }
    const staging = parseStaging(row, errors, 'event_groups', rowNum);
    if (!staging) continue;
    const audit = parseAudit(row, index, loadedAt, errors, 'event_groups', rowNum);
    if (!audit) continue;
    groups.push({
      id,
      short_text: shortText,
      long_text: getString(row, 'long_text'),
      group_type: getString(row, 'group_type'),
      start_at: startAt,
      end_at: endAt,
      ...audit,
      ...staging,
    });
  }
  return groups;
}

interface RawSource {
  id: string;
  target_id: string;
  target_type: 'mover' | 'verified';
  url: string;
  source_type: string | null;
  title: string | null;
  published_at: string | null;
  audit: AuditFields;
  staging: string | null;
  staging_note: string | null;
  rowNum: number;
}

function parseRawSources(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): RawSource[] {
  const sources: RawSource[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'sources', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const targetId = getString(row, 'target_id');
    const targetTypeRaw = getString(row, 'target_type');
    const url = getString(row, 'url');
    if (!id) errors.push({ tab: 'sources', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
    if (!targetId) errors.push({ tab: 'sources', row: rowNum, field: 'target_id', message: 'Required field "target_id" is missing or empty' });
    if (!targetTypeRaw) errors.push({ tab: 'sources', row: rowNum, field: 'target_type', message: 'Required field "target_type" is missing or empty' });
    if (!url) errors.push({ tab: 'sources', row: rowNum, field: 'url', message: 'Required field "url" is missing or empty' });
    if (!id || !targetId || !targetTypeRaw || !url) continue;
    if (!SOURCE_TARGET_TYPES.has(targetTypeRaw)) {
      errors.push({
        tab: 'sources',
        row: rowNum,
        field: 'target_type',
        message: `"target_type" must be one of [mover, verified], got "${targetTypeRaw}"`,
      });
      continue;
    }
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      errors.push({ tab: 'sources', row: rowNum, field: 'url', message: `URL must start with http:// or https://, got "${url}"` });
      continue;
    }
    try {
      new URL(url);
    } catch {
      errors.push({ tab: 'sources', row: rowNum, field: 'url', message: `Invalid URL "${url}"` });
      continue;
    }
    const sourceTypeRaw = getString(row, 'source_type');
    if (sourceTypeRaw && !SOURCE_TYPES.has(sourceTypeRaw)) {
      errors.push({
        tab: 'sources',
        row: rowNum,
        field: 'source_type',
        message: `"source_type" must be one of [${[...SOURCE_TYPES].join(', ')}], got "${sourceTypeRaw}"`,
      });
      continue;
    }
    const staging = parseStaging(row, errors, 'sources', rowNum);
    if (!staging) continue;
    const audit = parseAudit(row, index, loadedAt, errors, 'sources', rowNum);
    if (!audit) continue;
    sources.push({
      id,
      target_id: targetId,
      target_type: targetTypeRaw as RawSource['target_type'],
      url,
      source_type: sourceTypeRaw,
      title: getString(row, 'title'),
      published_at: parseTimestamp(row['published_at'], 'published_at', errors, 'sources', rowNum),
      audit,
      staging: staging.staging,
      staging_note: staging.staging_note,
      rowNum,
    });
  }
  return sources;
}

function sourcesFromSheetRows(
  raw: RawSource[],
  errors: V3LoadError[]
): { sources: SourceRow[]; cites: EdgeRow[] } {
  const sources: SourceRow[] = [];
  const cites: EdgeRow[] = [];
  const seen = new Set<string>();
  for (const citation of raw) {
    if (seen.has(citation.id)) {
      errors.push({
        tab: 'sources',
        row: citation.rowNum,
        field: 'id',
        message: `Duplicate source id "${citation.id}"`,
      });
      continue;
    }
    seen.add(citation.id);
    sources.push({
      id: citation.id,
      url: citation.url,
      publisher: publisherFromUrl(citation.url),
      source_type: citation.source_type,
      title: citation.title,
      published_at: citation.published_at,
      staging: citation.staging,
      staging_note: citation.staging_note,
      created_by: citation.audit.created_by,
      updated_by: citation.audit.updated_by,
      verified_by: citation.audit.verified_by,
      created_at: citation.audit.created_at,
      updated_at: citation.audit.updated_at,
      verified_at: citation.audit.verified_at,
    });
    const fromId = citation.target_type === 'verified' && !citation.target_id.startsWith('ver-')
      ? `ver-${citation.target_id}`
      : citation.target_id;
    cites.push({
      id: `cite-${citation.id}`,
      from_id: fromId,
      from_type: citation.target_type,
      to_id: citation.id,
      to_type: 'source',
      type: 'cites',
      skew: null,
      confidence: null,
      context_title: citation.title,
      context_at: citation.published_at,
      staging: citation.staging,
      staging_note: citation.staging_note,
      created_by: citation.audit.created_by,
      updated_by: citation.audit.updated_by,
      verified_by: citation.audit.verified_by,
      created_at: citation.audit.created_at,
      updated_at: citation.audit.updated_at,
      verified_at: citation.audit.verified_at,
      sheetTab: 'sources',
      sheetRow: citation.rowNum,
    });
  }
  sources.sort((a, b) => compareSourceIds(a.id, b.id));
  return { sources, cites };
}

function parseVerified(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): VerifiedRow[] {
  const verified: VerifiedRow[] = [];
  const perMover = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'verified', row: rowNum, message: privacyViolation });
      continue;
    }
    const idMover = getString(row, 'id_mover');
    const shortText = getString(row, 'short_text');
    const longText = getString(row, 'long_text');
    const conclusionRaw = getString(row, 'conclusion');
    if (!idMover) errors.push({ tab: 'verified', row: rowNum, field: 'id_mover', message: 'Required field "id_mover" is missing or empty' });
    if (!shortText) errors.push({ tab: 'verified', row: rowNum, field: 'short_text', message: 'Required field "short_text" is missing or empty' });
    if (!longText) errors.push({ tab: 'verified', row: rowNum, field: 'long_text', message: 'Required field "long_text" is missing or empty' });
    if (!conclusionRaw) errors.push({ tab: 'verified', row: rowNum, field: 'conclusion', message: 'Required field "conclusion" is missing or empty' });
    const confidenceRaw = row['confidence'];
    if (confidenceRaw === null || confidenceRaw === undefined || confidenceRaw === '') {
      errors.push({ tab: 'verified', row: rowNum, field: 'confidence', message: '"confidence" is required' });
    }
    const confidence = Number(confidenceRaw);
    if (confidenceRaw !== null && confidenceRaw !== undefined && confidenceRaw !== '' && (!Number.isInteger(confidence) || confidence < 0 || confidence > 100)) {
      errors.push({ tab: 'verified', row: rowNum, field: 'confidence', message: `"confidence" must be between 0 and 100, got ${confidenceRaw}` });
    }
    if (!idMover || !shortText || !longText || !conclusionRaw || !Number.isInteger(confidence) || confidence < 0 || confidence > 100) continue;
    if (!VERIFIED_CONCLUSIONS.has(conclusionRaw)) {
      errors.push({
        tab: 'verified',
        row: rowNum,
        field: 'conclusion',
        message: `"conclusion" must be one of [confirmed, refuted, inconclusive, pending], got "${conclusionRaw}"`,
      });
      continue;
    }
    const verifierName = getString(row, 'verified_by') ?? getString(row, 'id_verifier');
    const verifier = index.resolve(verifierName, null);
    if (verifier.error || !verifier.id) {
      errors.push({
        tab: 'verified',
        row: rowNum,
        field: 'verified_by',
        message: verifier.error ?? 'verified_by is required',
      });
      continue;
    }
    const sheetVerifiedAt = parseTimestamp(row['verified_at'], 'verified_at', errors, 'verified', rowNum);
    const sheetCreatedAt = parseTimestamp(row['created_at'], 'created_at', errors, 'verified', rowNum);
    const blankVerifiedAt = !sheetVerifiedAt && !sheetCreatedAt;
    const verifiedAt = sheetVerifiedAt ?? sheetCreatedAt ?? loadedAt;
    const staging = parseStaging(row, errors, 'verified', rowNum);
    if (!staging) continue;
    const created = index.resolve(getString(row, 'created_by'), SYSTEM_IMPORT_ACTOR_ID);
    if (created.error || !created.id) {
      errors.push({ tab: 'verified', row: rowNum, field: 'created_by', message: created.error ?? 'created_by is required' });
      continue;
    }
    const updated = index.resolve(getString(row, 'updated_by'), null);
    if (updated.error) {
      errors.push({ tab: 'verified', row: rowNum, field: 'updated_by', message: updated.error });
      continue;
    }
    const count = (perMover.get(idMover) ?? 0) + 1;
    perMover.set(idMover, count);
    const id = getString(row, 'id') ?? (count === 1 ? `ver-${idMover}` : `ver-${idMover}-${count}`);
    verified.push({
      id,
      id_mover: idMover,
      confidence,
      conclusion: conclusionRaw as VerifiedRow['conclusion'],
      short_text: shortText,
      long_text: longText,
      other_motive: getString(row, 'other_motive'),
      staging: staging.staging,
      staging_note: staging.staging_note,
      created_by: created.id,
      updated_by: updated.id,
      verified_by: verifier.id,
      created_at: sheetCreatedAt ?? verifiedAt,
      updated_at: parseTimestamp(row['updated_at'], 'updated_at', errors, 'verified', rowNum),
      verified_at: verifiedAt,
      sheetRow: rowNum,
      blankVerifiedAt,
    });
  }
  rejectVerifiedKeyCollisions(verified, errors);
  return verified;
}

function rejectVerifiedKeyCollisions(verified: VerifiedRow[], errors: V3LoadError[]): void {
  const seen = new Map<string, VerifiedRow>();
  for (const row of verified) {
    const key = `${row.id_mover}\0${row.verified_by}\0${row.verified_at}`;
    const prior = seen.get(key);
    if (!prior) {
      seen.set(key, row);
      continue;
    }
    const stamp = prior.blankVerifiedAt && row.blankVerifiedAt ? '(blank)' : row.verified_at;
    errors.push({
      tab: 'verified',
      row: row.sheetRow,
      field: 'verified_at',
      message:
        `verified rows ${prior.sheetRow} and ${row.sheetRow} share id_mover "${row.id_mover}", ` +
        `verified_by "${row.verified_by}", and verified_at ${stamp}; ` +
        `blank timestamps collide on UNIQUE (id_mover, verified_by, verified_at)`,
    });
  }
}

function parseLinks(
  rows: Record<string, unknown>[],
  index: ActorIndex,
  loadedAt: string,
  errors: V3LoadError[],
  privacy: PrivacyCheckOptions
): EdgeRow[] {
  const edges: EdgeRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (isBlankRow(row)) continue;
    const rowNum = i + 2;
    const privacyViolation = isPrivacyViolatingRow(row, privacy);
    if (privacyViolation) {
      errors.push({ tab: 'links', row: rowNum, message: privacyViolation });
      continue;
    }
    const id = getString(row, 'id');
    const fromId = getString(row, 'from_id');
    const fromTypeRaw = getString(row, 'from_type');
    const toId = getString(row, 'to_id');
    const toTypeRaw = getString(row, 'to_type');
    const typeRaw = getString(row, 'type');
    if (!id) errors.push({ tab: 'links', row: rowNum, field: 'id', message: 'Required field "id" is missing or empty' });
    if (!fromId) errors.push({ tab: 'links', row: rowNum, field: 'from_id', message: 'Required field "from_id" is missing or empty' });
    if (!fromTypeRaw) errors.push({ tab: 'links', row: rowNum, field: 'from_type', message: 'Required field "from_type" is missing or empty' });
    if (!toId) errors.push({ tab: 'links', row: rowNum, field: 'to_id', message: 'Required field "to_id" is missing or empty' });
    if (!toTypeRaw) errors.push({ tab: 'links', row: rowNum, field: 'to_type', message: 'Required field "to_type" is missing or empty' });
    if (!typeRaw) errors.push({ tab: 'links', row: rowNum, field: 'type', message: 'Required field "type" is missing or empty' });
    if (!id || !fromId || !fromTypeRaw || !toId || !toTypeRaw || !typeRaw) continue;
    if (!EDGE_NODE_TYPES.has(fromTypeRaw)) {
      errors.push({ tab: 'links', row: rowNum, field: 'from_type', message: `"from_type" must be one of [${[...EDGE_NODE_TYPES].join(', ')}], got "${fromTypeRaw}"` });
      continue;
    }
    if (!EDGE_NODE_TYPES.has(toTypeRaw)) {
      errors.push({ tab: 'links', row: rowNum, field: 'to_type', message: `"to_type" must be one of [${[...EDGE_NODE_TYPES].join(', ')}], got "${toTypeRaw}"` });
      continue;
    }
    if (!EDGE_TYPES.has(typeRaw) || typeRaw === 'cites') {
      errors.push({ tab: 'links', row: rowNum, field: 'type', message: `"type" must be a links edge type, got "${typeRaw}"` });
      continue;
    }
    const skewRaw = getString(row, 'skew');
    let skew: EdgeRow['skew'] = null;
    if (skewRaw) {
      if (!EDGE_SKEW.has(skewRaw)) {
        errors.push({ tab: 'links', row: rowNum, field: 'skew', message: `"skew" must be one of [positive, negative, neutral, mixed], got "${skewRaw}"` });
        continue;
      }
      skew = skewRaw as EdgeRow['skew'];
    }
    let confidence: number | null = null;
    if (row['confidence'] !== null && row['confidence'] !== undefined && row['confidence'] !== '') {
      const value = Number(row['confidence']);
      if (!Number.isInteger(value) || value < 0 || value > 100) {
        errors.push({ tab: 'links', row: rowNum, field: 'confidence', message: `"confidence" must be between 0 and 100, got ${row['confidence']}` });
        continue;
      }
      confidence = value;
    }
    const staging = parseStaging(row, errors, 'links', rowNum);
    if (!staging) continue;
    const audit = parseAudit(row, index, loadedAt, errors, 'links', rowNum);
    if (!audit) continue;
    const edge: EdgeRow = {
      id,
      from_id: fromId,
      from_type: fromTypeRaw as V3NodeType,
      to_id: toId,
      to_type: toTypeRaw as V3NodeType,
      type: typeRaw,
      skew,
      confidence,
      context_title: null,
      context_at: null,
      ...audit,
      ...staging,
      sheetTab: 'links',
      sheetRow: rowNum,
    };
    const shape = edgeShapeError(edge);
    if (shape) {
      errors.push({ tab: 'links', row: rowNum, field: 'type', message: shape });
      continue;
    }
    edges.push(edge);
  }
  return edges;
}

function nodeMaps(batch: ParsedBatch): Record<V3NodeType, Map<string, { staging: string | null }>> {
  return {
    mover: new Map(batch.movers.map((row) => [row.id, row])),
    price_move: new Map(batch.priceMoves.map((row) => [row.id, row])),
    event_group: new Map(batch.eventGroups.map((row) => [row.id, row])),
    actor: new Map(batch.actors.map((row) => [row.id, row])),
    verified: new Map(batch.verified.map((row) => [row.id, row])),
    source: new Map(batch.sources.map((row) => [row.id, row])),
  };
}

export interface ParseV3TabsOptions {
  /**
   * `reset:v3` rejects a live edge that points at a `staging='delete'` node.
   * `sync:v3` allows that sheet shape, then stores the touching edge as
   * `delete` so a later identical sync can leave the retired edge unchanged.
   */
  allowLiveEdgesToDeletedNodes?: boolean;
}

export function validateV3Batch(
  batch: ParsedBatch,
  errors: V3LoadError[],
  options?: ParseV3TabsOptions
): void {
  const actorIds = new Set(batch.actors.map((actor) => actor.id));
  const moverIds = new Set(batch.movers.map((mover) => mover.id));
  const nodes = nodeMaps(batch);

  const checkAudit = (tab: string, row: number, fields: { created_by: string; updated_by: string | null; verified_by: string | null }) => {
    for (const field of ['created_by', 'updated_by', 'verified_by'] as const) {
      const value = fields[field];
      if (!value) continue;
      if (!actorIds.has(value)) {
        errors.push({
          tab,
          row,
          field,
          message: `${field} "${value}" does not exist in actors`,
        });
      }
    }
  };

  batch.actors.forEach((row, i) => checkAudit('actors', i + 2, row));
  batch.movers.forEach((row, i) => checkAudit('movers', i + 2, row));
  batch.priceMoves.forEach((row, i) => checkAudit('price_move', i + 2, row));
  batch.eventGroups.forEach((row, i) => checkAudit('event_groups', i + 2, row));
  batch.sources.forEach((row, i) => checkAudit('sources', i + 2, row));
  batch.verified.forEach((row) => {
    checkAudit('verified', row.sheetRow, row);
    if (!moverIds.has(row.id_mover)) {
      errors.push({
        tab: 'verified',
        row: row.sheetRow,
        field: 'id_mover',
        message: `verified.id_mover "${row.id_mover}" does not exist in movers`,
      });
    }
  });

  const seenEdgeKeys = new Set<string>();
  for (const edge of batch.edges) {
    checkAudit(edge.sheetTab, edge.sheetRow, edge);
    const shape = edgeShapeError(edge);
    if (shape) {
      errors.push({ tab: edge.sheetTab, row: edge.sheetRow, field: 'type', message: shape });
    }
    const key = `${edge.from_id}|${edge.from_type}|${edge.to_id}|${edge.to_type}|${edge.type}`;
    if (seenEdgeKeys.has(key)) {
      errors.push({
        tab: edge.sheetTab,
        row: edge.sheetRow,
        message: `Duplicate edge (${edge.from_id}, ${edge.from_type}, ${edge.to_id}, ${edge.to_type}, ${edge.type}); cites of the same URL by the same node collide on UNIQUE (from_id, from_type, to_id, to_type, type)`,
      });
    }
    seenEdgeKeys.add(key);

    const fromNode = nodes[edge.from_type].get(edge.from_id);
    const toNode = nodes[edge.to_type].get(edge.to_id);
    if (!fromNode) {
      errors.push({
        tab: edge.sheetTab,
        row: edge.sheetRow,
        field: 'from_id',
        message: `Orphan edge ${edge.id}: ${edge.from_type} "${edge.from_id}" does not exist`,
      });
    }
    if (!toNode) {
      errors.push({
        tab: edge.sheetTab,
        row: edge.sheetRow,
        field: 'to_id',
        message: `Orphan edge ${edge.id}: ${edge.to_type} "${edge.to_id}" does not exist`,
      });
    }
    if (edge.staging === null && options?.allowLiveEdgesToDeletedNodes !== true) {
      if (fromNode?.staging === 'delete') {
        errors.push({
          tab: edge.sheetTab,
          row: edge.sheetRow,
          field: 'from_id',
          message: `Live edge ${edge.id} points at ${edge.from_type} "${edge.from_id}" marked staging='delete'`,
        });
      }
      if (toNode?.staging === 'delete') {
        errors.push({
          tab: edge.sheetTab,
          row: edge.sheetRow,
          field: 'to_id',
          message: `Live edge ${edge.id} points at ${edge.to_type} "${edge.to_id}" marked staging='delete'`,
        });
      }
    }
  }
}

export function parseV3Tabs(
  data: V3TabData,
  loadedAt: Date = new Date(),
  options?: ParseV3TabsOptions
): { batch: ParsedBatch | null; errors: V3LoadError[]; skippedBlankRows: number } {
  const errors: V3LoadError[] = [];
  const loadedIso = utcIso(loadedAt);
  const skippedBlankRows = countBlankRows(data);

  for (const tab of Object.keys(data)) {
    if ((FORBIDDEN_TAB_NAMES as readonly string[]).includes(tab)) {
      errors.push({
        tab,
        row: 0,
        message: `Tab "${tab}" is reference-only and is never loaded`,
      });
    }
  }

  for (const tab of V3_TAB_NAMES) {
    const rows = data[tab];
    if (!rows || rows.length === 0) continue;
    const headers = Object.keys(rows[0]!);
    const headerViolation = isPrivacyViolatingHeaders(headers);
    if (headerViolation) errors.push({ tab, row: 0, message: headerViolation });
  }

  const privacy: PrivacyCheckOptions = {
    publicInstitutions: publicInstitutionNamesFromActors(data.actors ?? []),
    publicTickers: publicTickersFromActors(data.actors ?? []),
  };

  const actors = parseActors(data.actors ?? [], loadedIso, errors, privacy);
  const index = new ActorIndex();
  for (const actor of actors) index.add(actor);

  const movers = parseMovers(data.movers ?? [], index, loadedIso, errors, privacy);
  const eventGroups = parseEventGroups(data.event_groups ?? [], index, loadedIso, errors, privacy);
  const priceMoves = parsePriceMoves(data.price_move ?? [], index, loadedIso, errors, privacy);
  const rawSources = parseRawSources(data.sources ?? [], index, loadedIso, errors, privacy);
  const { sources, cites } = sourcesFromSheetRows(rawSources, errors);
  const verified = parseVerified(data.verified ?? [], index, loadedIso, errors, privacy);
  const links = parseLinks(data.links ?? [], index, loadedIso, errors, privacy);
  const edges = [...links, ...cites];

  const batch: ParsedBatch = { actors, movers, eventGroups, priceMoves, sources, verified, edges };
  validateV3Batch(batch, errors, options);
  if (errors.length > 0) return { batch: null, errors, skippedBlankRows };
  return { batch, errors, skippedBlankRows };
}

async function readCounts(conn: V3SqlConnection): Promise<V3TableCounts> {
  const result = await conn.runAndReadAll(`
    SELECT
      (SELECT count(*) FROM actors) AS actors,
      (SELECT count(*) FROM movers) AS movers,
      (SELECT count(*) FROM event_groups) AS event_groups,
      (SELECT count(*) FROM price_move) AS price_move,
      (SELECT count(*) FROM sources) AS sources,
      (SELECT count(*) FROM verified) AS verified,
      (SELECT count(*) FROM edges) AS edges
  `);
  const row = result.getRowObjectsJS()[0] ?? {};
  return {
    actors: Number(row.actors ?? 0),
    movers: Number(row.movers ?? 0),
    event_groups: Number(row.event_groups ?? 0),
    price_move: Number(row.price_move ?? 0),
    sources: Number(row.sources ?? 0),
    verified: Number(row.verified ?? 0),
    edges: Number(row.edges ?? 0),
  };
}

async function wipeEditorialTables(conn: V3SqlConnection): Promise<void> {
  for (const table of ['edges', 'verified', 'sources', 'price_move', 'event_groups', 'movers', 'actors']) {
    await conn.run(`DELETE FROM ${table}`);
  }
}

async function insertActors(conn: V3SqlConnection, actors: ActorRow[]): Promise<void> {
  for (const actor of actors) {
    await conn.run(
      `INSERT INTO actors (
         id, name, entity_type, tags, clerk_user_id, credibility, bio, ticker,
         staging, staging_note, created_by, updated_by, verified_by, created_at, updated_at, verified_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        actor.id, actor.name, actor.entity_type, listValue(actor.tags), actor.clerk_user_id,
        actor.credibility, actor.bio, actor.ticker, actor.staging, actor.staging_note, actor.created_by,
        actor.updated_by, actor.verified_by, actor.created_at, actor.updated_at, actor.verified_at,
      ],
      [
        VARCHAR, VARCHAR, VARCHAR, LIST(VARCHAR), VARCHAR, VARCHAR, VARCHAR, VARCHAR,
        VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR,
      ]
    );
  }
}

async function writeBatch(conn: V3SqlConnection, batch: ParsedBatch): Promise<void> {
  await wipeEditorialTables(conn);
  await insertActors(conn, batch.actors);
  for (const mover of batch.movers) {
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
  for (const group of batch.eventGroups) {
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
  for (const move of batch.priceMoves) {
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
  for (const source of batch.sources) {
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
  for (const row of batch.verified) {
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
  for (const edge of batch.edges) {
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
}

export async function validateLoadedV3Database(conn: V3SqlConnection): Promise<V3LoadError[]> {
  const errors: V3LoadError[] = [];
  const tables = ['actors', 'movers', 'price_move', 'event_groups', 'sources', 'verified', 'edges'] as const;
  for (const table of tables) {
    const missing = await conn.runAndReadAll(`
      SELECT t.created_by AS id, 'created_by' AS field FROM ${table} t
      LEFT JOIN actors a ON a.id = t.created_by WHERE a.id IS NULL
      UNION ALL
      SELECT t.updated_by, 'updated_by' FROM ${table} t
      LEFT JOIN actors a ON a.id = t.updated_by WHERE t.updated_by IS NOT NULL AND a.id IS NULL
      UNION ALL
      SELECT t.verified_by, 'verified_by' FROM ${table} t
      LEFT JOIN actors a ON a.id = t.verified_by WHERE t.verified_by IS NOT NULL AND a.id IS NULL
    `);
    for (const row of missing.getRowObjectsJS()) {
      errors.push({
        tab: table,
        row: 0,
        field: String(row.field),
        message: `${String(row.field)} "${String(row.id)}" does not exist in actors`,
      });
    }
  }
  const missingMovers = await conn.runAndReadAll(`
    SELECT v.id, v.id_mover FROM verified v
    LEFT JOIN movers m ON m.id = v.id_mover
    WHERE m.id IS NULL
  `);
  for (const row of missingMovers.getRowObjectsJS()) {
    errors.push({
      tab: 'verified',
      row: 0,
      field: 'id_mover',
      message: `verified.id_mover "${String(row.id_mover)}" does not exist in movers`,
    });
  }

  const knownTypes = Object.keys(NODE_TABLE)
    .map((nodeType) => `'${nodeType}'`)
    .join(', ');
  const unknownEnds = await conn.runAndReadAll(`
    SELECT id, 'from' AS end_name, from_type AS node_type
    FROM edges
    WHERE from_type NOT IN (${knownTypes})
    UNION ALL
    SELECT id, 'to' AS end_name, to_type AS node_type
    FROM edges
    WHERE to_type NOT IN (${knownTypes})
  `);
  for (const row of unknownEnds.getRowObjectsJS()) {
    errors.push({
      tab: 'edges',
      row: 0,
      message: `Edge ${String(row.id)} has unknown ${String(row.end_name)}_type "${String(row.node_type)}"`,
    });
  }

  const orphanSelects: string[] = [];
  const liveDeletedSelects: string[] = [];
  for (const [nodeType, table] of Object.entries(NODE_TABLE)) {
    for (const end of ['from', 'to'] as const) {
      orphanSelects.push(`
        SELECT e.id AS edge_id, '${end}' AS end_name, e.${end}_type AS node_type, e.${end}_id AS node_id
        FROM edges e
        LEFT JOIN ${table} n ON n.id = e.${end}_id
        WHERE e.${end}_type = '${nodeType}' AND n.id IS NULL
      `);
      liveDeletedSelects.push(`
        SELECT e.id AS edge_id, '${end}' AS end_name, e.${end}_type AS node_type, e.${end}_id AS node_id
        FROM edges e
        JOIN ${table} n ON n.id = e.${end}_id
        WHERE e.${end}_type = '${nodeType}'
          AND e.staging IS NULL
          AND n.staging = 'delete'
      `);
    }
  }

  const orphans = await conn.runAndReadAll(orphanSelects.join(' UNION ALL '));
  for (const row of orphans.getRowObjectsJS()) {
    errors.push({
      tab: 'edges',
      row: 0,
      field: `${String(row.end_name)}_id`,
      message: `Orphan edge ${String(row.edge_id)}: ${String(row.node_type)} "${String(row.node_id)}" does not exist`,
    });
  }

  const liveDeleted = await conn.runAndReadAll(liveDeletedSelects.join(' UNION ALL '));
  for (const row of liveDeleted.getRowObjectsJS()) {
    errors.push({
      tab: 'edges',
      row: 0,
      field: `${String(row.end_name)}_id`,
      message: `Live edge ${String(row.edge_id)} points at ${String(row.node_type)} "${String(row.node_id)}" marked staging='delete'`,
    });
  }
  return errors;
}

function isHtmlSignInBody(text: string, contentType: string): boolean {
  if (contentType.toLowerCase().includes('text/html')) return true;
  const sample = text.slice(0, 2000).trim().toLowerCase();
  if (sample.startsWith('<!doctype html') || sample.startsWith('<html')) return true;
  if (sample.includes('<html') && (sample.includes('sign in') || sample.includes('accounts.google.com'))) return true;
  return false;
}

export async function fetchV3SheetTabs(
  sheetId: string,
  fetchImpl: typeof fetch = fetch
): Promise<Record<V3TabName, string>> {
  const id = sheetId.trim();
  if (!SHEET_ID_PATTERN.test(id)) {
    throw new SheetInputError('Invalid sheet id. Expected 10-128 characters of letters, digits, "_" or "-".');
  }
  const tabs = {} as Record<V3TabName, string>;
  for (const tab of V3_TAB_NAMES) {
    const url = v3SheetTabUrl(id, tab);
    let response: Response;
    try {
      response = await fetchImpl(url);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new SheetInputError(`Failed to fetch tab "${tab}": ${reason}`);
    }
    if (!response.ok) throw new SheetInputError(`Failed to fetch tab "${tab}": HTTP ${response.status}`);
    const finalUrl = response.url ?? '';
    if (finalUrl && !finalUrl.startsWith('https://docs.google.com/')) {
      throw new SheetInputError(`Tab "${tab}" redirected away from Google Sheets (sign-in or other host).`);
    }
    const contentType = response.headers?.get('content-type') ?? '';
    const text = await response.text();
    if (isHtmlSignInBody(text, contentType)) {
      throw new SheetInputError(
        `Tab "${tab}" returned an HTML sign-in page. Sharing this spreadsheet for the CSV export exposes every tab. Use a separate spreadsheet that holds only the public v2 tabs, with no personal rows or other tabs (see #1).`
      );
    }
    tabs[tab] = text;
  }
  return tabs;
}

export function v3CsvTabsToData(tabs: Partial<Record<string, string>>): V3TabData {
  const data: V3TabData & Record<string, Record<string, unknown>[]> = {};
  for (const [tab, csv] of Object.entries(tabs)) {
    if (csv === undefined) continue;
    data[tab] = parseCSV(csv);
  }
  return data;
}

export async function loadV3Tabs(
  conn: V3SqlConnection,
  data: V3TabData,
  options?: { dryRun?: boolean; loadedAt?: Date }
): Promise<V3LoadSummary> {
  const parsed = parseV3Tabs(data, options?.loadedAt ?? new Date());
  if (!parsed.batch) {
    return {
      success: false,
      errors: parsed.errors,
      counts: EMPTY_COUNTS,
      skippedBlankRows: parsed.skippedBlankRows,
    };
  }
  if (options?.dryRun) {
    return {
      success: true,
      errors: [],
      counts: {
        actors: parsed.batch.actors.length,
        movers: parsed.batch.movers.length,
        event_groups: parsed.batch.eventGroups.length,
        price_move: parsed.batch.priceMoves.length,
        sources: parsed.batch.sources.length,
        verified: parsed.batch.verified.length,
        edges: parsed.batch.edges.length,
      },
      skippedBlankRows: parsed.skippedBlankRows,
    };
  }

  await conn.run('BEGIN');
  try {
    await writeBatch(conn, parsed.batch);
    const postErrors = await validateLoadedV3Database(conn);
    if (postErrors.length > 0) {
      await conn.run('ROLLBACK');
      return {
        success: false,
        errors: postErrors,
        counts: EMPTY_COUNTS,
        skippedBlankRows: parsed.skippedBlankRows,
      };
    }
    await conn.run('COMMIT');
  } catch (err) {
    try {
      await conn.run('ROLLBACK');
    } catch {
      // The failed statement may already have aborted the transaction.
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      errors: [{ tab: 'load', row: 0, message }],
      counts: EMPTY_COUNTS,
      skippedBlankRows: parsed.skippedBlankRows,
    };
  }

  return {
    success: true,
    errors: [],
    counts: await readCounts(conn),
    tableCounts: true,
    skippedBlankRows: parsed.skippedBlankRows,
  };
}

export async function loadV3Sheet(
  conn: V3SqlConnection,
  input: LoadV3SheetInput
): Promise<V3LoadSummary> {
  const provided = input.tabs ?? {};
  let tabs: Partial<Record<string, string>>;
  if (Object.keys(provided).length > 0) {
    tabs = provided;
  } else {
    const sheetId = input.sheetId?.trim() ?? '';
    if (!sheetId) throw new SheetInputError('Provide sheetId or tabs');
    tabs = await fetchV3SheetTabs(sheetId, input.fetchImpl);
  }
  return loadV3Tabs(conn, v3CsvTabsToData(tabs), { dryRun: input.dryRun === true, loadedAt: input.loadedAt });
}

function assertNodeType(nodeType: string): asserts nodeType is V3NodeType {
  if (!EDGE_NODE_TYPES.has(nodeType)) {
    throw new Error(`Unknown node type "${nodeType}"`);
  }
}

/** Soft-delete a node and every edge that touches it (D14). */
export async function cascadeSoftDelete(
  conn: V3SqlConnection,
  nodeType: V3NodeType,
  nodeId: string
): Promise<void> {
  assertNodeType(nodeType);
  const table = NODE_TABLE[nodeType];
  await conn.run(`UPDATE ${table} SET staging = 'delete' WHERE id = $1`, [nodeId]);
  await conn.run(
    `UPDATE edges SET staging = 'delete'
     WHERE (from_id = $1 AND from_type = $2) OR (to_id = $1 AND to_type = $2)`,
    [nodeId, nodeType]
  );
}

/** Hard-delete a node after removing every edge that touches it (D14). */
export async function cascadeHardDelete(
  conn: V3SqlConnection,
  nodeType: V3NodeType,
  nodeId: string
): Promise<void> {
  assertNodeType(nodeType);
  const table = NODE_TABLE[nodeType];
  await conn.run(
    `DELETE FROM edges WHERE (from_id = $1 AND from_type = $2) OR (to_id = $1 AND to_type = $2)`,
    [nodeId, nodeType]
  );
  await conn.run(`DELETE FROM ${table} WHERE id = $1`, [nodeId]);
}
