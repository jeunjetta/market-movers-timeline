/** Spreadsheet categories still used by the current JSON feed. v3 movers use `movers.type` as-is. */
export type MarketEventCategory =
  | 'macro-fed'
  | 'macro-europe'
  | 'market-liquidation'
  | 'etf-flows'
  | 'payments-rails'
  | 'policy-regulation'
  | 'security-regulation'
  | 'hack'
  | 'on-chain-whale'
  | 'corporate'
  | 'ipo'
  | 'stocks'
  | 'exchange-rules'
  | 'derivatives'
  | 'banking'
  | 'politics'
  | 'macro-geopolitics'
  | 'token-unlocks';

export type ImpactDirection = 'negative' | 'positive' | 'mixed';

export type EventStatus =
  | 'occurred'
  | 'scheduled'
  | 'watch'
  | 'estimated'
  | 'hypothesis'
  | 'confirmed'
  | 'refuted'
  | 'inconclusive'
  | 'pending'
  | 'unverified';

/** `movers.potential_impact`. Never derived from a price move. Unknown hides the badge. */
export type EventSeverity = 'high' | 'medium' | 'low' | 'unknown';

export type PriceMoveBounce = 'yes' | 'partial' | 'no';

export interface EventPriceMove {
  id: string;
  ticker: string;
  priceDeltaPct: number | null;
  bounceBack: PriceMoveBounce | null;
}

export interface EventActorSkew {
  name: string;
  skew: string;
}

export interface EventGroupMembership {
  id: string;
  shortText: string;
  memberIds: string[];
  /** UTC epoch ms from `event_groups.start_at`, when the public row has one. */
  startAtMs?: number | null;
  /** UTC epoch ms from `event_groups.end_at`, when the public row has one. */
  endAtMs?: number | null;
}

export type ConfidenceLevel = 'fact' | 'reported' | 'speculation';

export type EntityKind = 'organisation' | 'person' | 'regulator' | 'market_group';

export type RelationType =
  | 'triggered'
  | 'amplified'
  | 'preceded'
  | 'mitigated'
  | 'occurred_on'
  | 'involves'
  | 'affiliated_with'
  | 'acquaintance_of'
  | 'competes_with'
  | 'collaborates_with'
  | 'in_response_to'
  | 'in_anticipation_of'
  | 'friend_of'
  | 'motivated_by'
  | 'other'
  | 'cites'
  | 'member_of'
  | 'triggered_by'
  | 'contributes_to';

export type DisplayTimezone = 'UTC' | 'AEDT' | 'ET';

export interface EventSourceRef {
  title: string;
  url?: string;
}

/** One live fact-check. Times stay UTC on the dataset; the site formats US Eastern. */
export interface EventVerificationCheck {
  id: string;
  /** Public display name, or `Unknown` when the server returned null. Never an id or email. */
  verifierName: string;
  conclusion: EventStatus;
  confidence: number;
  /** UTC ISO timestamp from the API. */
  verifiedAt: string;
  verifiedAtMs: number;
  displayTimeEt: string;
  shortText: string;
}

