import type {
  AnyGraphNode,
  DateGraphNode,
  DiscoveredLink,
  DisplayTimezone,
  EntityGraphNode,
  EntityKind,
  EntityProfile,
  EntityRelation,
  MarketEventNode,
  MarketGraphDataset,
  MarketGraphEdge,
  PricePoint,
} from '../types/market-graph';
import { isUpcomingStatus, severityRank } from '../types/market-graph';
import { easternParts, ET_ZONE } from './et-ticks';
import { formatSydneyClock, sydneyCsvHeader } from './time-format';

export function parseIsoDateMs(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return Date.parse(dateStr) || 0;
  }
  return Date.UTC(parts[0]!, (parts[1]! || 1) - 1, parts[2]! || 1);
}

export function formatShortDate(dateStr: string): string {
  const ms = parseIsoDateMs(dateStr);
  if (!ms) return dateStr;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(ms));
}

/** US Eastern calendar date (`YYYY-MM-DD`) for an instant, or `''` when the instant is invalid. */
export function easternDateKey(ms: number): string {
  const parts = easternParts(ms);
  if (!parts) return '';
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/** Date-node / feed key for an event: the US Eastern calendar day of `timestampMs`. */
export function eventEasternDate(ev: Pick<MarketEventNode, 'timestampMs' | 'date'>): string {
  return easternDateKey(ev.timestampMs) || ev.date;
}

export function formatAxisDate(ms: number, spanDays: number): string {
  const parts = easternParts(ms);
  if (!parts) return '';
  const d = new Date(ms);
  const yr = parts.year;
  const monthDay = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: ET_ZONE,
  }).format(d);

  if (spanDays <= 4) {
    const hh = String(parts.hour).padStart(2, '0');
    return `${monthDay} ${hh}:00`;
  }
  if (spanDays <= 180) {
    return yr !== 2026 ? `${monthDay} '${String(yr).slice(-2)}` : monthDay;
  }
  const month = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    timeZone: ET_ZONE,
  }).format(d);
  return `${month} '${String(yr).slice(-2)}`;
}

/** Ledger CSV time columns: the site's selected zone, then UTC alongside. */
export function ledgerCsvTimes(
  ev: Pick<MarketEventNode, 'displayTimeUtc' | 'displayTimeAedt' | 'displayTimeEt' | 'timestampMs'>,
  tz: DisplayTimezone,
  headerTimestamps: readonly number[] = [ev.timestampMs]
): { selectedHeader: string; selected: string; utc: string } {
  const selectedHeader =
    tz === 'UTC'
      ? 'Date/time (UTC)'
      : tz === 'AEDT'
        ? sydneyCsvHeader(headerTimestamps)
        : 'Date/time (US Eastern)';
  return {
    selectedHeader,
    selected: formatEventTime(ev, tz),
    utc: ev.displayTimeUtc,
  };
}

export function formatEventTime(
  ev: Pick<MarketEventNode, 'displayTimeUtc' | 'displayTimeAedt' | 'displayTimeEt'> & {
    timestampMs?: number;
  },
  tz: DisplayTimezone
): string {
  if (tz === 'AEDT') {
    if (typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs)) {
      return formatSydneyClock(ev.timestampMs);
    }
    return ev.displayTimeAedt || ev.displayTimeUtc;
  }
  if (tz === 'ET') return ev.displayTimeEt || ev.displayTimeUtc;
  return ev.displayTimeUtc;
}

export function formatBtcPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return '—';
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

export function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

export function interpolateBtcPrice(
  prices: readonly PricePoint[],
  timestampMs: number
): number | null {
  if (prices.length === 0) return null;
  if (timestampMs <= prices[0]!.timestampMs) return prices[0]!.btc;
  const last = prices[prices.length - 1]!;
  if (timestampMs >= last.timestampMs) return last.btc;

  for (let i = 0; i < prices.length - 1; i++) {
    const a = prices[i]!;
    const b = prices[i + 1]!;
    if (timestampMs >= a.timestampMs && timestampMs <= b.timestampMs) {
      const span = b.timestampMs - a.timestampMs;
      if (span <= 0) return a.btc;
      const t = (timestampMs - a.timestampMs) / span;
      return a.btc + (b.btc - a.btc) * t;
    }
  }
  return last.btc;
}

