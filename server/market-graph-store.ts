import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import type {
  EntityKind,
  EntityRelation,
  EventStatus,
  MarketEventNode,
  MarketGraphDataset,
  MarketGraphEdge,
  PricePoint,
  RelationType,
} from '../src/types/market-graph.js';
import { normalizeSeverity } from '../src/types/market-graph.js';
import { formatSydneyClock } from '../src/lib/time-format.js';
import {
  ATTACHED_SPREADSHEET_PATH,
  buildSeedDataset,
  normalizeCategory,
  parseEventsSheetRows,
  parseSpreadsheetDateTime,
} from './seed-market-data.js';
import {
  fetchRealCoinbaseBtcHistory,
  mergeRealCandlesWithSheetPrices,
} from './btc-price-feed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(APP_ROOT, 'data');
export const GRAPH_DATA_FILE =
  process.env.MARKET_GRAPH_DATA_FILE?.trim() || path.join(DATA_DIR, 'market_graph.json');

export const CURRENT_SCHEMA_VERSION = 18;

type Listener = (dataset: MarketGraphDataset) => void;

const VALID_RELATIONS = new Set<RelationType>([
  'triggered',
  'amplified',
  'preceded',
  'mitigated',
  'occurred_on',
  'involves',
  'affiliated_with',
  'acquaintance_of',
  'competes_with',
  'collaborates_with',
  'in_response_to',
  'in_anticipation_of',
  'friend_of',
  'motivated_by',
  'other',
  'cites',
  'member_of',
  'triggered_by',
]);

const VALID_ENTITY_REL_TYPES = new Set<EntityRelation['type']>([
  'affiliated_with',
  'acquaintance_of',
  'competes_with',
  'collaborates_with',
  'in_response_to',
  'in_anticipation_of',
  'friend_of',
  'motivated_by',
  'other',
  'cites',
  'member_of',
  'triggered_by',
  'involves',
]);

function usableTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
}

