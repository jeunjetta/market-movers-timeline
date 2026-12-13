/**
 * V2 Multi-Tab Google Sheet Importer (`server/v2-sheet-importer.ts`)
 *
 * Fetches and imports a 7-tab Google Sheet (movers, verified, price_move, event_groups,
 * actors, links, sources) into DuckDB / MotherDuck for the Market Movers Timeline v2 schema.
 *
 * Security:
 * - Validates sheetId format to prevent SSRF/path injection
 * - Rejects HTML responses (Google sign-in redirects) to avoid silent failures
 * - Enforces #1 privacy guardrail: rejects rows containing personal portfolio data
 */

import { parseVarianceSeconds, type DuckDbStore, type Mover, type Verified, type PriceMove, type EventGroup, type Actor, type Link, type Source } from './duckdb-store.js';

export const V2_TAB_NAMES = ['movers', 'verified', 'price_move', 'event_groups', 'actors', 'links', 'sources'] as const;
export type V2TabName = (typeof V2_TAB_NAMES)[number];

export interface V2ImportResult {
  ok: boolean;
  dryRun: boolean;
  counts: Record<V2TabName, number>;
  errors: string[];
  durationMs: number;
}

export interface V2TableCounts {
  movers: number;
  verified: number;
  price_move: number;
  event_groups: number;
  actors: number;
  links: number;
  sources: number;
}

const SHEET_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

const PRIVACY_PATTERNS = [
  /\bmy\s+(holdings?|positions?|trades?|portfolio|stop[-\s]?loss|wallet|account)/i,
  /\bpersonal\s+(trades?|positions?|holdings?|portfolio)/i,
  /\bstop[-\s]?loss\s+at\s+\d/i,
  /\b(bought|sold)\s+\d+(\.\d+)?\s*(btc|eth|bitcoin|ether)/i,
  /\bwallet\s+address/i,
  /\b0x[a-fA-F0-9]{40}\b/,
  /\bbc1[a-zA-HJ-NP-Z0-9]{25,39}\b/,
];

export function validateSheetId(sheetId: string): { ok: true } | { ok: false; error: string } {
  if (!sheetId || typeof sheetId !== 'string') {
    return { ok: false, error: 'sheetId is required' };
  }
  if (!SHEET_ID_PATTERN.test(sheetId)) {
    return { ok: false, error: 'Invalid sheetId format (must be 10-128 alphanumeric/underscore/hyphen characters)' };
  }
  return { ok: true };
}

export function containsPrivacyViolation(text: string): boolean {
  if (!text) return false;
  return PRIVACY_PATTERNS.some(pattern => pattern.test(text));
}

export function checkRowPrivacy(row: Record<string, unknown>, tabName: string, rowIndex: number): string | null {
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'string' && containsPrivacyViolation(value)) {
      return `Privacy violation in ${tabName} row ${rowIndex + 1}, column "${key}": contains personal portfolio/trading data (#1)`;
    }
  }
  return null;
}

export function buildSheetCsvUrl(sheetId: string, tabName: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;
}