export interface MarketEventNode {
  id: string;
  kind: 'event';
  title: string;
  shortLabel: string;
  date: string; // YYYY-MM-DD (UTC)
  timestampMs: number; // Exact UTC epoch ms for precise intraday ordering
  /** Optional range end (`movers.end_at`). Null or absent means a point event. */
  endTimestampMs?: number | null;
  displayTimeUtc: string;
  /** Omitted on the coarse summary payload. The full graph fills it in. */
  displayTimeAedt?: string;
  displayTimeEt: string;
  status: EventStatus;
  confidence: ConfidenceLevel;
  confidenceNote?: string;
  category: string;
  rawCategory: string;
  impactDirection: ImpactDirection;
  severity: EventSeverity;
  btcPriceAtTime: number | null;
  btcMove1hPct: number | null;
  btcMove24hPct: number | null;
  actorRaw: string;
  summary: string;
  /** `movers.who_benefits`. Empty when the source row has none. */
  whoBenefits: string;
  /** Marks opinion or commentary (`movers.is_commentary`). */
  isCommentary?: boolean;
  /** Marks a scheduled forecast (`movers.is_forecast`). The Expected badge shows only while `timestampMs` is still ahead of now. */
  isForecast?: boolean;
  /** `movers.perceived_impact_pathway`. Empty when the source row has none. */
  perceivedImpactPathway: string;
  /** Skew on live `involves` edges, shown with the pathway. */
  actorSkews: EventActorSkew[];
  /** Linked live `price_move` annotations. Not timeline events. */
  priceMoves: EventPriceMove[];
  entities: string[];
  sources: EventSourceRef[];
  addedBy: 'sheet' | 'user' | 'search' | 'import';
  /** Omitted on the coarse summary payload. The full graph fills it in. */
  createdAt?: string;
  /** v3 creator display name. Absent on the JSON feed. */
  createdByName?: string;
  /** Latest live verification, or null when the mover has none. Absent on the JSON feed. */
  latestVerification?: EventVerificationCheck | null;
  /** Full live verification history, newest first. Absent on the JSON feed. */
  verificationHistory?: EventVerificationCheck[];
}

export interface DateGraphNode {
  id: string; // e.g. "date:2026-12-03"
  kind: 'date';
  date: string; // YYYY-MM-DD
  label: string; // e.g. "Dec 3, 2026"
  eventCount: number;
}

export interface EntityGraphNode {
  id: string; // e.g. "entity:nvidia"
  kind: 'entity';
  name: string;
  entityType: EntityKind;
  role?: string;
  eventCount: number;
}

export type AnyGraphNode = MarketEventNode | DateGraphNode | EntityGraphNode;

export interface MarketGraphEdge {
  id: string;
  source: string;
  target: string;
  type: RelationType;
  label: string;
  strength: 1 | 2 | 3;
  notes?: string;
}

export interface EntityRelation {
  id: string;
  sourceEntity: string; // Entity display name
  targetEntity: string; // Entity display name
  type: RelationType;
  label: string;
}

export interface EntityProfile {
  name: string;
  entityType: EntityKind;
  role?: string;
}

export interface PricePoint {
  date: string; // YYYY-MM-DD
  timestampMs: number;
  btc: number;
  eventId?: string;
  label?: string;
}

export interface SyncConfig {
  sourceName: string;
  feedUrl: string | null;
  autoRefreshMinutes: number;
  lastSyncedAt: string | null;
  lastSyncStatus: 'idle' | 'ok' | 'error';
  lastSyncMessage?: string;
}

/** Freshness and build metadata the API attaches to dataset responses (never persisted to disk). */
export interface MarketGraphMeta {
  /** ISO timestamp of the latest event/dataset sync, import or edit. */
  eventsSyncedAt: string;
  /** ISO timestamp of the latest Coinbase price refresh, or null if none has completed yet. */
  pricesFetchedAt: string | null;
  /** Dataset schema version the server writes (CURRENT_SCHEMA_VERSION). */
  schemaVersion: number;
  /** v<package version>, plus +<short sha or revision> when the deploy exposes one. */
  buildVersion: string;
}

export interface MarketGraphDataset {
  version: number;
  updatedAt: string;
  /** Present on GET /api/market/graph and SSE payloads; absent on mutation responses. */
  meta?: MarketGraphMeta;
  events: MarketEventNode[];
  edges: MarketGraphEdge[];
  entityProfiles: EntityProfile[];
  entityRelations: EntityRelation[];
  prices: PricePoint[];
  sync: SyncConfig;
  /** v3 event groups. A grouping filter, not a category. */
  eventGroups?: EventGroupMembership[];
  /** `summary` is the coarse first-load slice; omitted or `full` is the complete public dataset. */
  detail?: 'summary' | 'full';
}

export interface DiscoveredLink {
  id: string;
  sourceEventId: string;
  targetEventId: string;
  suggestedType: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
  reason: string;
  confidence: 'high' | 'medium';
  dayGap: number;
  sharedEntities: string[];
}

