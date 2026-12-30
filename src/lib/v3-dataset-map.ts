/**
 * Pure map from live v3 rows onto the MarketGraphDataset the timeline reads.
 * No I/O. Callers load public rows and price bars, then pass them in.
 */

import type {
  EntityKind,
  EntityProfile,
  EntityRelation,
  EventActorSkew,
  EventGroupMembership,
  EventPriceMove,
  EventSeverity,
  EventStatus,
  EventVerificationCheck,
  MarketEventNode,
  MarketGraphDataset,
  MarketGraphEdge,
  PricePoint,
  RelationType,
} from '../types/market-graph.js';
import { formatEasternClock, formatSydneyClock } from './time-format.js';
import { compareVerificationLatest } from './verification-order.js';
import { truncateMoverText } from './mover-text.js';
import { isPrivateDisplayName, redactPublicEmails } from './public-email.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const IMPACTS = new Set<EventSeverity>(['high', 'medium', 'low', 'unknown']);
const CONCLUSIONS = new Set<EventStatus>(['confirmed', 'refuted', 'inconclusive', 'pending']);

export interface V3MapMover {
  id: string;
  start_at: Date | string | number;
  end_at?: Date | string | number | null;
  short_text: string;
  long_text: string;
  type: string;
  potential_impact?: string | null;
  perceived_impact_pathway?: string | null;
  who_benefits?: string | null;
  is_commentary?: boolean | null;
  is_forecast?: boolean | null;
  created_at?: Date | string | number | null;
  created_by_name?: string | null;
  staging?: string | null;
  staging_note?: string | null;
  submitter_email?: string | null;
}

export interface V3MapPriceMove {
  id: string;
  ticker: string;
  price_delta_pct?: number | null;
  bounce_back?: string | null;
  staging?: string | null;
  staging_note?: string | null;
}

export interface V3MapEdge {
  id: string;
  from_id: string;
  from_type: string;
  to_id: string;
  to_type: string;
  type: string;
  skew?: string | null;
  context_title?: string | null;
  staging?: string | null;
}

export interface V3MapActor {
  id: string;
  name: string | null;
  entity_type: string;
  staging?: string | null;
}

export interface V3MapSource {
  id: string;
  url: string;
  title?: string | null;
  publisher?: string | null;
  staging?: string | null;
}

export interface V3MapVerified {
  id: string;
  id_mover: string;
  conclusion: string;
  confidence?: number | null;
  verified_at: Date | string | number;
  verified_by_name?: string | null;
  short_text?: string | null;
  long_text?: string | null;
  staging?: string | null;
}

export interface V3MapEventGroup {
  id: string;
  short_text: string;
  start_at?: Date | string | number | null;
  end_at?: Date | string | number | null;
  staging?: string | null;
}

export interface V3MapPriceBar {
  tsMs: number;
  close: number;
}

export interface V3DatasetInput {
  movers: readonly V3MapMover[];
  priceMoves: readonly V3MapPriceMove[];
  edges: readonly V3MapEdge[];
  actors: readonly V3MapActor[];
  sources: readonly V3MapSource[];
  verified: readonly V3MapVerified[];
  eventGroups: readonly V3MapEventGroup[];
  priceBars: readonly V3MapPriceBar[];
  nowMs: number;
}

function isLive(staging: string | null | undefined): boolean {
  return staging === null || staging === undefined || staging === '';
}

function toMs(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Neutral label when a public actor name is missing. Never an id or email. */
export const UNKNOWN_DISPLAY_NAME = 'Unknown';

/** Public display name, or null when the name is missing, staged, or looks like an email. */
export function publicActorName(name: string | null | undefined): string | null {
  if (name === null || name === undefined) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (isPrivateDisplayName(trimmed)) return null;
  return trimmed;
}

/** Display name for the UI. Null, blank, staged, and email-like names become `Unknown`. */
export function displayActorName(name: string | null | undefined): string {
  return publicActorName(name) ?? UNKNOWN_DISPLAY_NAME;
}

function utcIso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function confidenceOf(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 100) return null;
  return raw;
}

/**
 * `db/schema-v3.sql` makes `verified.confidence` NOT NULL and CHECK 0–100, so a
 * row read from DuckDB cannot fail this check. The mapper still drops a missing
 * or out-of-range value from any other caller, so a bad row cannot become a
 * public check or set the event status.
 */