export interface FetchV2SheetTabsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function fetchV2SheetTabs(
  sheetId: string,
  options: FetchV2SheetTabsOptions = {}
): Promise<{ ok: true; tabs: Record<V2TabName, string> } | { ok: false; error: string }> {
  const validation = validateSheetId(sheetId);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const tabs: Partial<Record<V2TabName, string>> = {};
  const errors: string[] = [];

  const fetchTab = async (tabName: V2TabName): Promise<void> => {
    const url = buildSheetCsvUrl(sheetId, tabName);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(url, { signal: controller.signal });
      clearTimeout(timer);

      if (!response.ok) {
        errors.push(`${tabName}: HTTP ${response.status} ${response.statusText}`);
        return;
      }

      const contentType = response.headers.get('content-type') ?? '';
      const text = await response.text();

      if (contentType.includes('text/html') || text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
        errors.push(`${tabName}: Received HTML instead of CSV (likely Google sign-in redirect; ensure the sheet is published)`);
        return;
      }

      tabs[tabName] = text;
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === 'AbortError') {
        errors.push(`${tabName}: Request timed out after ${timeoutMs}ms`);
      } else {
        errors.push(`${tabName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  await Promise.all(V2_TAB_NAMES.map(fetchTab));

  if (errors.length > 0) {
    return { ok: false, error: errors.join('; ') };
  }

  return { ok: true, tabs: tabs as Record<V2TabName, string> };
}

function parseDate(value: string | undefined | null): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseNumber(value: string | undefined | null): number | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isNaN(num) ? null : num;
}

function parseInteger(value: string | undefined | null): number | null {
  const num = parseNumber(value);
  if (num === null) return null;
  return Math.trunc(num);
}

export function parseCsvRows(csv: string): Array<Record<string, string>> {
  const lines = csv.split(/\r?\n/);
  if (lines.length < 2) return [];

  const headerLine = lines[0]!;
  const headers = parseCsvLine(headerLine);
  const rows: Array<Record<string, string>> = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const values = parseCsvLine(line);
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]!] = values[j] ?? '';
    }
    rows.push(row);
  }

  return rows;
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        result.push(current);
        current = '';
      } else {
        current += char;
      }
    }
  }
  result.push(current);
  return result;
}

function parseMover(row: Record<string, string>, index: number, errors: string[]): Mover | null {
  const id = row['id']?.trim();
  const startAtStr = row['start_at']?.trim();
  const shortText = row['short_text']?.trim();
  const longText = row['long_text']?.trim();
  const type = row['type']?.trim();

  if (!id) {
    errors.push(`movers row ${index + 1}: missing id`);
    return null;
  }
  const startAt = parseDate(startAtStr);
  if (!startAt) {
    errors.push(`movers row ${index + 1}: invalid or missing start_at`);
    return null;
  }
  if (!shortText) {
    errors.push(`movers row ${index + 1}: missing short_text`);
    return null;
  }
  if (!type) {
    errors.push(`movers row ${index + 1}: missing type`);
    return null;
  }

  let startVariance: number | null = null;
  try {
    startVariance = parseVarianceSeconds(row['start_variance']);
  } catch (err) {
    errors.push(`movers row ${index + 1}: ${(err as Error).message}`);
  }

  let endVariance: number | null = null;
  try {
    endVariance = parseVarianceSeconds(row['end_variance']);
  } catch (err) {
    errors.push(`movers row ${index + 1}: ${(err as Error).message}`);
  }

  const potentialImpact = row['potential_impact']?.trim() as Mover['potential_impact'];

  return {
    id,
    content_hash: row['content_hash']?.trim() || null,
    start_at: startAt,
    start_variance: startVariance,
    end_at: parseDate(row['end_at']),
    end_variance: endVariance,
    short_text: shortText,
    long_text: longText ?? '',
    type,
    num_views: parseInteger(row['num_views']),
    potential_impact: potentialImpact || null,
  };
}

function parseVerified(row: Record<string, string>, index: number, errors: string[]): Verified | null {
  const idMover = row['id_mover']?.trim();
  const idVerifier = row['id_verifier']?.trim();
  const verifiedBy = row['verified_by']?.trim();
  const confidenceNum = parseInteger(row['confidence']);
  const conclusion = row['conclusion']?.trim() as Verified['conclusion'];
  const shortText = row['short_text']?.trim();
  const longText = row['long_text']?.trim();

  if (!idMover) {
    errors.push(`verified row ${index + 1}: missing id_mover`);
    return null;
  }
  if (!idVerifier) {
    errors.push(`verified row ${index + 1}: missing id_verifier`);
    return null;
  }
  if (!verifiedBy) {
    errors.push(`verified row ${index + 1}: missing verified_by`);
    return null;
  }
  if (confidenceNum === null || confidenceNum < 0 || confidenceNum > 100) {
    errors.push(`verified row ${index + 1}: confidence must be 0-100`);
    return null;
  }
  if (!conclusion || !['confirmed', 'refuted', 'inconclusive', 'pending'].includes(conclusion)) {
    errors.push(`verified row ${index + 1}: invalid conclusion (must be confirmed/refuted/inconclusive/pending)`);
    return null;
  }
  if (!shortText) {
    errors.push(`verified row ${index + 1}: missing short_text`);
    return null;
  }

  return {
    id_mover: idMover,
    id_verifier: idVerifier,
    created_at: parseDate(row['created_at']) ?? undefined,
    verified_by: verifiedBy,
    confidence: confidenceNum,
    conclusion,
    short_text: shortText,
    long_text: longText ?? '',
    other_motive: row['other_motive']?.trim() || null,
  };
}

function parsePriceMove(row: Record<string, string>, index: number, errors: string[]): PriceMove | null {
  const id = row['id']?.trim();
  const ticker = row['ticker']?.trim();
  const startAtStr = row['start_at']?.trim();

  if (!id) {
    errors.push(`price_move row ${index + 1}: missing id`);
    return null;
  }
  if (!ticker) {
    errors.push(`price_move row ${index + 1}: missing ticker`);
    return null;
  }
  const startAt = parseDate(startAtStr);
  if (!startAt) {
    errors.push(`price_move row ${index + 1}: invalid or missing start_at`);
    return null;
  }

  let startVariance: number | null = null;
  try {
    startVariance = parseVarianceSeconds(row['start_variance']);
  } catch (err) {
    errors.push(`price_move row ${index + 1}: ${(err as Error).message}`);
  }

  let endVariance: number | null = null;
  try {
    endVariance = parseVarianceSeconds(row['end_variance']);
  } catch (err) {
    errors.push(`price_move row ${index + 1}: ${(err as Error).message}`);
  }

  return {
    id,
    ticker,
    start_at: startAt,
    start_variance: startVariance,
    end_at: parseDate(row['end_at']),
    end_variance: endVariance,
    price_before: parseNumber(row['price_before']),
    price_after: parseNumber(row['price_after']),
    pct_move: parseNumber(row['pct_move']),
  };
}

function parseEventGroup(row: Record<string, string>, index: number, errors: string[]): EventGroup | null {
  const id = row['id']?.trim();
  const shortText = row['short_text']?.trim();

  if (!id) {
    errors.push(`event_groups row ${index + 1}: missing id`);
    return null;
  }
  if (!shortText) {
    errors.push(`event_groups row ${index + 1}: missing short_text`);
    return null;
  }

  return {
    id,
    short_text: shortText,
    long_text: row['long_text']?.trim() || null,
    group_type: row['group_type']?.trim() || null,
    start_at: parseDate(row['start_at']),
    end_at: parseDate(row['end_at']),
  };
}

function parseActor(row: Record<string, string>, index: number, errors: string[]): Actor | null {
  const id = row['id']?.trim();
  const name = row['name']?.trim();
  const entityType = row['entity_type']?.trim() as Actor['entity_type'];

  if (!id) {
    errors.push(`actors row ${index + 1}: missing id`);
    return null;
  }
  if (!name) {
    errors.push(`actors row ${index + 1}: missing name`);
    return null;
  }
  if (!entityType || !['person', 'organisation', 'regulator', 'verifier'].includes(entityType)) {
    errors.push(`actors row ${index + 1}: invalid entity_type (must be person/organisation/regulator/verifier)`);
    return null;
  }

  const credibility = row['credibility']?.trim() as Actor['credibility'];

  return {
    id,
    name,
    entity_type: entityType,
    credibility: credibility || null,
    bio: row['bio']?.trim() || null,
  };
}

function parseLink(row: Record<string, string>, index: number, errors: string[]): Link | null {
  const id = row['id']?.trim();
  const fromId = row['from_id']?.trim();
  const fromType = row['from_type']?.trim() as Link['from_type'];
  const toId = row['to_id']?.trim();
  const toType = row['to_type']?.trim() as Link['to_type'];
  const type = row['type']?.trim() as Link['type'];

  if (!id) {
    errors.push(`links row ${index + 1}: missing id`);
    return null;
  }
  if (!fromId) {
    errors.push(`links row ${index + 1}: missing from_id`);
    return null;
  }
  if (!fromType || !['mover', 'price_move', 'event_group', 'actor'].includes(fromType)) {
    errors.push(`links row ${index + 1}: invalid from_type`);
    return null;
  }
  if (!toId) {
    errors.push(`links row ${index + 1}: missing to_id`);
    return null;
  }
  if (!toType || !['mover', 'price_move', 'event_group', 'actor'].includes(toType)) {
    errors.push(`links row ${index + 1}: invalid to_type`);
    return null;
  }
  if (!type) {
    errors.push(`links row ${index + 1}: missing type`);
    return null;
  }

  const skew = row['skew']?.trim() as Link['skew'];
  const confidence = parseInteger(row['confidence']);

  return {
    id,
    from_id: fromId,
    from_type: fromType,
    to_id: toId,
    to_type: toType,
    type,
    skew: skew || null,
    confidence: confidence !== null && confidence >= 0 && confidence <= 100 ? confidence : null,
    created_by: row['created_by']?.trim() || null,
  };
}

function parseSource(row: Record<string, string>, index: number, errors: string[]): Source | null {
  const id = row['id']?.trim();
  const targetId = row['target_id']?.trim();
  const targetType = row['target_type']?.trim() as Source['target_type'];
  const url = row['url']?.trim();

  if (!id) {
    errors.push(`sources row ${index + 1}: missing id`);
    return null;
  }
  if (!targetId) {
    errors.push(`sources row ${index + 1}: missing target_id`);
    return null;
  }
  if (!targetType || !['mover', 'verified'].includes(targetType)) {
    errors.push(`sources row ${index + 1}: invalid target_type (must be mover/verified)`);
    return null;
  }
  if (!url) {
    errors.push(`sources row ${index + 1}: missing url`);
    return null;
  }

  const sourceType = row['source_type']?.trim() as Source['source_type'];

  return {
    id,
    target_id: targetId,
    target_type: targetType,
    url,
    source_type: sourceType || null,
    title: row['title']?.trim() || null,
    published_at: parseDate(row['published_at']),
  };
}

export interface ParsedV2Data {
  movers: Mover[];
  verified: Verified[];
  price_move: PriceMove[];
  event_groups: EventGroup[];
  actors: Actor[];
  links: Link[];
  sources: Source[];
}

export function parseV2Tabs(
  tabs: Record<V2TabName, string>
): { ok: true; data: ParsedV2Data; errors: string[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const data: ParsedV2Data = {
    movers: [],
    verified: [],
    price_move: [],
    event_groups: [],
    actors: [],
    links: [],
    sources: [],
  };

  const tabParsers: Record<V2TabName, (row: Record<string, string>, index: number, errors: string[]) => unknown> = {
    movers: parseMover,
    verified: parseVerified,
    price_move: parsePriceMove,
    event_groups: parseEventGroup,
    actors: parseActor,
    links: parseLink,
    sources: parseSource,
  };

  for (const tabName of V2_TAB_NAMES) {
    const csv = tabs[tabName];
    if (!csv || !csv.trim()) {
      continue;
    }

    const rows = parseCsvRows(csv);
    const parser = tabParsers[tabName];
    const targetArray = data[tabName] as unknown[];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;

      const privacyError = checkRowPrivacy(row, tabName, i);
      if (privacyError) {
        errors.push(privacyError);
        continue;
      }

      const parsed = parser(row, i, errors);
      if (parsed) {
        targetArray.push(parsed);
      }
    }
  }

  if (errors.some(e => e.includes('Privacy violation'))) {
    return { ok: false, errors };
  }

  return { ok: true, data, errors };
}

export function validateForeignKeys(data: ParsedV2Data): string[] {
  const errors: string[] = [];

  const moverIds = new Set(data.movers.map(m => m.id));
  const priceMoveIds = new Set(data.price_move.map(pm => pm.id));
  const eventGroupIds = new Set(data.event_groups.map(eg => eg.id));
  const actorIds = new Set(data.actors.map(a => a.id));

  for (const v of data.verified) {
    if (!moverIds.has(v.id_mover)) {
      errors.push(`verified: id_mover "${v.id_mover}" does not exist in movers`);
    }
  }

  for (const link of data.links) {
    const fromValid = (
      (link.from_type === 'mover' && moverIds.has(link.from_id)) ||
      (link.from_type === 'price_move' && priceMoveIds.has(link.from_id)) ||
      (link.from_type === 'event_group' && eventGroupIds.has(link.from_id)) ||
      (link.from_type === 'actor' && actorIds.has(link.from_id))
    );
    if (!fromValid) {
      errors.push(`links: from_id "${link.from_id}" (type: ${link.from_type}) does not exist`);
    }

    const toValid = (
      (link.to_type === 'mover' && moverIds.has(link.to_id)) ||
      (link.to_type === 'price_move' && priceMoveIds.has(link.to_id)) ||
      (link.to_type === 'event_group' && eventGroupIds.has(link.to_id)) ||
      (link.to_type === 'actor' && actorIds.has(link.to_id))
    );
    if (!toValid) {
      errors.push(`links: to_id "${link.to_id}" (type: ${link.to_type}) does not exist`);
    }
  }

  for (const source of data.sources) {
    if (source.target_type === 'mover' && !moverIds.has(source.target_id)) {
      errors.push(`sources: target_id "${source.target_id}" does not exist in movers`);
    }
  }

  return errors;
}

export interface ImportV2SheetOptions {
  tabs?: Partial<Record<V2TabName, string>>;
  sheetId?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
}

export async function importV2Sheet(
  store: DuckDbStore,
  options: ImportV2SheetOptions = {}
): Promise<V2ImportResult> {
  const startMs = Date.now();
  const counts: Record<V2TabName, number> = {
    movers: 0,
    verified: 0,
    price_move: 0,
    event_groups: 0,
    actors: 0,
    links: 0,
    sources: 0,
  };
  const dryRun = options.dryRun ?? false;

  if (!store.isConnected()) {
    const ready = await store.ready();
    if (!ready) {
      return {
        ok: false,
        dryRun,
        counts,
        errors: ['DuckDB store is not connected'],
        durationMs: Date.now() - startMs,
      };
    }
  }

  let tabs: Record<V2TabName, string>;

  if (options.tabs) {
    tabs = {} as Record<V2TabName, string>;
    for (const tabName of V2_TAB_NAMES) {
      tabs[tabName] = options.tabs[tabName] ?? '';
    }
  } else {
    const sheetId = options.sheetId ?? process.env.V2_SHEET_ID;
    if (!sheetId) {
      return {
        ok: false,
        dryRun,
        counts,
        errors: ['No sheetId provided and V2_SHEET_ID not set'],
        durationMs: Date.now() - startMs,
      };
    }

    const fetchResult = await fetchV2SheetTabs(sheetId, { fetchImpl: options.fetchImpl });
    if (!fetchResult.ok) {
      return {
        ok: false,
        dryRun,
        counts,
        errors: [fetchResult.error],
        durationMs: Date.now() - startMs,
      };
    }
    tabs = fetchResult.tabs;
  }

  const parseResult = parseV2Tabs(tabs);
  if (!parseResult.ok) {
    return {
      ok: false,
      dryRun,
      counts,
      errors: parseResult.errors,
      durationMs: Date.now() - startMs,
    };
  }

  const { data, errors: parseErrors } = parseResult;
  const fkErrors = validateForeignKeys(data);
  const allErrors = [...parseErrors, ...fkErrors];

  counts.movers = data.movers.length;
  counts.verified = data.verified.length;
  counts.price_move = data.price_move.length;
  counts.event_groups = data.event_groups.length;
  counts.actors = data.actors.length;
  counts.links = data.links.length;
  counts.sources = data.sources.length;

  if (fkErrors.length > 0 || parseErrors.length > 0) {
    return {
      ok: false,
      dryRun,
      counts,
      errors: allErrors,
      durationMs: Date.now() - startMs,
    };
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      counts,
      errors: allErrors,
      durationMs: Date.now() - startMs,
    };
  }

  try {
    await store.upsertMovers(data.movers);
    await store.insertVerified(data.verified);
    await store.upsertPriceMoves(data.price_move);
    await store.upsertEventGroups(data.event_groups);
    await store.upsertActors(data.actors);
    await store.upsertLinks(data.links);
    await store.upsertSources(data.sources);
  } catch (err) {
    return {
      ok: false,
      dryRun: false,
      counts,
      errors: [...allErrors, err instanceof Error ? err.message : String(err)],
      durationMs: Date.now() - startMs,
    };
  }

  return {
    ok: true,
    dryRun: false,
    counts,
    errors: allErrors,
    durationMs: Date.now() - startMs,
  };
}