export interface SearchEventCandidate {
  title: string;
  shortLabel: string;
  date: string;
  category: string;
  impactDirection: ImpactDirection;
  severity: EventSeverity;
  btcPriceAtTime: number | null;
  btcMove1hPct: number | null;
  btcMove24hPct: number | null;
  summary: string;
  perceivedImpactPathway: string;
  entities: string[];
  suggestedLinks: {
    targetEventId: string;
    targetTitle: string;
    direction: 'outgoing' | 'incoming';
    type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
    reason: string;
  }[];
}

export interface WebResearchResult {
  query: string;
  answer: string;
  sources: EventSourceRef[];
  candidates: SearchEventCandidate[];
  searchedAt: string;
}

export interface CategoryMeta {
  key: MarketEventCategory;
  label: string;
  shortLabel: string;
  group: 'macro' | 'markets' | 'rails' | 'tech' | 'risk';
  color: string;
  softBg: string;
}

// Category colours stay on the data palette and are lightened for the dark chrome.
export const CATEGORY_META: Record<MarketEventCategory, CategoryMeta> = {
  'macro-fed': {
    key: 'macro-fed',
    label: 'Macro & Fed',
    shortLabel: 'Macro Fed',
    group: 'macro',
    color: '#93C5FD',
    softBg: '#252C36',
  },
  'macro-europe': {
    key: 'macro-europe',
    label: 'Macro Europe / ECB',
    shortLabel: 'Macro EU',
    group: 'macro',
    color: '#60A5FA',
    softBg: '#252C36',
  },
  'macro-geopolitics': {
    key: 'macro-geopolitics',
    label: 'Geopolitics',
    shortLabel: 'Geopolitics',
    group: 'macro',
    color: '#93C5FD',
    softBg: '#252C36',
  },
  'market-liquidation': {
    key: 'market-liquidation',
    label: 'Market & Liquidations',
    shortLabel: 'Liquidations',
    group: 'markets',
    color: '#BE123C',
    softBg: '#252C36',
  },
  'etf-flows': {
    key: 'etf-flows',
    label: 'ETF Flows',
    shortLabel: 'ETF Flows',
    group: 'markets',
    color: '#67E8F9',
    softBg: '#252C36',
  },
  'on-chain-whale': {
    key: 'on-chain-whale',
    label: 'On-Chain & Whales',
    shortLabel: 'On-Chain',
    group: 'markets',
    color: '#2DD4BF',
    softBg: '#252C36',
  },
  derivatives: {
    key: 'derivatives',
    label: 'Derivatives & Options',
    shortLabel: 'Derivatives',
    group: 'markets',
    color: '#A5B4FC',
    softBg: '#252C36',
  },
  'payments-rails': {
    key: 'payments-rails',
    label: 'Payments & Stablecoins',
    shortLabel: 'Payments',
    group: 'rails',
    color: '#4ADE80',
    softBg: '#252C36',
  },
  'policy-regulation': {
    key: 'policy-regulation',
    label: 'Policy & Regulation',
    shortLabel: 'Regulation',
    group: 'rails',
    color: '#C4B5FD',
    softBg: '#252C36',
  },
  'exchange-rules': {
    key: 'exchange-rules',
    label: 'Exchange Rules',
    shortLabel: 'Exchanges',
    group: 'rails',
    color: '#C5D0DC',
    softBg: '#252C36',
  },
  'security-regulation': {
    key: 'security-regulation',
    label: 'Security & Quantum',
    shortLabel: 'Security/PQC',
    group: 'risk',
    color: '#9F1239',
    softBg: '#252C36',
  },
  hack: {
    key: 'hack',
    label: 'Hacks & Exploits',
    shortLabel: 'Hack',
    group: 'risk',
    color: '#881337',
    softBg: '#252C36',
  },
  banking: {
    key: 'banking',
    label: 'Banking Stress',
    shortLabel: 'Banking',
    group: 'risk',
    color: '#9D174D',
    softBg: '#252C36',
  },
  stocks: {
    key: 'stocks',
    label: 'Equities & Semis',
    shortLabel: 'Stocks',
    group: 'tech',
    color: '#C5D0DC',
    softBg: '#252C36',
  },
  ipo: {
    key: 'ipo',
    label: 'IPOs & Lockups',
    shortLabel: 'IPO',
    group: 'tech',
    color: '#D8B4FE',
    softBg: '#252C36',
  },
  corporate: {
    key: 'corporate',
    label: 'Corporate & Treasury',
    shortLabel: 'Corporate',
    group: 'tech',
    color: '#93C5FD',
    softBg: '#252C36',
  },
  politics: {
    key: 'politics',
    label: 'Politics',
    shortLabel: 'Politics',
    group: 'macro',
    color: '#C4B5FD',
    softBg: '#252C36',
  },
  'token-unlocks': {
    key: 'token-unlocks',
    label: 'Token Unlocks',
    shortLabel: 'Unlocks',
    group: 'markets',
    color: '#6EE7B7',
    softBg: '#252C36',
  },
};