/** Live checks for one mover, newest first. Invalid times and unknown conclusions are dropped. */
export function verificationChecksForMover(
  moverId: string,
  verified: readonly V3MapVerified[]
): EventVerificationCheck[] {
  const checks: EventVerificationCheck[] = [];
  for (const row of verified) {
    if (!isLive(row.staging) || row.id_mover !== moverId) continue;
    const ms = toMs(row.verified_at);
    if (ms === null) continue;
    if (!CONCLUSIONS.has(row.conclusion as EventStatus)) continue;
    const confidence = confidenceOf(row.confidence);
    if (confidence === null) continue;
    checks.push({
      id: row.id,
      verifierName: displayActorName(row.verified_by_name),
      conclusion: row.conclusion as EventStatus,
      confidence,
      verifiedAt: utcIso(ms),
      verifiedAtMs: ms,
      displayTimeEt: formatEasternClock(ms),
      shortText: redactPublicEmails((row.short_text ?? '').trim()),
    });
  }
  checks.sort(compareVerificationLatest);
  return checks;
}

function severityOf(raw: string | null | undefined): EventSeverity {
  if (raw && IMPACTS.has(raw as EventSeverity)) return raw as EventSeverity;
  return 'unknown';
}

function statusOf(moverId: string, verified: readonly V3MapVerified[]): EventStatus {
  return verificationChecksForMover(moverId, verified)[0]?.conclusion ?? 'unverified';
}

/** Shown when a past forecast has no live verified row. */
export const OUTCOME_PENDING_TEXT = 'Outcome pending';

/**
 * #139: show the Expected label only while a forecast start is still ahead of now.
 * Past forecasts keep the verified outcome or Outcome pending, with no badge.
 */
export function showsExpectedBadge(
  isForecast: boolean | undefined,
  startMs: number,
  nowMs: number
): boolean {
  return isForecast === true && Number.isFinite(startMs) && startMs > nowMs;
}

/**
 * Display copy for a mover. Non-forecast rows keep movers text verbatim.
 * A future forecast keeps movers text. A past forecast uses the latest live
 * verified short/long text when a check exists, otherwise Outcome pending.
 */
export function forecastDisplayCopy(input: {
  isForecast: boolean;
  startMs: number;
  nowMs: number;
  moverShort: string;
  moverLong: string;
  verifiedShort?: string | null;
  verifiedLong?: string | null;
  hasVerified: boolean;
}): { title: string; summary: string } {
  if (!input.isForecast) {
    return { title: input.moverShort, summary: input.moverLong };
  }
  if (input.startMs > input.nowMs) {
    return { title: input.moverShort, summary: input.moverLong };
  }
  if (input.hasVerified) {
    const short = (input.verifiedShort ?? '').trim();
    const long = (input.verifiedLong ?? '').trim();
    return {
      title: short || long || input.moverShort,
      summary: long || short || input.moverLong,
    };
  }
  return { title: OUTCOME_PENDING_TEXT, summary: OUTCOME_PENDING_TEXT };
}

/** Per-citation label: this event's source-row title, else the URL-shared source title. */
export function citationSourceLabel(
  contextTitle: string | null | undefined,
  source: Pick<V3MapSource, 'title' | 'publisher' | 'url'>
): string {
  const own = (contextTitle ?? '').trim();
  if (own) return own;
  return (source.title || source.publisher || source.url).trim();
}

function latestLiveVerified(
  moverId: string,
  verified: readonly V3MapVerified[]
): V3MapVerified | null {
  const live = verified.filter((row) => isLive(row.staging) && row.id_mover === moverId);
  if (live.length === 0) return null;
  live.sort((a, b) => {
    const aMs = toMs(a.verified_at) ?? 0;
    const bMs = toMs(b.verified_at) ?? 0;
    return compareVerificationLatest(
      { id: a.id, verifiedAtMs: aMs },
      { id: b.id, verifiedAtMs: bMs }
    );
  });
  return live[0] ?? null;
}

function sortedBars(bars: readonly V3MapPriceBar[]): V3MapPriceBar[] {
  return bars
    .filter((bar) => Number.isFinite(bar.tsMs) && Number.isFinite(bar.close) && bar.close > 0)
    .slice()
    .sort((a, b) => a.tsMs - b.tsMs);
}

function barAtOrBefore(bars: readonly V3MapPriceBar[], atMs: number): V3MapPriceBar | null {
  let found: V3MapPriceBar | null = null;
  for (const bar of bars) {
    if (bar.tsMs > atMs) break;
    found = bar;
  }
  return found;
}

/** Percent move from the bar at `atMs` to the bar at `atMs + horizon`. Null when either bar is missing. */
export function btcMoveFromBars(
  bars: readonly V3MapPriceBar[],
  atMs: number,
  horizonMs: number
): number | null {
  const ordered = sortedBars(bars);
  const start = barAtOrBefore(ordered, atMs);
  const end = barAtOrBefore(ordered, atMs + horizonMs);
  if (!start || !end || end.tsMs <= start.tsMs) return null;
  return ((end.close - start.close) / start.close) * 100;
}