export function getEventPriceWindow(
  prices: readonly PricePoint[],
  timestampMs: number,
  daysBefore = 5,
  daysAfter = 5
): { points: { hourOffset: number; price: number; pctFromEvent: number }[]; basePrice: number | null } {
  const basePrice = interpolateBtcPrice(prices, timestampMs);
  if (!basePrice || basePrice <= 0) return { points: [], basePrice: null };

  const minMs = timestampMs - daysBefore * 86400 * 1000;
  const maxMs = timestampMs + daysAfter * 86400 * 1000;

  const points: { hourOffset: number; price: number; pctFromEvent: number }[] = [];
  for (const p of prices) {
    if (p.timestampMs >= minMs && p.timestampMs <= maxMs && p.btc > 0) {
      points.push({
        hourOffset: Math.round((p.timestampMs - timestampMs) / (3600 * 1000)),
        price: p.btc,
        pctFromEvent: ((p.btc - basePrice) / basePrice) * 100,
      });
    }
  }
  if (!points.some((pt) => pt.hourOffset === 0)) {
    points.push({ hourOffset: 0, price: basePrice, pctFromEvent: 0 });
    points.sort((a, b) => a.hourOffset - b.hourOffset);
  }
  return { points, basePrice };
}

export function entityNodeId(name: string): string {
  return `entity:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

export interface FullNetworkGraph {
  nodes: AnyGraphNode[];
  edges: MarketGraphEdge[];
  nodeMap: Map<string, AnyGraphNode>;
  dateNodes: DateGraphNode[];
  entityNodes: EntityGraphNode[];
}

export function buildFullNetworkGraph(
  events: readonly MarketEventNode[],
  causalEdges: readonly MarketGraphEdge[],
  entityProfiles: readonly EntityProfile[],
  entityRelations: readonly EntityRelation[]
): FullNetworkGraph {
  const profileByName = new Map<string, EntityProfile>();
  for (const p of entityProfiles) {
    profileByName.set(p.name.toLowerCase(), p);
  }

  const nodes: AnyGraphNode[] = [...events];
  const eventIdSet = new Set(events.map((e) => e.id));
  const edges: MarketGraphEdge[] = causalEdges.filter(
    (e) => eventIdSet.has(e.source) && eventIdSet.has(e.target)
  );

  // 1. Date Nodes
  const byDate = new Map<string, MarketEventNode[]>();
  for (const ev of events) {
    const day = eventEasternDate(ev);
    const list = byDate.get(day) ?? [];
    list.push(ev);
    byDate.set(day, list);
  }
  const dateNodes: DateGraphNode[] = [];
  for (const [d, evs] of Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const dn: DateGraphNode = {
      id: `date:${d}`,
      kind: 'date',
      date: d,
      label: formatShortDate(d),
      eventCount: evs.length,
    };
    dateNodes.push(dn);
    nodes.push(dn);
    for (const ev of evs) {
      edges.push({
        id: `occ:${ev.id}->${dn.id}`,
        source: ev.id,
        target: dn.id,
        type: 'occurred_on',
        label: `Occurred on ${dn.label}`,
        strength: 1,
      });
    }
  }

  // 2. Entity Nodes (Persons, Organisations, Regulators, Market Groups)
  const entityEvents = new Map<string, { displayName: string; events: MarketEventNode[] }>();
  const ensureEntity = (name: string) => {
    const clean = name.trim();
    if (!clean) return null;
    const key = clean.toLowerCase();
    if (!entityEvents.has(key)) {
      const canonical = profileByName.get(key)?.name ?? clean;
      entityEvents.set(key, { displayName: canonical, events: [] });
    }
    return entityEvents.get(key)!;
  };

  for (const ev of events) {
    for (const ent of ev.entities) {
      const entry = ensureEntity(ent);
      if (entry) entry.events.push(ev);
    }
  }
  for (const rel of entityRelations) {
    ensureEntity(rel.sourceEntity);
    ensureEntity(rel.targetEntity);
  }

  const entityNodes: EntityGraphNode[] = [];
  const entityIdByLower = new Map<string, string>();
  for (const [key, entry] of entityEvents.entries()) {
    const prof = profileByName.get(key);
    const id = entityNodeId(entry.displayName);
    entityIdByLower.set(key, id);
    const entityType: EntityKind = prof?.entityType ?? 'organisation';
    const en: EntityGraphNode = {
      id,
      kind: 'entity',
      name: entry.displayName,
      entityType,
      role: prof?.role,
      eventCount: entry.events.length,
    };
    entityNodes.push(en);
    nodes.push(en);

    for (const ev of entry.events) {
      edges.push({
        id: `inv:${ev.id}->${id}`,
        source: ev.id,
        target: id,
        type: 'involves',
        label: `Involves ${entry.displayName}`,
        strength: 1,
      });
    }
  }

  // 3. Entity-to-Entity Edges (Organisations, People, Acquaintances, Competitors)
  for (const rel of entityRelations) {
    const sId = entityIdByLower.get(rel.sourceEntity.toLowerCase());
    const tId = entityIdByLower.get(rel.targetEntity.toLowerCase());
    if (!sId || !tId || sId === tId) continue;
    edges.push({
      id: rel.id,
      source: sId,
      target: tId,
      type: rel.type,
      label: rel.label,
      strength: 2,
    });
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  return { nodes, edges, nodeMap, dateNodes, entityNodes };
}

export interface CausalChainTrace {
  rootId: string;
  upstreamIds: Set<string>;
  downstreamIds: Set<string>;
  chainNodeIds: Set<string>;
  chainEdgeIds: Set<string>;
}

export function traceCausalChain(
  eventId: string,
  edges: readonly MarketGraphEdge[]
): CausalChainTrace {
  const upstreamIds = new Set<string>();
  const downstreamIds = new Set<string>();
  const chainEdgeIds = new Set<string>();

  const causalOnly = edges.filter(
    (e) =>
      e.type === 'triggered' ||
      e.type === 'amplified' ||
      e.type === 'preceded' ||
      e.type === 'mitigated' ||
      e.type === 'in_response_to' ||
      e.type === 'in_anticipation_of' ||
      e.type === 'motivated_by' ||
      e.type === 'friend_of' ||
      e.type === 'other'
  );

  const upQueue = [eventId];
  const upVisited = new Set<string>([eventId]);
  while (upQueue.length > 0) {
    const curr = upQueue.shift()!;
    for (const edge of causalOnly) {
      if (edge.target === curr) {
        chainEdgeIds.add(edge.id);
        if (!upVisited.has(edge.source)) {
          upVisited.add(edge.source);
          upstreamIds.add(edge.source);
          upQueue.push(edge.source);
        }
      }
    }
  }

  const downQueue = [eventId];
  const downVisited = new Set<string>([eventId]);
  while (downQueue.length > 0) {
    const curr = downQueue.shift()!;
    for (const edge of causalOnly) {
      if (edge.source === curr) {
        chainEdgeIds.add(edge.id);
        if (!downVisited.has(edge.target)) {
          downVisited.add(edge.target);
          downstreamIds.add(edge.target);
          downQueue.push(edge.target);
        }
      }
    }
  }

  const chainNodeIds = new Set<string>([eventId, ...upstreamIds, ...downstreamIds]);
  return { rootId: eventId, upstreamIds, downstreamIds, chainNodeIds, chainEdgeIds };
}

export function discoverPotentialRelationships(
  events: readonly MarketEventNode[],
  edges: readonly MarketGraphEdge[],
  focusEventId?: string | null
): DiscoveredLink[] {
  const connectedPairs = new Set<string>();
  for (const edge of edges) {
    connectedPairs.add(`${edge.source}|${edge.target}`);
    connectedPairs.add(`${edge.target}|${edge.source}`);
  }

  const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);
  const discovered: DiscoveredLink[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const earlier = sorted[i]!;
    if (focusEventId && earlier.id !== focusEventId) {
      // If a focus event is provided, prioritize pairs involving it
      const focusIdx = sorted.findIndex((e) => e.id === focusEventId);
      if (focusIdx >= 0 && Math.abs(i - focusIdx) > 35) continue;
    }
    const earlierEntities = new Set(earlier.entities.map((x) => x.toLowerCase()));

    for (let j = i + 1; j < sorted.length; j++) {
      const later = sorted[j]!;
      if (focusEventId && earlier.id !== focusEventId && later.id !== focusEventId) continue;
      if (connectedPairs.has(`${earlier.id}|${later.id}`)) continue;

      const dayGap = Math.round((later.timestampMs - earlier.timestampMs) / (86400 * 1000));
      if (dayGap > 45 || dayGap < 0) continue;

      const sharedEntities = later.entities.filter(
        (ent) => earlierEntities.has(ent.toLowerCase()) && ent !== 'Market'
      );

      if (sharedEntities.length > 0 && (severityRank(earlier.severity) >= 3 || severityRank(later.severity) >= 3)) {
        const suggestedType =
          later.impactDirection === 'positive' && earlier.impactDirection === 'negative'
            ? 'mitigated'
            : dayGap <= 5
              ? 'amplified'
              : 'preceded';
        discovered.push({
          id: `disc:${earlier.id}->${later.id}`,
          sourceEventId: suggestedType === 'mitigated' ? later.id : earlier.id,
          targetEventId: suggestedType === 'mitigated' ? earlier.id : later.id,
          suggestedType,
          reason: `Shared actor (${sharedEntities.slice(0, 2).join(', ')}) ${dayGap === 0 ? 'same day' : `${dayGap}d apart`}`,
          confidence: sharedEntities.length >= 2 || dayGap <= 7 ? 'high' : 'medium',
          dayGap,
          sharedEntities,
        });
      }
    }
  }

  return discovered
    .sort((a, b) => {
      if (a.confidence !== b.confidence) return a.confidence === 'high' ? -1 : 1;
      return a.dayGap - b.dayGap;
    })
    .slice(0, 6);
}

export function getDatasetSummaryStats(dataset: MarketGraphDataset): {
  totalEvents: number;
  occurredEvents: number;
  scheduledEvents: number;
  totalLinks: number;
  uniqueDates: number;
  uniqueEntities: number;
  entityRelationsCount: number;
} {
  const uniqueDates = new Set(dataset.events.map((e) => eventEasternDate(e))).size;
  const uniqueEntities = new Set([
    ...dataset.events.flatMap((e) => e.entities),
    ...dataset.entityProfiles.map((p) => p.name),
  ]).size;
  const scheduledEvents = dataset.events.filter((e) => isUpcomingStatus(e.status)).length;
  return {
    totalEvents: dataset.events.length,
    occurredEvents: dataset.events.length - scheduledEvents,
    scheduledEvents,
    totalLinks: dataset.edges.length,
    uniqueDates,
    uniqueEntities,
    entityRelationsCount: dataset.entityRelations.length,
  };
}

export type SignalFilterMode = 'movers' | 'shocks' | 'all';

/** True when the commentary filter is hiding this mover. */
export function isHiddenByCommentaryFilter(ev: MarketEventNode, hideCommentary: boolean): boolean {
  return hideCommentary && ev.isCommentary === true;
}

export function isEventMatchingSignal(ev: MarketEventNode, mode: SignalFilterMode): boolean {
  if (mode === 'all') return true;
  const abs24 = Math.abs(ev.btcMove24hPct ?? 0);
  const abs1 = Math.abs(ev.btcMove1hPct ?? 0);

  if (mode === 'shocks') {
    if (isUpcomingStatus(ev.status)) {
      return severityRank(ev.severity) >= 5;
    }
    return severityRank(ev.severity) >= 5 || abs24 >= 7.0 || abs1 >= 3.2;
  }

  // Default 'movers': Genuine market-moving catalysts only (no noisy low-impact dots)
  if (isUpcomingStatus(ev.status)) {
    return severityRank(ev.severity) >= 4;
  }
  return (
    severityRank(ev.severity) >= 4 ||
    abs24 >= 3.2 ||
    abs1 >= 1.5 ||
    ev.category === 'hack' ||
    ev.category === 'security-regulation'
  );
}

// Synonym / concept clusters so natural searches like "cryptography", "RSI", "RSA", "encryption", or "AI hack"
// immediately surface the exact relevant spreadsheet rows (which often use shorthand like PQC, BQP, NSA/CISA, lattice)
const SEARCH_SYNONYM_GROUPS: Array<{ triggers: string[]; expansions: string[] }> = [
  {
    triggers: [
      'cryptography',
      'crypto scare',
      'encryption',
      'rsa',
      'rsi',
      'quantum',
      'pqc',
      'bqp',
      'shor',
      'lattice',
      'decryption',
      'ai hack',
      'ai break',
      'superintelligence',
    ],
    expansions: [
      'cryptograph',
      'post-quantum',
      'quantum',
      'pqc',
      'lattice',
      'p=bqp',
      'bqp',
      'rsa',
      'encrypt',
      'nsa/cisa',
      'superintelligence',
      'shkreli',
      'dan roberts',
      'matt corallo',
      'leanxmss',
      'pq-devnet',
      'frontier ai',
      'standard chartered',
    ],
  },
  {
    triggers: ['hack', 'exploit', 'stolen', 'drain', 'lazarus'],
    expansions: ['hack', 'exploit', 'lazarus', 'binance', '6.3b', 'drained', 'thorchain'],
  },
  {
    triggers: ['fed', 'rates', 'inflation', 'hike', 'fomc', 'macro'],
    expansions: ['fomc', 'fed', 'waller', 'cpi', 'pce', 'payrolls', 'treasury', 'yield', 'boj', 'ecb'],
  },
  {
    triggers: ['ai', 'chips', 'semiconductors', 'nvidia', 'openai', 'anthropic'],
    expansions: ['nvidia', 'nvda', 'jensen huang', 'openai', 'anthropic', 'oracle', 'soxx', 'claude', 'superintelligence'],
  },
  {
    triggers: ['etf', 'outflow', 'inflow', 'blackrock', 'ibit'],
    expansions: ['etf', 'ibit', 'blackrock', 'farside', 'outflow', 'inflow'],
  },
  {
    triggers: ['stablecoin', 'usdt', 'tether', 'usdc', 'payments', 'rails'],
    expansions: ['stablecoin', 'usdt', 'tether', 'usdc', 'project faro', 'qivalis', 'genius act', 'esma', 'rlusd'],
  },
];

export function matchesEventSearch(ev: MarketEventNode, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  const skewText = (ev.actorSkews ?? []).map((item) => `${item.name} ${item.skew}`).join(' ');
  const hay = `${ev.title} ${ev.shortLabel} ${ev.summary} ${ev.actorRaw} ${ev.whoBenefits} ${ev.perceivedImpactPathway} ${skewText} ${ev.entities.join(' ')} ${ev.date} ${ev.rawCategory}`.toLowerCase();

  // Direct substring match
  if (hay.includes(q)) return true;

  // Multi-word AND match
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length > 1 && tokens.every((tok) => hay.includes(tok))) return true;

  // Concept / synonym expansion match.
  // A trigger hits when the query contains the full trigger phrase, or a single-word
  // trigger equals a query token. Do not treat `trigger.includes(query)` as a hit:
  // that made "hack" expand through "ai hack" and "intel" expand through "superintelligence".
  const hitsTrigger = (trigger: string): boolean => {
    if (q.includes(trigger)) return true;
    const words = trigger.split(/\s+/).filter((word) => word.length >= 2);
    if (words.length > 1) return words.every((word) => q.includes(word));
    return tokens.includes(trigger);
  };

  for (const group of SEARCH_SYNONYM_GROUPS) {
    if (group.triggers.some(hitsTrigger) && group.expansions.some((exp) => hay.includes(exp))) {
      return true;
    }
  }

  return false;
}

export type StorylineLensId = 'all' | 'crypto-ai-scare' | 'nov-cascade' | 'macro-rates' | 'upcoming';

export interface StorylineLens {
  id: StorylineLensId;
  label: string;
  shortLabel: string;
  presetWindow?: { start: string; end: string };
  cruxHeadline: string;
  cruxSteps: string[];
}

export const STORYLINE_LENSES: StorylineLens[] = [
  {
    id: 'all',
    label: 'All Market Movers',
    shortLabel: 'All Movers',
    cruxHeadline: 'Full Sep–Dec 2026 BTC drawdown from ~$86k to $41.6k low across three stacked shocks.',
    cruxSteps: [
      'Oct 29: Binance $6.3B hack + 12-day ETF outflow run',
      'Nov 12–20: Hot CPI / 50bp Fed fears + Nvidia CEO shock + $81.3B Anthropic IPO cash drain',
      'Dec 1–5: Frontier AI & post-quantum cryptography scare triggers $41.6k capitulation',
    ],
  },
  {
    id: 'crypto-ai-scare',
    label: 'Cryptography & AI Scare (Past Week)',
    shortLabel: 'Cryptography & AI Scare',
    presetWindow: { start: '2026-11-30', end: '2026-12-11' },
    cruxHeadline:
      'Crux of the past week (-24% BTC drop from ~$59k to $41.6k): fear that frontier AI models could crack lattice/RSA/elliptic-curve encryption ahead of schedule.',
    cruxSteps: [
      'Dec 1: Anthropic publishes 4 lattice-cryptography papers found by unreleased Claude models',
      'Dec 3: NSA/CISA/ONCD warn US "superintelligence" models solved math threatening cryptography → $1.48B liquidations (-8.5%)',
      'Dec 4: Standard Chartered halves BTC targets on quantum risk; Metaplanet authorises 15% BTC sale; OpenAI/Oracle/NVDA rout',
      'Dec 4–5: Martin Shkreli P=BQP rumor crashes BTC to $41,679 → OpenAI scientist Dan Roberts denies it, halting the slide',
    ],
  },
  {
    id: 'nov-cascade',
    label: 'Nov Hack & Liquidation Cascade',
    shortLabel: 'Nov Liquidation Slide',
    presetWindow: { start: '2026-10-28', end: '2026-11-26' },
    cruxHeadline:
      'Crux of the Nov slide (~$85k to $57.6k): $6.3B Binance hack + $81.3B Anthropic IPO liquidity drain collided with Nvidia CEO shock and hawkish Fed.',
    cruxSteps: [
      'Oct 29: Lazarus drains $6.3B from Binance hot wallets → 12 straight days of BTC ETF outflows',
      'Nov 12–16: Jensen Huang resigns (NVDA -12%) + hot CPI/5% yields trigger $1.6B weekend liquidations',
      'Nov 19–20: Record $541M IBIT outflow + Nasdaq -5.3% rout breaks BTC below $60k to $57,655',
      'Nov 23: Nvidia reinstates Jensen Huang → short squeeze bounces BTC back to ~$64k',
    ],
  },
  {
    id: 'macro-rates',
    label: 'Fed, Yields & Macro',
    shortLabel: 'Fed & Macro',
    presetWindow: { start: '2026-10-01', end: '2026-12-15' },
    cruxHeadline:
      'Crux of macro headwinds: sticky US CPI/PCE inflation pushed 10Y yields back above 5% and flipped Fed markets from cuts to a Dec 9 rate hike.',
    cruxSteps: [
      'Nov 12–18: Hot Oct CPI + Fed Gov. Waller floating a 50bp hike pushes DXY to 19-month highs',
      'Nov 25: Hot 3.8% PCE locks in ~95% CME FedWatch odds of a 25bp December Fed hike',
      'Dec 5: Weak US Nov payrolls (-6k) + 5% yields worsen stagflation anxiety ahead of Dec 9 FOMC',
    ],
  },
  {
    id: 'upcoming',
    label: 'Upcoming Catalysts',
    shortLabel: 'Upcoming Risks',
    presetWindow: { start: '2026-12-08', end: '2027-01-25' },
    cruxHeadline:
      'Key forward catalysts clustered right after Dec 7: SpaceX lockup, FOMC Dec 9, Nov CPI Dec 10, Congressional AI/Encryption hearing, and Jan 2027 stablecoin deadlines.',
    cruxSteps: [
      'Dec 8: Ethereum pq-devnet-2 quantum-resistant testnet + RBA rate decision',
      'Dec 9–10: FOMC rate decision + Nov CPI + US House Homeland Security hearing on Frontier AI & Encryption',
      'Jan 2027: ESMA EU USDT wind-down (Jan 8) & US OCC GENIUS Act takes effect (Jan 18)',
    ],
  },
];

export function matchesStorylineLens(ev: MarketEventNode, lens: StorylineLensId): boolean {
  if (lens === 'all') return true;
  const text = `${ev.title} ${ev.summary} ${ev.actorRaw} ${ev.whoBenefits} ${ev.perceivedImpactPathway} ${ev.rawCategory}`.toLowerCase();

  if (lens === 'crypto-ai-scare') {
    return (
      ev.category === 'security-regulation' ||
      /quantum|pqc|lattice|cryptograph|encrypt|rsa|bqp|shkreli|dan roberts|superintelligence|nsa\/cisa|corallo|leanxmss|pq-devnet|frontier ai|standard chartered.*cuts|1\.48b|41,679|metaplanet.*sale|oracle.*openai|soxx.*7\.3/.test(
        text
      )
    );
  }
  if (lens === 'nov-cascade') {
    return (
      ev.date >= '2026-10-28' &&
      ev.date <= '2026-11-26' &&
      (severityRank(ev.severity) >= 4 || Math.abs(ev.btcMove24hPct ?? 0) >= 3.5 || ev.category === 'hack')
    );
  }
  if (lens === 'macro-rates') {
    return (
      ev.category === 'macro-fed' ||
      ev.category === 'macro-europe' ||
      ev.category === 'macro-geopolitics' ||
      /fomc|cpi|pce|payrolls|waller|treasury|yield|boj|ecb|rba/.test(text)
    );
  }
  if (lens === 'upcoming') {
    return isUpcomingStatus(ev.status);
  }
  return true;
}