export const CATEGORY_GROUPS: Array<{
  key: 'all' | 'macro' | 'markets' | 'rails' | 'tech' | 'risk';
  label: string;
  color: string;
}> = [
  { key: 'all', label: 'All Events', color: '#F3F6FA' },
  { key: 'macro', label: 'Macro & Policy', color: '#93C5FD' },
  { key: 'markets', label: 'Liquidations & Flows', color: '#67E8F9' },
  { key: 'risk', label: 'Hacks & Quantum', color: '#9F1239' },
  { key: 'tech', label: 'Equities & IPOs', color: '#D8B4FE' },
  { key: 'rails', label: 'Rails & Regulation', color: '#4ADE80' },
];

const UNKNOWN_CATEGORY: CategoryMeta = {
  key: 'macro-fed',
  label: '',
  shortLabel: '',
  group: 'markets',
  color: '#B9CBF8',
  softBg: '#252C36',
};

/** Spreadsheet category styling, or a slate/indigo fallback for a v3 `movers.type`. */
export function categoryMeta(category: string): CategoryMeta {
  const known = (CATEGORY_META as Record<string, CategoryMeta | undefined>)[category];
  if (known) return known;
  const label = category.trim() || 'Uncategorised';
  return { ...UNKNOWN_CATEGORY, label, shortLabel: label };
}

/** Rank used only for marker size and sort. `high` is the old severity 5 band. */
export function severityRank(severity: EventSeverity): number {
  if (severity === 'high') return 5;
  if (severity === 'medium') return 3;
  if (severity === 'low') return 2;
  return 1;
}

/**
 * Accept a v3 impact label, or a legacy 1–5 spreadsheet score.
 * 4 and 5 become `high` so existing Key Movers pins stay visible.
 */
export function normalizeSeverity(raw: unknown): EventSeverity {
  if (raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'unknown') return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 'unknown';
  if (n >= 4) return 'high';
  if (n >= 3) return 'medium';
  if (n >= 1) return 'low';
  return 'unknown';
}

/** Timeline statuses that mean the catalyst has not happened yet. */
export function isUpcomingStatus(status: string): boolean {
  return status === 'scheduled' || status === 'watch' || status === 'estimated' || status === 'hypothesis';
}

export const RELATION_LABELS: Record<RelationType, string> = {
  triggered: 'Triggered',
  amplified: 'Amplified',
  preceded: 'Preceded',
  mitigated: 'Countered',
  occurred_on: 'Occurred On',
  involves: 'Involves',
  affiliated_with: 'Affiliated With',
  acquaintance_of: 'Connected / Acquaintance',
  competes_with: 'Competes With',
  collaborates_with: 'Partners / Deals With',
  in_response_to: 'in_response_to',
  in_anticipation_of: 'in_anticipation_of',
  friend_of: 'friend_of',
  motivated_by: 'motivated_by',
  other: 'other',
  cites: 'cites',
  member_of: 'member_of',
  triggered_by: 'triggered_by',
  contributes_to: 'contributes_to',
};