function priceAt(bars: readonly V3MapPriceBar[], atMs: number): number | null {
  return barAtOrBefore(sortedBars(bars), atMs)?.close ?? null;
}

function entityKind(entityType: string): EntityKind {
  if (entityType === 'person' || entityType === 'regulator') return entityType;
  return 'organisation';
}

function actorIdOnMover(edge: V3MapEdge, moverId: string): string | null {
  if (edge.from_type === 'mover' && edge.from_id === moverId && edge.to_type === 'actor') return edge.to_id;
  if (edge.to_type === 'mover' && edge.to_id === moverId && edge.from_type === 'actor') return edge.from_id;
  return null;
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Map live v3 rows onto the dataset shape. Staged rows, dangling edges, and
 * price-move annotations never become timeline events. Missing bars stay null.
 */
export function mapV3ToDataset(input: V3DatasetInput): MarketGraphDataset {
  const movers = input.movers.filter((row) => isLive(row.staging));
  const priceMoves = input.priceMoves.filter((row) => isLive(row.staging));
  const actors = input.actors.filter((row) => isLive(row.staging));
  const sources = input.sources.filter((row) => isLive(row.staging));
  const groups = input.eventGroups.filter((row) => isLive(row.staging));
  const verified = input.verified.filter((row) => isLive(row.staging));

  const moverIds = new Set(movers.map((row) => row.id));
  const priceMoveById = new Map(priceMoves.map((row) => [row.id, row]));
  const actorById = new Map(actors.map((row) => [row.id, row]));
  const sourceById = new Map(sources.map((row) => [row.id, row]));
  const groupIds = new Set(groups.map((row) => row.id));

  const liveEnd = (type: string, id: string): boolean => {
    if (type === 'mover') return moverIds.has(id);
    if (type === 'price_move') return priceMoveById.has(id);
    if (type === 'actor') return actorById.has(id);
    if (type === 'source') return sourceById.has(id);
    if (type === 'event_group') return groupIds.has(id);
    return false;
  };

  const edges = input.edges.filter(
    (edge) => isLive(edge.staging) && liveEnd(edge.from_type, edge.from_id) && liveEnd(edge.to_type, edge.to_id)
  );

  const events: MarketEventNode[] = [];
  const prices: PricePoint[] = [];

  for (const mover of movers) {
    const timestampMs = toMs(mover.start_at);
    if (timestampMs === null) continue;
    const date = utcDate(timestampMs);
    const moverShort = redactPublicEmails(mover.short_text.trim());
    const moverLong = redactPublicEmails(mover.long_text.trim());
    const isForecast = mover.is_forecast === true;
    const latestVerified = latestLiveVerified(mover.id, verified);
    const display = forecastDisplayCopy({
      isForecast,
      startMs: timestampMs,
      nowMs: input.nowMs,
      moverShort: moverShort || truncateMoverText(moverLong) || mover.id,
      moverLong: moverLong || moverShort,
      verifiedShort: latestVerified?.short_text ? redactPublicEmails(latestVerified.short_text) : latestVerified?.short_text,
      verifiedLong: latestVerified?.long_text ? redactPublicEmails(latestVerified.long_text) : latestVerified?.long_text,
      hasVerified: latestVerified !== null,
    });
    const title = display.title;
    const longText = display.summary;
    const pathway = redactPublicEmails((mover.perceived_impact_pathway ?? '').trim());

    const linkedMoves: EventPriceMove[] = [];
    const skews: EventActorSkew[] = [];
    const entities: string[] = [];
    const sourceRefs: MarketEventNode['sources'] = [];
    for (const edge of edges) {
      if (edge.type === 'triggered_by' && edge.to_type === 'mover' && edge.to_id === mover.id) {
        const move = priceMoveById.get(edge.from_id);
        if (!move) continue;
        const pct = move.price_delta_pct;
        linkedMoves.push({
          id: move.id,
          ticker: move.ticker,
          priceDeltaPct: typeof pct === 'number' && Number.isFinite(pct) ? pct : null,
          bounceBack:
            move.bounce_back === 'yes' || move.bounce_back === 'partial' || move.bounce_back === 'no'
              ? move.bounce_back
              : null,
        });
      }
      const linkedActorId = actorIdOnMover(edge, mover.id);
      if (linkedActorId) {
        const actor = actorById.get(linkedActorId);
        const name = publicActorName(actor?.name ?? null);
        if (!name) continue;
        if (!entities.includes(name)) entities.push(name);
        if (edge.type === 'involves') {
          const skew = (edge.skew ?? '').trim();
          if (skew) skews.push({ name, skew });
        }
      }
      if (edge.type === 'cites' && edge.from_id === mover.id && edge.to_type === 'source') {
        const source = sourceById.get(edge.to_id);
        if (!source) continue;
        const label = redactPublicEmails(citationSourceLabel(edge.context_title, source));
        if (!label) continue;
        sourceRefs.push({ title: label, url: redactPublicEmails(source.url) });
      }
    }

    const inTheFuture = timestampMs > input.nowMs;
    const btcPriceAtTime = inTheFuture ? null : priceAt(input.priceBars, timestampMs);
    const verificationHistory = verificationChecksForMover(mover.id, verified);
    const event: MarketEventNode = {
      id: mover.id,
      kind: 'event',
      title,
      shortLabel: title.slice(0, 42),
      date,
      timestampMs,
      endTimestampMs: (() => {
        const endMs = toMs(mover.end_at);
        return endMs !== null && endMs > timestampMs ? endMs : null;
      })(),
      displayTimeUtc: new Date(timestampMs).toISOString().replace('.000Z', 'Z'),
      displayTimeAedt: formatSydneyClock(timestampMs),
      displayTimeEt: formatEasternClock(timestampMs),
      status: statusOf(mover.id, verified),
      confidence: 'reported',
      category: mover.type,
      rawCategory: mover.type,
      impactDirection: 'mixed',
      severity: severityOf(mover.potential_impact),
      btcPriceAtTime,
      btcMove1hPct: inTheFuture ? null : btcMoveFromBars(input.priceBars, timestampMs, HOUR_MS),
      btcMove24hPct: inTheFuture ? null : btcMoveFromBars(input.priceBars, timestampMs, DAY_MS),
      actorRaw: entities.join(', ') || 'Market',
      summary: longText || title,
      whoBenefits: redactPublicEmails((mover.who_benefits ?? '').trim()),
      isCommentary: mover.is_commentary === true,
      isForecast,
      perceivedImpactPathway: pathway,
      actorSkews: skews,
      priceMoves: linkedMoves,
      entities,
      sources: sourceRefs.slice(0, 6),
      addedBy: 'import',
      createdAt: new Date(toMs(mover.created_at) ?? timestampMs).toISOString(),
      createdByName: displayActorName(mover.created_by_name),
      latestVerification: verificationHistory[0] ?? null,
      verificationHistory,
    };
    events.push(event);
    if (btcPriceAtTime !== null) {
      prices.push({ date, timestampMs, btc: btcPriceAtTime, eventId: mover.id });
    }
  }

  events.sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id));

  const graphEdges: MarketGraphEdge[] = [];
  const entityRelations: EntityRelation[] = [];
  for (const edge of edges) {
    if (edge.from_type === 'mover' && edge.to_type === 'mover' && edge.from_id !== edge.to_id) {
      graphEdges.push({
        id: edge.id,
        source: edge.from_id,
        target: edge.to_id,
        type: edge.type as RelationType,
        label: edge.type,
        strength: 2,
      });
      continue;
    }
    if (edge.from_type !== 'actor' || edge.to_type !== 'actor') continue;
    const sourceEntity = publicActorName(actorById.get(edge.from_id)?.name ?? null);
    const targetEntity = publicActorName(actorById.get(edge.to_id)?.name ?? null);
    if (!sourceEntity || !targetEntity || sourceEntity.toLowerCase() === targetEntity.toLowerCase()) continue;
    entityRelations.push({
      id: edge.id,
      sourceEntity,
      targetEntity,
      type: edge.type as RelationType,
      label: edge.type,
    });
  }

  const entityProfiles: EntityProfile[] = [];
  for (const actor of actors) {
    const name = publicActorName(actor.name);
    if (!name) continue;
    entityProfiles.push({ name, entityType: entityKind(actor.entity_type) });
  }

  const eventGroups: EventGroupMembership[] = groups.map((group) => ({
    id: group.id,
    shortText: redactPublicEmails(group.short_text),
    memberIds: edges
      .filter((edge) => edge.type === 'member_of' && edge.to_id === group.id && edge.from_type === 'mover')
      .map((edge) => edge.from_id),
    startAtMs: toMs(group.start_at),
    endAtMs: toMs(group.end_at),
  }));

  return {
    version: 18,
    updatedAt: new Date(input.nowMs).toISOString(),
    events,
    edges: graphEdges,
    entityProfiles,
    entityRelations,
    prices,
    eventGroups,
    sync: {
      sourceName: 'v3',
      feedUrl: null,
      autoRefreshMinutes: 0,
      lastSyncedAt: new Date(input.nowMs).toISOString(),
      lastSyncStatus: 'ok',
    },
  };
}