function formatEasternClock(timestampMs: number): string {
  if (!usableTimestamp(timestampMs)) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(new Date(timestampMs));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('weekday')} ${pick('day')} ${pick('month')} ${pick('year')} ${pick('hour')}:${pick('minute')} ${pick('timeZoneName')}`;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[$,%\s,]/g, '').replace(/[−–]/g, '-');
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function clampSeverity(raw: unknown) {
  return normalizeSeverity(raw ?? 3);
}

const STORED_STATUSES = new Set<EventStatus>([
  'occurred',
  'scheduled',
  'watch',
  'estimated',
  'hypothesis',
  'confirmed',
  'refuted',
  'inconclusive',
  'pending',
  'unverified',
]);

function isStructuredEvent(value: unknown): value is MarketEventNode {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Partial<MarketEventNode>;
  return (
    typeof rec.id === 'string' &&
    rec.id.trim().length > 0 &&
    typeof rec.title === 'string' &&
    rec.title.trim().length > 0 &&
    typeof rec.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}/.test(rec.date) &&
    typeof rec.timestampMs === 'number' &&
    Number.isFinite(rec.timestampMs)
  );
}

function coerceStructuredEvent(raw: MarketEventNode): MarketEventNode {
  const title = raw.title.trim();
  const date = raw.date.slice(0, 10);
  const status = raw.status ?? 'occurred';
  const confidence = raw.confidence ?? 'reported';
  const impactDirection = raw.impactDirection ?? 'mixed';
  const addedBy = raw.addedBy ?? 'import';
  const legacy = raw as MarketEventNode & { whoBenefits?: string; isCommentary?: boolean };
  return {
    ...legacy,
    id: raw.id.trim(),
    kind: 'event',
    title,
    shortLabel: (raw.shortLabel || title).trim().slice(0, 42) || title.slice(0, 42),
    date,
    timestampMs: raw.timestampMs,
    displayTimeUtc: raw.displayTimeUtc || `${date} (UTC)`,
    displayTimeAedt: formatSydneyClock(raw.timestampMs),
    displayTimeEt: raw.displayTimeEt || formatEasternClock(raw.timestampMs),
    status: STORED_STATUSES.has(status) ? status : 'occurred',
    confidence:
      confidence === 'fact' || confidence === 'reported' || confidence === 'speculation'
        ? confidence
        : 'reported',
    category: normalizeCategory(String(raw.category ?? raw.rawCategory ?? 'macro-fed')),
    rawCategory: String(raw.rawCategory ?? raw.category ?? 'macro-fed'),
    impactDirection:
      impactDirection === 'negative' || impactDirection === 'positive' || impactDirection === 'mixed'
        ? impactDirection
        : 'mixed',
    severity: clampSeverity(raw.severity),
    btcPriceAtTime: toFiniteNumber(raw.btcPriceAtTime),
    btcMove1hPct: toFiniteNumber(raw.btcMove1hPct),
    btcMove24hPct: toFiniteNumber(raw.btcMove24hPct),
    actorRaw: (raw.actorRaw || 'Market').trim() || 'Market',
    summary: (raw.summary || title).trim() || title,
    whoBenefits: (legacy.whoBenefits || '').trim(),
    isCommentary: legacy.isCommentary === true,
    perceivedImpactPathway: (legacy.perceivedImpactPathway || '').trim(),
    actorSkews: Array.isArray(raw.actorSkews) ? raw.actorSkews : [],
    priceMoves: Array.isArray(raw.priceMoves) ? raw.priceMoves : [],
    entities: Array.isArray(raw.entities)
      ? raw.entities.map((entity) => String(entity).trim()).filter(Boolean).slice(0, 8)
      : [],
    sources: Array.isArray(raw.sources)
      ? raw.sources.filter((source) => source && typeof source.title === 'string' && source.title.trim()).slice(0, 6)
      : [],
    addedBy:
      addedBy === 'sheet' || addedBy === 'user' || addedBy === 'search' || addedBy === 'import'
        ? addedBy
        : 'import',
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
  };
}

function pricesFromEvents(events: readonly MarketEventNode[]): PricePoint[] {
  const prices: PricePoint[] = [];
  for (const event of events) {
    if (event.btcPriceAtTime !== null && event.btcPriceAtTime > 1000) {
      prices.push({
        date: event.date,
        timestampMs: event.timestampMs,
        btc: event.btcPriceAtTime,
        eventId: event.id,
        label: event.shortLabel,
      });
    }
  }
  return prices;
}

function structuredEdgesFrom(value: unknown): MarketGraphEdge[] {
  if (!Array.isArray(value)) return [];
  const edges: MarketGraphEdge[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<MarketGraphEdge>;
    const source = String(rec.source ?? '').trim();
    const target = String(rec.target ?? '').trim();
    if (!source || !target || source === target) continue;
    const type = VALID_RELATIONS.has(rec.type as RelationType) ? (rec.type as RelationType) : 'preceded';
    const strength = rec.strength === 1 || rec.strength === 2 || rec.strength === 3 ? rec.strength : 2;
    edges.push({
      id:
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `edge-imp-${slugify(source)}-${slugify(target)}-${type}`,
      source,
      target,
      type,
      label: String(rec.label ?? 'Imported link').trim() || 'Imported link',
      strength,
      notes: typeof rec.notes === 'string' && rec.notes.trim() ? rec.notes.trim() : undefined,
    });
  }
  return edges;
}

function structuredPricesFrom(value: unknown): PricePoint[] {
  if (!Array.isArray(value)) return [];
  const prices: PricePoint[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PricePoint>;
    const timestampMs = typeof rec.timestampMs === 'number' ? rec.timestampMs : Number.NaN;
    const btc = toFiniteNumber(rec.btc);
    if (!Number.isFinite(timestampMs) || btc === null || btc <= 1000) continue;
    prices.push({
      date: typeof rec.date === 'string' && rec.date ? rec.date.slice(0, 10) : new Date(timestampMs).toISOString().slice(0, 10),
      timestampMs,
      btc,
      eventId: typeof rec.eventId === 'string' ? rec.eventId : undefined,
      label: typeof rec.label === 'string' ? rec.label : undefined,
    });
  }
  return prices;
}

function structuredEntityRelationsFrom(value: unknown): EntityRelation[] {
  if (!Array.isArray(value)) return [];
  const relations: EntityRelation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<EntityRelation>;
    const sourceEntity = String(rec.sourceEntity ?? '').trim();
    const targetEntity = String(rec.targetEntity ?? '').trim();
    if (!sourceEntity || !targetEntity || sourceEntity.toLowerCase() === targetEntity.toLowerCase()) continue;
    const type = VALID_ENTITY_REL_TYPES.has(rec.type as EntityRelation['type'])
      ? (rec.type as EntityRelation['type'])
      : 'acquaintance_of';
    relations.push({
      id:
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `er-imp-${slugify(sourceEntity)}-${slugify(targetEntity)}-${type}`,
      sourceEntity,
      targetEntity,
      type,
      label: String(rec.label ?? 'Imported entity link').trim() || 'Imported entity link',
    });
  }
  return relations;
}

function sortDataset(dataset: MarketGraphDataset): MarketGraphDataset {
  const events = [...dataset.events].sort((a, b) => a.timestampMs - b.timestampMs);
  const prices = [...dataset.prices].sort((a, b) => a.timestampMs - b.timestampMs);
  const eventIds = new Set(events.map((e) => e.id));
  const edges = dataset.edges.filter((edge) => eventIds.has(edge.source) && eventIds.has(edge.target));
  return {
    ...dataset,
    events,
    prices,
    edges,
  };
}

class MarketGraphStore {
  private dataset: MarketGraphDataset;
  private listeners = new Set<Listener>();
  private watcher: fs.FSWatcher | null = null;
  private sourceWatcher: fs.FSWatcher | null = null;
  private writeLockUntil = 0;
  private watchDebounce: ReturnType<typeof setTimeout> | null = null;
  private feedTimer: ReturnType<typeof setInterval> | null = null;
  private btcPriceTimer: ReturnType<typeof setInterval> | null = null;
  private pricesFetchedAt: string | null = null;

  constructor() {
    this.dataset = this.loadFromDisk();
    if (process.env.NODE_ENV !== 'test') {
      this.startFileWatchers();
      this.scheduleFeedSync();
      void this.refreshCoinbasePrices();
      this.btcPriceTimer = setInterval(() => {
        void this.refreshCoinbasePrices();
      }, 30 * 60 * 1000);
      this.btcPriceTimer.unref();
    }
  }

  public async refreshCoinbasePrices(): Promise<number> {
    try {
      const { points, source } = await fetchRealCoinbaseBtcHistory();
      if (points.length < 20) return 0;
      this.pricesFetchedAt = new Date().toISOString();
      this.commit((current) => {
        const merged = mergeRealCandlesWithSheetPrices(points, current.prices);
        return {
          ...current,
          prices: merged,
          sync: {
            ...current.sync,
            lastSyncMessage: `${current.events.length} events · ${merged.length} real ${source} points`,
          },
        };
      });
      return this.dataset.prices.length;
    } catch {
      // Keep existing spreadsheet/cached prices if Coinbase API is temporarily unavailable
      return 0;
    }
  }

  private loadFromDisk(): MarketGraphDataset {
    try {
      fs.mkdirSync(path.dirname(GRAPH_DATA_FILE), { recursive: true });
      if (fs.existsSync(GRAPH_DATA_FILE)) {
        const raw = fs.readFileSync(GRAPH_DATA_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<MarketGraphDataset>;
        // Automatically migrate old v1 placeholder seed to v2 real spreadsheet data
        if (
          typeof parsed.version === 'number' &&
          parsed.version >= CURRENT_SCHEMA_VERSION &&
          Array.isArray(parsed.events) &&
          parsed.events.length > 0 &&
          typeof parsed.events[0]?.timestampMs === 'number'
        ) {
          return sortDataset({
            version: parsed.version,
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
            events: parsed.events.filter(isStructuredEvent).map(coerceStructuredEvent),
            edges: Array.isArray(parsed.edges) ? parsed.edges : [],
            entityProfiles: Array.isArray(parsed.entityProfiles) ? parsed.entityProfiles : [],
            entityRelations: Array.isArray(parsed.entityRelations) ? parsed.entityRelations : [],
            prices: Array.isArray(parsed.prices) ? parsed.prices : [],
            sync: parsed.sync ?? {
              sourceName: 'Market Graph Store',
              feedUrl: null,
              autoRefreshMinutes: 60,
              lastSyncedAt: null,
              lastSyncStatus: 'idle',
            },
          });
        }
      }
    } catch {
      // Fall through to build directly from attached spreadsheet
    }
    const seed = sortDataset(buildSeedDataset());
    this.persistToDisk(seed);
    return seed;
  }

  private persistToDisk(next: MarketGraphDataset): void {
    try {
      fs.mkdirSync(path.dirname(GRAPH_DATA_FILE), { recursive: true });
      this.writeLockUntil = Date.now() + 500;
      fs.writeFileSync(GRAPH_DATA_FILE, JSON.stringify(next, null, 2), 'utf8');
    } catch (err) {
      console.error('[MarketGraphStore] Failed to persist market_graph.json:', err);
    }
  }

  private startFileWatchers(): void {
    try {
      if (fs.existsSync(GRAPH_DATA_FILE)) {
        this.watcher = fs.watch(GRAPH_DATA_FILE, () => {
          if (Date.now() < this.writeLockUntil) return;
          if (this.watchDebounce) clearTimeout(this.watchDebounce);
          this.watchDebounce = setTimeout(() => {
            try {
              const raw = fs.readFileSync(GRAPH_DATA_FILE, 'utf8');
              const parsed = JSON.parse(raw) as Partial<MarketGraphDataset>;
              if (Array.isArray(parsed.events) && Array.isArray(parsed.prices)) {
                this.dataset = sortDataset({
                  ...this.dataset,
                  ...parsed,
                  version: Math.max(CURRENT_SCHEMA_VERSION, (this.dataset.version || 2) + 1),
                  updatedAt: new Date().toISOString(),
                });
                this.broadcast();
              }
            } catch {
              // Ignore partial external writes
            }
          }, 250);
        });
      }

      if (fs.existsSync(ATTACHED_SPREADSHEET_PATH)) {
        this.sourceWatcher = fs.watch(ATTACHED_SPREADSHEET_PATH, () => {
          if (this.watchDebounce) clearTimeout(this.watchDebounce);
          this.watchDebounce = setTimeout(() => {
            const refreshed = sortDataset(buildSeedDataset());
            this.dataset = {
              ...refreshed,
              version: Math.max(CURRENT_SCHEMA_VERSION, this.dataset.version + 1),
              updatedAt: new Date().toISOString(),
            };
            this.persistToDisk(this.dataset);
            this.broadcast();
          }, 300);
        });
      }
    } catch {
      // fs.watch unavailable in restricted environments
    }
  }

  private scheduleFeedSync(): void {
    if (this.feedTimer) {
      clearInterval(this.feedTimer);
      this.feedTimer = null;
    }
    const { feedUrl, autoRefreshMinutes } = this.dataset.sync;
    if (!feedUrl || autoRefreshMinutes <= 0) return;
    const intervalMs = Math.max(5, Math.min(1440, autoRefreshMinutes)) * 60 * 1000;
    this.feedTimer = setInterval(() => {
      void this.syncFromFeedUrl(feedUrl);
    }, intervalMs);
    this.feedTimer.unref();
  }

  private broadcast(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.dataset);
      } catch {
        // Ignore individual listener errors
      }
    }
  }

  private commit(mutator: (current: MarketGraphDataset) => MarketGraphDataset): MarketGraphDataset {
    const next = sortDataset({
      ...mutator(this.dataset),
      version: Math.max(CURRENT_SCHEMA_VERSION, this.dataset.version + 1),
      updatedAt: new Date().toISOString(),
    });
    this.dataset = next;
    this.persistToDisk(next);
    this.broadcast();
    return next;
  }

  public getDataset(): MarketGraphDataset {
    return this.dataset;
  }

  /** ISO time of the latest successful Coinbase price refresh, or null before the first one. */
  public getPricesFetchedAt(): string | null {
    return this.pricesFetchedAt;
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public addEvent(
    input: Partial<MarketEventNode> & { title: string; date: string },
    newEdges: Array<{
      targetEventId: string;
      direction: 'outgoing' | 'incoming';
      type: RelationType;
      label: string;
      strength?: 1 | 2 | 3;
    }> = []
  ): { event: MarketEventNode; dataset: MarketGraphDataset } {
    const parsed = parseSpreadsheetDateTime(input.date) ?? {
      date: new Date().toISOString().slice(0, 10),
      timestampMs: Date.now(),
    };
    const id =
      input.id && input.id.trim()
        ? input.id.trim()
        : `evt-${parsed.date.replace(/-/g, '')}-${slugify(input.title)}-${Date.now().toString(36).slice(-3)}`;

    const severity = normalizeSeverity(input.severity ?? 'medium');
    const btcPriceAtTime = toFiniteNumber(input.btcPriceAtTime);
    const btcMove1hPct = toFiniteNumber(input.btcMove1hPct);
    const btcMove24hPct = toFiniteNumber(input.btcMove24hPct);
    const timestampMs = usableTimestamp(input.timestampMs) ? input.timestampMs : parsed.timestampMs;

    const event: MarketEventNode = {
      id,
      kind: 'event',
      title: input.title.trim(),
      shortLabel: (input.shortLabel || input.title).trim().slice(0, 42),
      date: parsed.date,
      timestampMs,
      displayTimeUtc: input.displayTimeUtc || `${parsed.date} (UTC)`,
      displayTimeAedt: formatSydneyClock(timestampMs),
      displayTimeEt: input.displayTimeEt || formatEasternClock(timestampMs),
      status: input.status ?? 'occurred',
      confidence: input.confidence ?? 'reported',
      category: normalizeCategory(String(input.category ?? 'macro-fed')),
      rawCategory: String(input.rawCategory ?? input.category ?? 'macro-fed'),
      impactDirection:
        input.impactDirection ??
        (btcMove24hPct === null || btcMove24hPct === 0 ? 'mixed' : btcMove24hPct < 0 ? 'negative' : 'positive'),
      severity,
      btcPriceAtTime,
      btcMove1hPct,
      btcMove24hPct,
      actorRaw: (input.actorRaw || (Array.isArray(input.entities) ? input.entities.join(', ') : '') || 'Market').trim(),
      summary: (input.summary || '').trim() || input.title.trim(),
      whoBenefits: (input.whoBenefits || '').trim(),
      isCommentary: input.isCommentary === true,
      perceivedImpactPathway: (input.perceivedImpactPathway || '').trim(),
      actorSkews: [],
      priceMoves: [],
      entities: Array.isArray(input.entities)
        ? input.entities.map((e) => String(e).trim()).filter(Boolean)
        : [],
      sources: Array.isArray(input.sources) ? input.sources.filter((s) => s && s.title) : [],
      addedBy: input.addedBy ?? 'user',
      createdAt: new Date().toISOString(),
    };

    const dataset = this.commit((current) => {
      const existingIdx = current.events.findIndex((e) => e.id === event.id);
      const events =
        existingIdx >= 0
          ? current.events.map((e, idx) => (idx === existingIdx ? event : e))
          : [...current.events, event];

      const prices = current.prices.filter((point) => point.eventId !== event.id);
      if (event.btcPriceAtTime !== null && event.btcPriceAtTime > 1000) {
        prices.push({
          date: event.date,
          timestampMs: event.timestampMs,
          btc: event.btcPriceAtTime,
          eventId: event.id,
          label: event.shortLabel,
        });
      }

      const edges = [...current.edges];
      for (const link of newEdges) {
        if (!link.targetEventId) continue;
        const source = link.direction === 'outgoing' ? event.id : link.targetEventId;
        const target = link.direction === 'outgoing' ? link.targetEventId : event.id;
        if (source === target) continue;
        const relType = VALID_RELATIONS.has(link.type) ? link.type : 'preceded';
        if (!edges.some((ed) => ed.source === source && ed.target === target && ed.type === relType)) {
          edges.push({
            id: `edge-${slugify(source)}-${slugify(target)}-${Date.now().toString(36)}`,
            source,
            target,
            type: relType,
            label: link.label.trim() || 'Connected market sequence',
            strength: link.strength ?? 2,
          });
        }
      }

      return { ...current, events, edges, prices };
    });

    return { event, dataset };
  }

  public deleteEvent(eventId: string): MarketGraphDataset {
    return this.commit((current) => ({
      ...current,
      events: current.events.filter((e) => e.id !== eventId),
      edges: current.edges.filter((ed) => ed.source !== eventId && ed.target !== eventId),
      prices: current.prices.filter((p) => p.eventId !== eventId),
    }));
  }

  public addEdge(edgeInput: {
    source: string;
    target: string;
    type: RelationType;
    label: string;
    strength?: 1 | 2 | 3;
    notes?: string;
  }): MarketGraphDataset {
    if (!edgeInput.source || !edgeInput.target || edgeInput.source === edgeInput.target) {
      throw new Error('Edge requires two distinct event IDs.');
    }
    const knownIds = new Set(this.dataset.events.map((event) => event.id));
    if (!knownIds.has(edgeInput.source) || !knownIds.has(edgeInput.target)) {
      throw new Error('Edge endpoints must be existing event IDs.');
    }
    const relType = VALID_RELATIONS.has(edgeInput.type) ? edgeInput.type : 'preceded';
    return this.commit((current) => {
      if (current.edges.some((ed) => ed.source === edgeInput.source && ed.target === edgeInput.target && ed.type === relType)) {
        return current;
      }
      const newEdge: MarketGraphEdge = {
        id: `edge-${slugify(edgeInput.source)}-${slugify(edgeInput.target)}-${Date.now().toString(36)}`,
        source: edgeInput.source,
        target: edgeInput.target,
        type: relType,
        label: edgeInput.label.trim() || 'Causal market relationship',
        strength: edgeInput.strength ?? 2,
        notes: edgeInput.notes?.trim() || undefined,
      };
      return { ...current, edges: [...current.edges, newEdge] };
    });
  }

  public deleteEdge(edgeId: string): MarketGraphDataset {
    return this.commit((current) => ({
      ...current,
      edges: current.edges.filter((ed) => ed.id !== edgeId),
    }));
  }

  public addEntityRelation(input: {
    sourceEntity: string;
    targetEntity: string;
    sourceType?: EntityKind;
    targetType?: EntityKind;
    type: EntityRelation['type'];
    label: string;
  }): MarketGraphDataset {
    const src = input.sourceEntity.trim();
    const tgt = input.targetEntity.trim();
    if (!src || !tgt || src.toLowerCase() === tgt.toLowerCase()) {
      throw new Error('Two distinct entity names are required.');
    }
    const relType = VALID_ENTITY_REL_TYPES.has(input.type) ? input.type : 'acquaintance_of';

    return this.commit((current) => {
      const profiles = [...current.entityProfiles];
      const ensureProfile = (name: string, kind?: EntityKind) => {
        if (!profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
          profiles.push({ name, entityType: kind ?? 'organisation' });
        }
      };
      ensureProfile(src, input.sourceType);
      ensureProfile(tgt, input.targetType);

      const exists = current.entityRelations.some(
        (r) =>
          r.sourceEntity.toLowerCase() === src.toLowerCase() &&
          r.targetEntity.toLowerCase() === tgt.toLowerCase() &&
          r.type === relType
      );
      if (exists) return { ...current, entityProfiles: profiles };

      const newRel: EntityRelation = {
        id: `er-${slugify(src)}-${slugify(tgt)}-${Date.now().toString(36)}`,
        sourceEntity: src,
        targetEntity: tgt,
        type: relType,
        label: input.label.trim() || 'Connected network entity',
      };
      return {
        ...current,
        entityProfiles: profiles,
        entityRelations: [...current.entityRelations, newRel],
      };
    });
  }

  public deleteEntityRelation(relId: string): MarketGraphDataset {
    return this.commit((current) => ({
      ...current,
      entityRelations: current.entityRelations.filter((r) => r.id !== relId),
    }));
  }

  public resetToSeed(): MarketGraphDataset {
    const seed = sortDataset(buildSeedDataset());
    this.dataset = {
      ...seed,
      version: Math.max(CURRENT_SCHEMA_VERSION, this.dataset.version + 1),
      updatedAt: new Date().toISOString(),
    };
    this.persistToDisk(this.dataset);
    this.broadcast();
    return this.dataset;
  }

  public importFromBuffer(
    fileName: string,
    contentBase64OrText: string,
    isBase64: boolean,
    mode: 'merge' | 'replace' = 'merge'
  ): {
    addedEvents: number;
    addedPrices: number;
    addedEdges: number;
    addedEntityRelations: number;
    dataset: MarketGraphDataset;
  } {
    const lower = fileName.toLowerCase();
    let importedEvents: MarketEventNode[] = [];
    let importedPrices: PricePoint[] = [];
    let importedEdges: MarketGraphEdge[] = [];
    let importedEntityRelations: EntityRelation[] = [];

    if (lower.endsWith('.json')) {
      const text = isBase64
        ? Buffer.from(contentBase64OrText, 'base64').toString('utf8')
        : contentBase64OrText;
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        if (parsed.length > 0 && parsed.every(isStructuredEvent)) {
          importedEvents = parsed.map(coerceStructuredEvent);
          importedPrices = pricesFromEvents(importedEvents);
        } else {
          const res = parseEventsSheetRows(parsed as Record<string, unknown>[], 'import');
          importedEvents = res.events;
          importedPrices = res.prices;
        }
      } else if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        const structured = Array.isArray(record.events) ? record.events.filter(isStructuredEvent) : [];
        const sheetLike =
          Array.isArray(record.events) &&
          record.events.length > 0 &&
          structured.length !== record.events.length;
        if (Array.isArray(record.events) && record.events.length > 0 && !sheetLike) {
          importedEvents = structured.map(coerceStructuredEvent);
        } else if (Array.isArray(record.events)) {
          const res = parseEventsSheetRows(record.events as Record<string, unknown>[], 'import');
          importedEvents = res.events;
          importedPrices.push(...res.prices);
        }
        importedEdges.push(...structuredEdgesFrom(record.edges));
        const explicitPrices = structuredPricesFrom(record.prices);
        if (explicitPrices.length > 0) {
          importedPrices.push(...explicitPrices);
        } else if (importedEvents.length > 0 && importedPrices.length === 0) {
          importedPrices.push(...pricesFromEvents(importedEvents));
        }
        importedEntityRelations = structuredEntityRelationsFrom(record.entityRelations);
      }
    } else {
      const buf = isBase64
        ? Buffer.from(contentBase64OrText, 'base64')
        : Buffer.from(contentBase64OrText, 'utf8');
      const workbook = XLSX.read(buf, { type: 'buffer' });
      for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
          defval: '',
          raw: false,
        });
        if (rows.length === 0) continue;

        const keys = Object.keys(rows[0]!).map((k) => k.toLowerCase().trim());
        const isEntitySheet =
          keys.some((k) => k.includes('organisation') || k.includes('organization') || k.includes('acquaintance') || k.includes('player') || k.includes('entity')) &&
          !keys.some((k) => k === 'event' || k.includes('date/time'));
        const isEdgeSheet =
          keys.some((k) => k === 'source' || k === 'from') &&
          keys.some((k) => k === 'target' || k === 'to');

        if (isEntitySheet) {
          for (const r of rows) {
            const name = String(r['Name'] ?? r['Player'] ?? r['Entity'] ?? r['Actor'] ?? '').trim();
            const org = String(r['Organisation'] ?? r['Organization'] ?? r['Org'] ?? r['Affiliation'] ?? '').trim();
            const acq = String(r['Acquaintances'] ?? r['Connected To'] ?? r['Links'] ?? '').trim();
            const role = String(r['Role'] ?? r['Notes'] ?? r['Description'] ?? '').trim();
            if (name && org && name.toLowerCase() !== org.toLowerCase()) {
              importedEntityRelations.push({
                id: `er-imp-${slugify(name)}-${slugify(org)}`,
                sourceEntity: name,
                targetEntity: org,
                type: 'affiliated_with',
                label: role || `Affiliated with ${org}`,
              });
            }
            if (name && acq) {
              for (const other of acq.split(/[,;|]/).map((s) => s.trim()).filter(Boolean)) {
                importedEntityRelations.push({
                  id: `er-acq-${slugify(name)}-${slugify(other)}`,
                  sourceEntity: name,
                  targetEntity: other,
                  type: 'acquaintance_of',
                  label: role || 'Connected in players sheet',
                });
              }
            }
          }
        } else if (isEdgeSheet) {
          for (const r of rows) {
            const source = String(r['source'] ?? r['Source'] ?? r['from'] ?? r['From'] ?? '').trim();
            const target = String(r['target'] ?? r['Target'] ?? r['to'] ?? r['To'] ?? '').trim();
            if (!source || !target) continue;
            importedEdges.push({
              id: `edge-imp-${slugify(source)}-${slugify(target)}`,
              source,
              target,
              type: 'preceded',
              label: String(r['label'] ?? r['Label'] ?? r['Notes'] ?? 'Imported link').trim(),
              strength: 2,
            });
          }
        } else {
          const parsed = parseEventsSheetRows(rows, 'import');
          importedEvents.push(...parsed.events);
          importedPrices.push(...parsed.prices);
        }
      }
    }

    const endpointIds = new Set<string>();
    {
      const baseEvents = mode === 'replace' ? [] : this.dataset.events;
      const eventMap = new Map<string, MarketEventNode>();
      for (const event of baseEvents) eventMap.set(`${event.date}|${event.shortLabel.toLowerCase()}`, event);
      for (const event of importedEvents) eventMap.set(`${event.date}|${event.shortLabel.toLowerCase()}`, event);
      for (const event of eventMap.values()) endpointIds.add(event.id);
    }
    importedEdges = importedEdges.filter((edge) => endpointIds.has(edge.source) && endpointIds.has(edge.target));

    const dataset = this.commit((current) => {
      const baseEvents = mode === 'replace' ? [] : current.events;
      const basePrices = mode === 'replace' ? [] : current.prices;
      const baseEdges = mode === 'replace' ? [] : current.edges;
      const baseEntRels = mode === 'replace' ? [] : current.entityRelations;

      const eventMap = new Map<string, MarketEventNode>();
      for (const e of baseEvents) eventMap.set(`${e.date}|${e.shortLabel.toLowerCase()}`, e);
      for (const e of importedEvents) eventMap.set(`${e.date}|${e.shortLabel.toLowerCase()}`, e);

      const priceMap = new Map<number, PricePoint>();
      for (const p of basePrices) priceMap.set(p.timestampMs, p);
      for (const p of importedPrices) priceMap.set(p.timestampMs, p);

      const edgeMap = new Map<string, MarketGraphEdge>();
      for (const ed of baseEdges) edgeMap.set(`${ed.source}->${ed.target}:${ed.type}`, ed);
      for (const ed of importedEdges) edgeMap.set(`${ed.source}->${ed.target}:${ed.type}`, ed);

      const entRelKey = (relation: EntityRelation) =>
        `${relation.sourceEntity.toLowerCase()}->${relation.targetEntity.toLowerCase()}:${relation.type}`;
      const entRelMap = new Map<string, EntityRelation>();
      for (const r of baseEntRels) entRelMap.set(entRelKey(r), r);
      for (const r of importedEntityRelations) entRelMap.set(entRelKey(r), r);

      return {
        ...current,
        events: Array.from(eventMap.values()),
        prices: Array.from(priceMap.values()),
        edges: Array.from(edgeMap.values()),
        entityRelations: Array.from(entRelMap.values()),
        sync: {
          ...current.sync,
          sourceName: fileName,
          lastSyncedAt: new Date().toISOString(),
          lastSyncStatus: 'ok',
          lastSyncMessage: `Imported ${fileName}`,
        },
      };
    });

    return {
      addedEvents: importedEvents.length,
      addedPrices: importedPrices.length,
      addedEdges: importedEdges.length,
      addedEntityRelations: importedEntityRelations.length,
      dataset,
    };
  }

  public configureFeed(feedUrl: string | null, autoRefreshMinutes: number): MarketGraphDataset {
    const cleanUrl = feedUrl?.trim() || null;
    if (cleanUrl) {
      let parsed: URL;
      try {
        parsed = new URL(cleanUrl);
      } catch {
        throw new Error('Please provide a valid https:// feed URL.');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Feed URL must use http:// or https://.');
      }
    }

    const safeMinutes = Number.isFinite(autoRefreshMinutes)
      ? Math.max(0, Math.min(1440, Math.round(autoRefreshMinutes)))
      : 60;

    this.commit((current) => ({
      ...current,
      sync: {
        ...current.sync,
        feedUrl: cleanUrl,
        autoRefreshMinutes: safeMinutes,
      },
    }));
    this.scheduleFeedSync();
    return this.dataset;
  }

  public async syncNow(): Promise<{
    dataset: MarketGraphDataset;
    synced: boolean;
    message: string;
  }> {
    const feedUrl = this.dataset.sync.feedUrl?.trim() || null;
    if (!feedUrl) {
      throw new Error('No feed URL configured. Save a feed URL first.');
    }
    const result = await this.syncFromFeedUrl(feedUrl);
    return { dataset: this.dataset, synced: result.ok, message: result.message };
  }

  public async configureAndSyncFeed(
    feedUrl: string | null,
    autoRefreshMinutes: number
  ): Promise<{ dataset: MarketGraphDataset; synced: boolean; message: string }> {
    this.configureFeed(feedUrl, autoRefreshMinutes);
    const cleanUrl = this.dataset.sync.feedUrl;
    if (cleanUrl) {
      const result = await this.syncFromFeedUrl(cleanUrl);
      return { dataset: this.dataset, synced: result.ok, message: result.message };
    }
    return { dataset: this.dataset, synced: false, message: 'Auto-sync feed cleared.' };
  }

  public async syncFromFeedUrl(url: string): Promise<{ ok: boolean; message: string }> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!resp.ok) throw new Error(`Feed responded with HTTP ${resp.status}`);
      const contentType = resp.headers.get('content-type') || '';
      const text = await resp.text();
      const fileName = contentType.includes('json') || url.toLowerCase().includes('.json') ? 'feed.json' : 'feed.csv';
      const result = this.importFromBuffer(fileName, text, false, 'merge');
      const msg = `Synced ${result.addedEvents} events, ${result.addedPrices} price points`;
      this.commit((current) => ({
        ...current,
        sync: {
          ...current.sync,
          lastSyncedAt: new Date().toISOString(),
          lastSyncStatus: 'ok',
          lastSyncMessage: msg,
        },
      }));
      return { ok: true, message: msg };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Feed sync failed';
      this.commit((current) => ({
        ...current,
        sync: {
          ...current.sync,
          lastSyncedAt: new Date().toISOString(),
          lastSyncStatus: 'error',
          lastSyncMessage: message,
        },
      }));
      return { ok: false, message };
    }
  }
}

export const marketGraphStore = new MarketGraphStore();

