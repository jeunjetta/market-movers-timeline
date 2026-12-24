import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Calendar,
  GitBranch,
  Maximize2,
  Network,
  User,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  categoryMeta,
  severityRank,
  RELATION_LABELS,
  type EntityKind,
  type EntityProfile,
  type EntityRelation,
  type MarketEventNode,
  type MarketGraphEdge,
  type RelationType,
} from '../types/market-graph';
import {
  entityNodeId,
  eventEasternDate,
  formatBtcPrice,
  formatPct,
  formatShortDate,
} from '../lib/graph-analytics';
import { moverShortText, moverShortTooltip } from '../lib/mover-text';
import { chartCatalystMove } from '../lib/chart-catalyst';
import {
  cardTitleLineChars,
  fitGraphViewBox,
  truncateCardText,
  wrapCardTitleLines,
} from '../lib/graph-card-layout';
import {
  graphPanMoved,
  pinchGraphZoom,
  pointerDistance,
  stepGraphZoom,
} from '../lib/graph-view';
import {
  eventsInChartWindow,
  includeSelectedWindowEvent,
  networkFocusEventId,
} from '../lib/graph-window';

export type GraphScopeMode = 'ego' | 'entities' | 'chains';

export interface CausalGraphViewProps {
  events: readonly MarketEventNode[];
  edges: readonly MarketGraphEdge[];
  entityProfiles: readonly EntityProfile[];
  entityRelations: readonly EntityRelation[];
  selectedEventId: string | null;
  selectedEntityName: string | null;
  selectedDate: string | null;
  hoveredEventId: string | null;
  onSelectEvent: (id: string) => void;
  onSelectEntity: (name: string) => void;
  onSelectDate: (date: string) => void;
  onHoverEvent: (id: string | null) => void;
  compact?: boolean;
  filtersMenu?: React.ReactNode;
  windowMinMs: number;
  windowMaxMs: number;
  clockMs: number;
  /** Price and 24h change on event cards follow the charted asset. */
  chartTicker?: string;
}

interface PositionedCard {
  id: string;
  kind: 'event' | 'entity' | 'date';
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle: string;
  metaRight?: string;
  metaRightTone?: 'neg' | 'pos' | 'neutral';
  accentColor: string;
  tag: string;
  isFocus?: boolean;
  eventRef?: MarketEventNode;
  entityName?: string;
  entityType?: EntityKind;
  dateStr?: string;
}

interface PositionedEdge {
  id: string;
  from: PositionedCard;
  to: PositionedCard;
  type: RelationType;
  label: string;
  color: string;
  dashed?: boolean;
  directed?: boolean;
}

const ENTITY_TYPE_STYLE: Record<EntityKind, { tag: string; color: string; bg: string }> = {
  organisation: { tag: 'ORG', color: '#60A5FA', bg: '#252C36' },
  person: { tag: 'PERSON', color: '#2DD4BF', bg: '#252C36' },
  regulator: { tag: 'REGULATOR', color: '#C4B5FD', bg: '#252C36' },
  market_group: { tag: 'GROUP', color: '#C5D0DC', bg: '#2A313B' },
};

function edgeStrokeColor(type: RelationType): string {
  switch (type) {
    case 'triggered':
      return '#BE123C';
    case 'amplified':
      return '#9F1239';
    case 'preceded':
      return '#9AA8B8';
    case 'mitigated':
      return '#2DD4BF';
    case 'affiliated_with':
      return '#60A5FA';
    case 'acquaintance_of':
      return '#67E8F9';
    case 'competes_with':
      return '#BE123C';
    case 'collaborates_with':
      return '#2DD4BF';
    case 'occurred_on':
      return '#9AA8B8';
    case 'involves':
      return '#C5D0DC';
    case 'in_response_to':
    case 'in_anticipation_of':
    case 'friend_of':
    case 'motivated_by':
    case 'other':
    case 'cites':
    case 'member_of':
    case 'triggered_by':
    case 'contributes_to':
      return '#9AA8B8';
  }
}

export const CausalGraphView: React.FC<CausalGraphViewProps> = ({
  events,
  edges,
  entityProfiles,
  entityRelations,
  selectedEventId,
  selectedEntityName,
  selectedDate,
  hoveredEventId,
  onSelectEvent,
  onSelectEntity,
  onSelectDate,
  onHoverEvent,
  compact = false,
  filtersMenu,
  windowMinMs,
  windowMaxMs,
  clockMs,
  chartTicker = 'BTC-USD',
}) => {
  const [scope, setScope] = useState<GraphScopeMode>('ego');
  const [showDates, setShowDates] = useState<boolean>(true);
  const [showEntities, setShowEntities] = useState<boolean>(true);
  const [entityFilter, setEntityFilter] = useState<'all' | EntityKind>('all');
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const movedRef = useRef(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  zoomRef.current = zoom;
  panRef.current = pan;
  const [canvasWidth, setCanvasWidth] = useState(880);
  const narrow = canvasWidth > 0 && canvasWidth < 720;

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setCanvasWidth(el.clientWidth);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const windowedEvents = useMemo(() => {
    const window = { minMs: windowMinMs, maxMs: windowMaxMs };
    const inWindow = eventsInChartWindow(events, window);
    return includeSelectedWindowEvent(inWindow, events, selectedEventId, window);
  }, [events, windowMinMs, windowMaxMs, selectedEventId]);

  const windowedEventIds = useMemo(
    () => new Set(windowedEvents.map((event) => event.id)),
    [windowedEvents]
  );

  const windowedEdges = useMemo(
    () => edges.filter((edge) => windowedEventIds.has(edge.source) && windowedEventIds.has(edge.target)),
    [edges, windowedEventIds]
  );

  const focusEventId = useMemo(
    () =>
      networkFocusEventId(
        windowedEvents,
        selectedEventId,
        clockMs,
        { minMs: windowMinMs, maxMs: windowMaxMs }
      ),
    [windowedEvents, selectedEventId, clockMs, windowMinMs, windowMaxMs]
  );

  const eventMap = useMemo(() => new Map(windowedEvents.map((e) => [e.id, e])), [windowedEvents]);

  const profileMap = useMemo(() => {
    const map = new Map<string, EntityProfile>();
    for (const p of entityProfiles) {
      map.set(p.name.toLowerCase(), p);
    }
    return map;
  }, [entityProfiles]);

  // Count how many events reference each entity
  const entityEventCounts = useMemo(() => {
    const counts = new Map<string, MarketEventNode[]>();
    for (const ev of windowedEvents) {
      for (const ent of ev.entities) {
        const key = ent.toLowerCase();
        const list = counts.get(key) ?? [];
        list.push(ev);
        counts.set(key, list);
      }
    }
    return counts;
  }, [windowedEvents]);

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Compute deterministic, strictly non-overlapping architectural layout for the active scope
  const layout = useMemo(() => {
    const cards: PositionedCard[] = [];
    const cardEdges: PositionedEdge[] = [];
    const cardById = new Map<string, PositionedCard>();

    const registerCard = (card: PositionedCard) => {
      if (!cardById.has(card.id)) {
        cards.push(card);
        cardById.set(card.id, card);
      }
      return cardById.get(card.id)!;
    };

    const makeEventCard = (
      ev: MarketEventNode,
      x: number,
      y: number,
      isFocus = false
    ): PositionedCard => {
      const cat = categoryMeta(ev.category);
      const move = chartCatalystMove(ev, chartTicker, edges, events);
      const delta = move?.pct ?? null;
      const shortDate = formatShortDate(eventEasternDate(ev));
      const footerParts = [cat.shortLabel];
      if (move?.price != null) {
        footerParts.push(
          `${chartTicker === 'BTC-USD' ? 'BTC' : chartTicker} ${formatBtcPrice(move.price)}`
        );
      }
      if (ev.status !== 'occurred') footerParts.push(ev.status.toUpperCase());
      const title = moverShortText(ev);
      const width = isFocus ? 300 : 280;
      const titleLines = wrapCardTitleLines(title, cardTitleLineChars(width), isFocus ? 4 : 2);
      const extraTitle = Math.max(0, titleLines.length - 2) * 14;
      return {
        id: ev.id,
        kind: 'event',
        x,
        y,
        w: width,
        h: (isFocus ? 92 : 84) + extraTitle,
        title,
        subtitle: footerParts.join(' · '),
        metaRight:
          delta !== null
            ? formatPct(delta)
            : move?.price != null
              ? formatBtcPrice(move.price)
              : ev.status !== 'occurred'
                ? ev.status.toUpperCase()
                : undefined,
        metaRightTone:
          delta !== null ? (delta < 0 ? 'neg' : delta > 0 ? 'pos' : 'neutral') : 'neutral',
        accentColor: cat.color,
        tag: shortDate,
        isFocus,
        eventRef: ev,
      };
    };

    const makeEntityCard = (
      name: string,
      x: number,
      y: number,
      isFocus = false
    ): PositionedCard => {
      const prof = profileMap.get(name.toLowerCase());
      const eType: EntityKind = prof?.entityType ?? 'organisation';
      const st = ENTITY_TYPE_STYLE[eType];
      const linked = entityEventCounts.get(name.toLowerCase()) ?? [];
      const evCount = linked.length;
      let dateRange = `${evCount} linked events`;
      if (linked.length > 0) {
        const sortedDates = [...linked].sort((a, b) => a.timestampMs - b.timestampMs);
        const firstD = formatShortDate(eventEasternDate(sortedDates[0]!));
        const lastD = formatShortDate(eventEasternDate(sortedDates[sortedDates.length - 1]!));
        dateRange = firstD === lastD ? firstD : `${firstD} – ${lastD}`;
      }
      return {
        id: entityNodeId(name),
        kind: 'entity',
        x,
        y,
        w: isFocus ? 268 : 248,
        h: isFocus ? 78 : 70,
        title: prof?.name ?? name,
        subtitle: prof?.role ? truncateCardText(prof.role, cardTitleLineChars(isFocus ? 268 : 248, 9.5)) : dateRange,
        metaRight: `${evCount} ev`,
        metaRightTone: 'neutral',
        accentColor: st.color,
        tag: st.tag,
        isFocus,
        entityName: prof?.name ?? name,
        entityType: eType,
      };
    };

    const makeDateCard = (dateStr: string, x: number, y: number, isFocus = false): PositionedCard => {
      const sameDayCount = windowedEvents.filter((e) => eventEasternDate(e) === dateStr).length;
      return {
        id: `date:${dateStr}`,
        kind: 'date',
        x,
        y,
        w: isFocus ? 236 : 216,
        h: isFocus ? 74 : 66,
        title: formatShortDate(dateStr),
        subtitle: `${sameDayCount} ${sameDayCount === 1 ? 'event' : 'events'} on US Eastern date`,
        accentColor: '#C5D0DC',
        tag: 'DATE NODE',
        isFocus,
        dateStr,
      };
    };

    // Helper to vertically stack items centered around centerY
    const stackY = (count: number, idx: number, centerY: number, pitch: number): number => {
      if (count <= 1) return centerY;
      const totalSpan = (count - 1) * pitch;
      return centerY - totalSpan / 2 + idx * pitch;
    };

    const normalizeVerticalBounds = (minCanvasH: number) => {
      const minY = cards.reduce((acc, c) => Math.min(acc, c.y - c.h / 2), 9999);
      if (minY < 44) {
        const shift = 44 - minY;
        cards.forEach((c) => {
          c.y += shift;
        });
      }
      const maxY = cards.reduce((acc, c) => Math.max(acc, c.y + c.h / 2), 0);
      return Math.max(minCanvasH, maxY + 48);
    };

    if (scope === 'ego') {
      const centerX = 530;
      const centerY = 280;

      // Mode 1A: Focused on a Person / Organisation / Regulator
      if (selectedEntityName) {
        const focusCard = registerCard(makeEntityCard(selectedEntityName, centerX, centerY, true));
        const lower = selectedEntityName.toLowerCase();

        // Left column: Related Organisations, People & Acquaintances
        const relLinks = entityRelations.filter(
          (r) =>
            r.sourceEntity.toLowerCase() === lower || r.targetEntity.toLowerCase() === lower
        );
        const leftCount = Math.min(8, relLinks.length);
        relLinks.slice(0, leftCount).forEach((rel, idx) => {
          const isSource = rel.sourceEntity.toLowerCase() === lower;
          const otherName = isSource ? rel.targetEntity : rel.sourceEntity;
          const card = registerCard(
            makeEntityCard(otherName, 165, stackY(leftCount, idx, centerY, 88))
          );
          cardEdges.push({
            id: rel.id,
            from: isSource ? focusCard : card,
            to: isSource ? card : focusCard,
            type: rel.type,
            label: rel.label || RELATION_LABELS[rel.type],
            color: edgeStrokeColor(rel.type),
            dashed: rel.type === 'competes_with',
            directed: false,
          });
        });

        // Right column: Key Events involving this entity
        const linkedEvs = [...(entityEventCounts.get(lower) ?? [])]
          .sort((a, b) => {
            if (b.severity !== a.severity) return severityRank(b.severity) - severityRank(a.severity);
            return b.timestampMs - a.timestampMs;
          })
          .slice(0, 7);

        linkedEvs.forEach((ev, idx) => {
          const card = registerCard(
            makeEventCard(ev, 895, stackY(linkedEvs.length, idx, centerY, 98))
          );
          cardEdges.push({
            id: `ent-ev-${ev.id}`,
            from: focusCard,
            to: card,
            type: 'involves',
            label: 'Involved in',
            color: '#C5D0DC',
            dashed: true,
            directed: true,
          });
        });

        const canvasH = normalizeVerticalBounds(540);
        return { cards, cardEdges, canvasW: 1080, canvasH };
      }

      // Mode 1B: Focused on a Date Node
      if (selectedDate) {
        const focusCard = registerCard(makeDateCard(selectedDate, centerX, centerY, true));
        const dayEvents = windowedEvents
          .filter((e) => eventEasternDate(e) === selectedDate)
          .sort((a, b) => a.timestampMs - b.timestampMs);

        // Split events cleanly onto right column + entities left
        const rightEvs = dayEvents.slice(0, 8);
        rightEvs.forEach((ev, idx) => {
          const card = registerCard(
            makeEventCard(ev, 895, stackY(rightEvs.length, idx, centerY, 98))
          );
          cardEdges.push({
            id: `date-ev-${ev.id}`,
            from: focusCard,
            to: card,
            type: 'occurred_on',
            label: 'Occurred on',
            color: '#C5D0DC',
            directed: false,
          });
        });

        // Left column: Unique entities active on this exact date
        const dateEntitySet = Array.from(
          new Set(dayEvents.flatMap((e) => e.entities))
        ).slice(0, 7);
        dateEntitySet.forEach((ent, idx) => {
          const card = registerCard(
            makeEntityCard(ent, 165, stackY(dateEntitySet.length, idx, centerY, 88))
          );
          cardEdges.push({
            id: `date-ent-${ent}`,
            from: card,
            to: focusCard,
            type: 'involves',
            label: 'Active on date',
            color: '#9AA8B8',
            dashed: true,
            directed: false,
          });
        });

        const canvasH = normalizeVerticalBounds(540);
        return { cards, cardEdges, canvasW: 1080, canvasH };
      }

      // Mode 1C: Focused on an Event (Default!)
      const focusEv = focusEventId ? eventMap.get(focusEventId) ?? null : null;

      if (!focusEv) {
        return { cards: [], cardEdges: [], canvasW: 960, canvasH: 480 };
      }

      const focusCard = registerCard(makeEventCard(focusEv, centerX, centerY, true));

      // Collect left-side nodes: Upstream causal events + Date Node (if enabled)
      const upstreamEdges = windowedEdges.filter(
        (ed) => ed.target === focusEv.id && eventMap.has(ed.source)
      );
      const downstreamEdges = windowedEdges.filter(
        (ed) => ed.source === focusEv.id && eventMap.has(ed.target)
      );

      // If no direct causal edges exist on this event, surface up to 2 chronological same-entity neighbors so the graph is always informative
      const inferredPrev: MarketEventNode[] = [];
      const inferredNext: MarketEventNode[] = [];
      if (upstreamEdges.length === 0 && downstreamEdges.length === 0) {
        const focusEntSet = new Set(focusEv.entities.map((e) => e.toLowerCase()));
        const related = windowedEvents.filter(
          (other) =>
            other.id !== focusEv.id &&
            other.entities.some((ent) => focusEntSet.has(ent.toLowerCase()))
        );
        inferredPrev.push(
          ...related
            .filter((o) => o.timestampMs < focusEv.timestampMs)
            .sort((a, b) => b.timestampMs - a.timestampMs)
            .slice(0, 2)
        );
        inferredNext.push(
          ...related
            .filter((o) => o.timestampMs > focusEv.timestampMs)
            .sort((a, b) => a.timestampMs - b.timestampMs)
            .slice(0, 2)
        );
      }

      type LeftItem =
        | { kind: 'upstream'; edge: MarketGraphEdge; ev: MarketEventNode }
        | { kind: 'inferred-prev'; ev: MarketEventNode }
        | { kind: 'date'; dateStr: string };

      const leftItems: LeftItem[] = [];
      for (const ed of upstreamEdges.slice(0, 5)) {
        const src = eventMap.get(ed.source);
        if (src) leftItems.push({ kind: 'upstream', edge: ed, ev: src });
      }
      for (const ev of inferredPrev) {
        leftItems.push({ kind: 'inferred-prev', ev });
      }
      if (showDates) {
        leftItems.push({ kind: 'date', dateStr: eventEasternDate(focusEv) });
      }

      leftItems.forEach((item, idx) => {
        const y = stackY(leftItems.length, idx, centerY, 98);
        if (item.kind === 'date') {
          const dCard = registerCard(makeDateCard(item.dateStr, 165, y));
          cardEdges.push({
            id: `occ-${focusEv.id}`,
            from: dCard,
            to: focusCard,
            type: 'occurred_on',
            label: 'Date node',
            color: '#9AA8B8',
            dashed: true,
            directed: false,
          });
        } else if (item.kind === 'upstream') {
          const sCard = registerCard(makeEventCard(item.ev, 165, y));
          cardEdges.push({
            id: item.edge.id,
            from: sCard,
            to: focusCard,
            type: item.edge.type,
            label: RELATION_LABELS[item.edge.type],
            color: edgeStrokeColor(item.edge.type),
            dashed: item.edge.type === 'preceded',
            directed: true,
          });
        } else {
          const sCard = registerCard(makeEventCard(item.ev, 165, y));
          cardEdges.push({
            id: `rel-prev-${item.ev.id}`,
            from: sCard,
            to: focusCard,
            type: 'preceded',
            label: 'Shared actor',
            color: '#9AA8B8',
            dashed: true,
            directed: true,
          });
        }
      });

      // Right-side nodes: Downstream causal effects + Connected Entities (People / Organisations / Regulators)
      type RightItem =
        | { kind: 'downstream'; edge: MarketGraphEdge; ev: MarketEventNode }
        | { kind: 'inferred-next'; ev: MarketEventNode }
        | { kind: 'entity'; name: string };

      const rightItems: RightItem[] = [];
      for (const ed of downstreamEdges.slice(0, 4)) {
        const tgt = eventMap.get(ed.target);
        if (tgt) rightItems.push({ kind: 'downstream', edge: ed, ev: tgt });
      }
      for (const ev of inferredNext) {
        rightItems.push({ kind: 'inferred-next', ev });
      }
      if (showEntities) {
        for (const ent of focusEv.entities.slice(0, 5)) {
          rightItems.push({ kind: 'entity', name: ent });
        }
      }

      // 2nd-hop Acquaintances / Affiliated Organisations for connected entities (far right column!)
      const secondHopEntities: Array<{ fromCard: PositionedCard; rel: EntityRelation; targetName: string }> = [];

      rightItems.forEach((item, idx) => {
        const y = stackY(rightItems.length, idx, centerY, 96);
        if (item.kind === 'downstream') {
          const tCard = registerCard(makeEventCard(item.ev, 895, y));
          cardEdges.push({
            id: item.edge.id,
            from: focusCard,
            to: tCard,
            type: item.edge.type,
            label: RELATION_LABELS[item.edge.type],
            color: edgeStrokeColor(item.edge.type),
            dashed: item.edge.type === 'preceded',
            directed: true,
          });
        } else if (item.kind === 'inferred-next') {
          const tCard = registerCard(makeEventCard(item.ev, 895, y));
          cardEdges.push({
            id: `rel-next-${item.ev.id}`,
            from: focusCard,
            to: tCard,
            type: 'preceded',
            label: 'Shared actor',
            color: '#9AA8B8',
            dashed: true,
            directed: true,
          });
        } else {
          const eCard = registerCard(makeEntityCard(item.name, 895, y));
          cardEdges.push({
            id: `inv-${focusEv.id}-${item.name}`,
            from: focusCard,
            to: eCard,
            type: 'involves',
            label: 'Involves',
            color: '#C5D0DC',
            dashed: true,
            directed: false,
          });
          // Collect 1 affiliated org / acquaintance per entity (up to 4 total)
          const lower = item.name.toLowerCase();
          for (const rel of entityRelations) {
            if (secondHopEntities.length >= 4) break;
            const isSrc = rel.sourceEntity.toLowerCase() === lower;
            const isTgt = rel.targetEntity.toLowerCase() === lower;
            if (!isSrc && !isTgt) continue;
            const otherName = isSrc ? rel.targetEntity : rel.sourceEntity;
            if (
              focusEv.entities.some((fe) => fe.toLowerCase() === otherName.toLowerCase()) ||
              secondHopEntities.some((sh) => sh.targetName.toLowerCase() === otherName.toLowerCase())
            ) {
              continue;
            }
            secondHopEntities.push({ fromCard: eCard, rel, targetName: otherName });
            break;
          }
        }
      });

      const hasFarRight = secondHopEntities.length > 0;
      if (hasFarRight) {
        secondHopEntities.forEach((sh, idx) => {
          const y = stackY(secondHopEntities.length, idx, centerY, 96);
          const farCard = registerCard(makeEntityCard(sh.targetName, 1225, y));
          cardEdges.push({
            id: `hop2-${sh.rel.id}`,
            from: sh.fromCard,
            to: farCard,
            type: sh.rel.type,
            label: sh.rel.label || RELATION_LABELS[sh.rel.type],
            color: edgeStrokeColor(sh.rel.type),
            dashed: sh.rel.type === 'competes_with',
            directed: false,
          });
        });
      }

      const canvasH = normalizeVerticalBounds(540);
      return {
        cards,
        cardEdges,
        canvasW: hasFarRight ? 1390 : 1080,
        canvasH,
      };
    }

    // Scope 2: People, Organisations, Regulators & Acquaintances Network (Clean Structured Columns by Type!)
    if (scope === 'entities') {
      const activeEntityNames = new Set<string>();
      for (const rel of entityRelations) {
        activeEntityNames.add(rel.sourceEntity);
        activeEntityNames.add(rel.targetEntity);
      }
      // Windowed events rarely reach three links, so include every entity on a visible event.
      for (const p of entityProfiles) {
        if ((entityEventCounts.get(p.name.toLowerCase())?.length ?? 0) >= 1) {
          activeEntityNames.add(p.name);
        }
      }
      for (const ev of windowedEvents) {
        for (const name of ev.entities) activeEntityNames.add(name);
      }

      const grouped: Record<EntityKind, string[]> = {
        person: [],
        organisation: [],
        regulator: [],
        market_group: [],
      };

      for (const name of activeEntityNames) {
        const prof = profileMap.get(name.toLowerCase());
        const eType: EntityKind = prof?.entityType ?? 'organisation';
        if (entityFilter !== 'all' && eType !== entityFilter) continue;
        grouped[eType].push(prof?.name ?? name);
      }

      // Sort each column by number of links + event count descending
      const sortByWeight = (list: string[]) =>
        list
          .sort((a, b) => {
            const aRel = entityRelations.filter(
              (r) =>
                r.sourceEntity.toLowerCase() === a.toLowerCase() ||
                r.targetEntity.toLowerCase() === a.toLowerCase()
            ).length;
            const bRel = entityRelations.filter(
              (r) =>
                r.sourceEntity.toLowerCase() === b.toLowerCase() ||
                r.targetEntity.toLowerCase() === b.toLowerCase()
            ).length;
            const aEv = entityEventCounts.get(a.toLowerCase())?.length ?? 0;
            const bEv = entityEventCounts.get(b.toLowerCase())?.length ?? 0;
            return bRel * 3 + bEv - (aRel * 3 + aEv);
          })
          .slice(0, 12);

      const cols: Array<{ title: string; x: number; items: string[] }> = [
        { title: 'People & Figures', x: 150, items: sortByWeight(grouped.person) },
        { title: 'Organisations & Firms', x: 470, items: sortByWeight(grouped.organisation) },
        {
          title: 'Regulators & Groups',
          x: 790,
          items: sortByWeight([...grouped.regulator, ...grouped.market_group]),
        },
      ].filter((c) => c.items.length > 0);

      // Re-space active columns evenly
      const colPitch = 340;
      cols.forEach((col, colIdx) => {
        const cx = 165 + colIdx * colPitch;
        col.items.forEach((name, rowIdx) => {
          const isFocus =
            selectedEntityName !== null &&
            selectedEntityName.toLowerCase() === name.toLowerCase();
          registerCard(makeEntityCard(name, cx, 88 + rowIdx * 88, isFocus));
        });
      });

      for (const rel of entityRelations) {
        const from = cardById.get(entityNodeId(rel.sourceEntity));
        const to = cardById.get(entityNodeId(rel.targetEntity));
        if (!from || !to) continue;
        cardEdges.push({
          id: rel.id,
          from,
          to,
          type: rel.type,
          label: rel.label || RELATION_LABELS[rel.type],
          color: edgeStrokeColor(rel.type),
          dashed: rel.type === 'competes_with' || rel.type === 'acquaintance_of',
          directed: false,
        });
      }

      const maxRows = Math.max(4, ...cols.map((c) => c.items.length));
      return {
        cards,
        cardEdges,
        canvasW: Math.max(1060, cols.length * colPitch + 120),
        canvasH: Math.max(520, maxRows * 88 + 110),
      };
    }

    // Scope 3: Causal Chains (Clean Left-to-Right Topological DAG of Confirmed Contagion Sequences!)
    const causalEdges = windowedEdges.filter((e) => eventMap.has(e.source) && eventMap.has(e.target));
    const involvedIds = new Set<string>();
    for (const e of causalEdges) {
      involvedIds.add(e.source);
      involvedIds.add(e.target);
    }

    // Compute longest-path topological column (left-to-right chronology)
    const depth = new Map<string, number>();
    const sortedInvolved = Array.from(involvedIds)
      .map((id) => eventMap.get(id)!)
      .sort((a, b) => a.timestampMs - b.timestampMs);

    for (const ev of sortedInvolved) {
      depth.set(ev.id, 0);
    }
    for (let pass = 0; pass < 6; pass++) {
      for (const ed of causalEdges) {
        const dSrc = depth.get(ed.source) ?? 0;
        const dTgt = depth.get(ed.target) ?? 0;
        if (dTgt <= dSrc) {
          depth.set(ed.target, Math.min(5, dSrc + 1));
        }
      }
    }

    const byCol = new Map<number, MarketEventNode[]>();
    for (const ev of sortedInvolved) {
      const col = depth.get(ev.id) ?? 0;
      const list = byCol.get(col) ?? [];
      list.push(ev);
      byCol.set(col, list);
    }

    const colKeys = Array.from(byCol.keys()).sort((a, b) => a - b);
    const colSpacing = 314;
    const rowSpacing = 102;

    colKeys.forEach((colKey, cIdx) => {
      const list = byCol.get(colKey)!;
      const x = 175 + cIdx * colSpacing;
      list.forEach((ev, rIdx) => {
        const isFocus = ev.id === focusEventId;
        registerCard(makeEventCard(ev, x, 80 + rIdx * rowSpacing, isFocus));
      });
    });

    for (const ed of causalEdges) {
      const from = cardById.get(ed.source);
      const to = cardById.get(ed.target);
      if (!from || !to) continue;
      cardEdges.push({
        id: ed.id,
        from,
        to,
        type: ed.type,
        label: RELATION_LABELS[ed.type],
        color: edgeStrokeColor(ed.type),
        dashed: ed.type === 'preceded',
        directed: true,
      });
    }

    const maxColLen = Math.max(4, ...Array.from(byCol.values()).map((v) => v.length));
    return {
      cards,
      cardEdges,
      canvasW: Math.max(1060, colKeys.length * colSpacing + 160),
      canvasH: Math.max(540, maxColLen * rowSpacing + 100),
    };
  }, [
    scope,
    windowedEvents,
    windowedEdges,
    entityProfiles,
    entityRelations,
    selectedEventId,
    focusEventId,
    selectedEntityName,
    selectedDate,
    showDates,
    showEntities,
    entityFilter,
    eventMap,
    profileMap,
    entityEventCounts,
    events,
    edges,
    chartTicker,
  ]);

  const placed = useMemo(() => {
    if (!narrow || layout.cards.length === 0) return layout;
    const cards = layout.cards.map((card) => ({ ...card }));
    const byId = new Map(cards.map((card) => [card.id, card]));
    const sorted = [...cards].sort((a, b) => a.x - b.x || a.y - b.y);
    let y = 64;
    for (const card of sorted) {
      card.x = 220;
      card.y = y + card.h / 2;
      y += card.h + 28;
    }
    return {
      cards,
      cardEdges: layout.cardEdges.map((edge) => ({
        ...edge,
        from: byId.get(edge.from.id) ?? edge.from,
        to: byId.get(edge.to.id) ?? edge.to,
      })),
      canvasW: 440,
      canvasH: Math.max(220, y + 24),
    };
  }, [layout, narrow]);

  // Compute crisp non-overlapping bezier path between card edges
  const renderEdgePath = (edge: PositionedEdge) => {
    const { from, to } = edge;
    const dx = to.x - from.x;
    const dy = to.y - from.y;

    let sx = from.x;
    const sy = from.y;
    let tx = to.x;
    const ty = to.y;

    if (Math.abs(dx) > 40) {
      sx = dx > 0 ? from.x + from.w / 2 : from.x - from.w / 2;
      tx = dx > 0 ? to.x - to.w / 2 : to.x + to.w / 2;
      const bend = Math.min(110, Math.abs(tx - sx) * 0.45);
      const c1x = dx > 0 ? sx + bend : sx - bend;
      const c2x = dx > 0 ? tx - bend : tx + bend;
      return {
        d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${sy.toFixed(1)}, ${c2x.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
        midX: (sx + tx) / 2,
        midY: (sy + ty) / 2 - 6,
      };
    } else {
      // Same-column link (e.g., org to org in People & Orgs view): bow cleanly out to the right
      sx = from.x + from.w / 2;
      tx = to.x + to.w / 2;
      const bow = 46 + Math.min(50, Math.abs(dy) * 0.14);
      return {
        d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${(sx + bow).toFixed(1)} ${sy.toFixed(1)}, ${(tx + bow).toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
        midX: sx + bow * 0.72,
        midY: (sy + ty) / 2,
      };
    }
  };

  const viewBox = useMemo(
    () => fitGraphViewBox(placed.cards, placed.canvasW, placed.canvasH),
    [placed.cards, placed.canvasW, placed.canvasH]
  );
  const maxCanvasH = compact ? (narrow ? 480 : 430) : 560;
  const fittedH = viewBox.w > 0 ? (canvasWidth * viewBox.h) / viewBox.w : maxCanvasH;
  const viewH = Math.max(narrow ? 320 : 220, Math.min(maxCanvasH, Math.round(fittedH)));
  const viewCx = viewBox.x + viewBox.w / 2;
  const viewCy = viewBox.y + viewBox.h / 2;

  return (
    <section
      className="flex flex-col bg-surface border border-line rounded-xl overflow-hidden"
      style={{ minHeight: compact ? undefined : 680 }}
      data-testid="causal-network"
      data-min-ms={Math.round(windowMinMs)}
      data-max-ms={Math.round(windowMaxMs)}
      data-focus-event-id={focusEventId ?? ''}
    >
      {/* Institutional Graph Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-line bg-inset">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink tracking-tight">
            Knowledge & Causal Network
          </h2>
          <p className="text-xs text-muted tabular-nums min-h-8">
            {scope === 'ego'
              ? selectedEntityName
                ? `Focused on entity: ${selectedEntityName}`
                : selectedDate
                  ? `Focused on date node: ${formatShortDate(selectedDate)}`
                  : 'Click any event, person, organisation, or date card to re-center'
              : scope === 'entities'
                ? `${entityProfiles.length} tracked players · ${entityRelations.length} org/acquaintance links`
                : `${windowedEdges.length} confirmed causal links across event sequences`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Scope Mode Switcher */}
          <div className="inline-flex items-center p-0.5 bg-raised rounded-lg">
            <button
              type="button"
              onClick={() => {
                setScope('ego');
                resetView();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                scope === 'ego'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              Focused
            </button>
            <button
              type="button"
              onClick={() => {
                setScope('entities');
                resetView();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                scope === 'entities'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              People & Orgs
            </button>
            <button
              type="button"
              onClick={() => {
                setScope('chains');
                resetView();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                scope === 'chains'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Causal Chains
            </button>
          </div>

          {/* Zoom Controls */}
          <div className="inline-flex items-center border border-line rounded-lg bg-surface overflow-hidden">
            <button
              type="button"
              aria-label="Zoom out graph"
              onClick={() => setZoom((z) => stepGraphZoom(z, -1, narrow))}
              className="p-1.5 text-muted hover:bg-raised hover:text-ink"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Zoom in graph"
              onClick={() => setZoom((z) => stepGraphZoom(z, 1, narrow))}
              className="p-1.5 text-muted hover:bg-raised hover:text-ink border-l border-line"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Reset graph view"
              onClick={resetView}
              className="p-1.5 text-muted hover:bg-raised hover:text-ink border-l border-line"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
          {filtersMenu}
        </div>
      </div>

      {/* Sub-bar: Layer toggles & concise legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-line bg-surface text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {scope === 'ego' && (
            <>
              <button
                type="button"
                onClick={() => setShowDates((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                  showDates
                    ? 'bg-raised border-line text-ink'
                    : 'bg-surface border-line text-muted'
                }`}
              >
                <Calendar className="w-3 h-3" />
                Date Nodes
              </button>
              <button
                type="button"
                onClick={() => setShowEntities((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                  showEntities
                    ? 'bg-raised border-line text-ink'
                    : 'bg-surface border-line text-muted'
                }`}
              >
                <Building2 className="w-3 h-3" />
                Orgs & People
              </button>
            </>
          )}

          {scope === 'entities' && (
            <div className="flex items-center gap-1">
              {(
                [
                  { key: 'all', label: 'All Types' },
                  { key: 'person', label: 'People' },
                  { key: 'organisation', label: 'Organisations' },
                  { key: 'regulator', label: 'Regulators' },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setEntityFilter(item.key)}
                  className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    entityFilter === item.key
                      ? 'bg-brand text-white border border-brand-border'
                      : 'text-muted hover:bg-raised'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {scope === 'chains' && (
            <span className="text-[11px] text-muted">
              Chronological left-to-right sequence · drag or swipe to pan
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-[#BE123C]" />
            Triggered / Competes
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-[#60A5FA]" />
            Affiliated Org
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-[#2DD4BF]" />
            Countered / Partners
          </span>
        </div>
      </div>

      {/* Crisp Pan & Zoom Architectural SVG Canvas */}
      <div
        ref={canvasRef}
        data-testid="causal-network-stage"
        data-zoom={zoom.toFixed(2)}
        data-pan-x={String(Math.round(pan.x))}
        data-pan-y={String(Math.round(pan.y))}
        className="relative w-full overflow-hidden bg-inset cursor-grab active:cursor-grabbing select-none touch-none"
        style={{ height: `${viewH}px`, touchAction: 'none' }}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          movedRef.current = false;
          if (pointersRef.current.size >= 2) {
            const pts = [...pointersRef.current.values()];
            pinchRef.current = {
              distance: pointerDistance(pts[0]!, pts[1]!),
              zoom: zoomRef.current,
            };
            dragRef.current = null;
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
          dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            origX: panRef.current.x,
            origY: panRef.current.y,
          };
        }}
        onPointerMove={(e) => {
          if (!pointersRef.current.has(e.pointerId)) return;
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pinchRef.current && pointersRef.current.size >= 2) {
            const pts = [...pointersRef.current.values()];
            setZoom(
              pinchGraphZoom(
                pinchRef.current.zoom,
                pinchRef.current.distance,
                pointerDistance(pts[0]!, pts[1]!),
                narrow
              )
            );
            movedRef.current = true;
            return;
          }
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== e.pointerId) return;
          if (!graphPanMoved(drag.startX, drag.startY, e.clientX, e.clientY)) return;
          movedRef.current = true;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          setPan({
            x: drag.origX + (e.clientX - drag.startX),
            y: drag.origY + (e.clientY - drag.startY),
          });
        }}
        onPointerUp={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
        }}
        onPointerCancel={(e) => {
          pointersRef.current.delete(e.pointerId);
          pinchRef.current = null;
          dragRef.current = null;
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
          preserveAspectRatio="xMidYMid meet"
          className="block"
          data-testid="causal-network-canvas"
        >
          <defs>
            {/* Subtle architectural dot grid */}
            <pattern id="archGrid" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.8" fill="#8B9AAB" opacity="0.65" />
            </pattern>
            <marker
              id="arrowRose"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#BE123C" />
            </marker>
            <marker
              id="arrowTeal"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#2DD4BF" />
            </marker>
            <marker
              id="arrowSlate"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#9AA8B8" />
            </marker>
          </defs>

          <rect
            x={viewBox.x}
            y={viewBox.y}
            width={viewBox.w}
            height={viewBox.h}
            fill="url(#archGrid)"
          />

          <g
            transform={`translate(${viewCx * (1 - zoom) + pan.x}, ${viewCy * (1 - zoom) + pan.y}) scale(${zoom})`}
          >
            {/* Column Headers in Entities mode */}
            {scope === 'entities' && !narrow && (
              <g pointerEvents="none" className="font-mono text-[10px] uppercase tracking-wider fill-muted">
                <text x={165} y={26} textAnchor="middle">
                  People & Figures
                </text>
                <text x={505} y={26} textAnchor="middle">
                  Organisations & Firms
                </text>
                <text x={845} y={26} textAnchor="middle">
                  Regulators & Market Groups
                </text>
              </g>
            )}

            {/* Edges */}
            {placed.cardEdges.map((edge) => {
              const { d, midX, midY } = renderEdgePath(edge);
              const isHighlighted =
                hoveredEdgeId === edge.id ||
                edge.from.isFocus ||
                edge.to.isFocus ||
                (hoveredEventId !== null &&
                  (edge.from.id === hoveredEventId || edge.to.id === hoveredEventId));

              const markerEnd = edge.directed
                ? edge.color === '#BE123C' || edge.color === '#9F1239'
                  ? 'url(#arrowRose)'
                  : edge.color === '#2DD4BF'
                    ? 'url(#arrowTeal)'
                    : 'url(#arrowSlate)'
                : undefined;

              const showLabel =
                !narrow &&
                (scope === 'ego' ||
                  hoveredEdgeId === edge.id ||
                  (scope === 'entities' && (edge.from.isFocus || edge.to.isFocus)));

              return (
                <g
                  key={edge.id}
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId(null)}
                >
                  {/* Wider invisible hit target */}
                  <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
                  <path
                    d={d}
                    fill="none"
                    stroke={edge.color}
                    strokeWidth={isHighlighted ? 1.7 : 1.15}
                    strokeOpacity={
                      scope === 'ego' ? 0.88 : isHighlighted ? 0.92 : 0.42
                    }
                    strokeDasharray={edge.dashed ? '4 3' : undefined}
                    markerEnd={markerEnd}
                  />
                  {showLabel && (
                    <text
                      x={midX}
                      y={midY}
                      textAnchor="middle"
                      className="font-mono text-[9.5px] font-medium fill-muted"
                      style={{
                        paintOrder: 'stroke',
                        stroke: '#1A2028',
                        strokeWidth: 4,
                        strokeLinejoin: 'round',
                      }}
                    >
                      {truncateCardText(edge.label, 22)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Architectural Cards (Zero Overlapping Circles!) */}
            {placed.cards.map((card) => {
              const left = card.x - card.w / 2;
              const top = card.y - card.h / 2;
              const isHovered = card.kind === 'event' && hoveredEventId === card.id;
              const titleLines = wrapCardTitleLines(
                card.title,
                cardTitleLineChars(card.w),
                card.kind === 'event' && card.isFocus ? 4 : 2
              );

              const cardBg =
                card.isFocus
                  ? '#2A313B'
                  : card.kind === 'date'
                    ? '#252C36'
                    : card.kind === 'entity'
                      ? ENTITY_TYPE_STYLE[card.entityType ?? 'organisation'].bg
                      : '#252C36';

              const borderColor = card.isFocus
                ? card.accentColor
                : isHovered
                  ? '#F3F6FA'
                  : '#8B9AAB';
              const eventTip =
                card.kind === 'event' && card.eventRef
                  ? moverShortTooltip(card.eventRef)
                  : undefined;

              return (
                <g
                  key={card.id}
                  className="cursor-pointer"
                  data-testid={
                    card.kind === 'date'
                      ? 'date-node'
                      : card.kind === 'event'
                        ? card.isFocus
                          ? 'network-focus-event'
                          : 'network-event'
                        : undefined
                  }
                  data-date={card.kind === 'date' ? card.dateStr : undefined}
                  data-event-id={card.kind === 'event' ? card.id : undefined}
                  data-event-ms={card.kind === 'event' ? card.eventRef?.timestampMs : undefined}
                  onMouseEnter={() => {
                    if (card.kind === 'event') onHoverEvent(card.id);
                  }}
                  onMouseLeave={() => {
                    if (card.kind === 'event') onHoverEvent(null);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (movedRef.current) return;
                    if (card.kind === 'event') {
                      onSelectEvent(card.id);
                      if (scope !== 'ego') setScope('ego');
                      resetView();
                    } else if (card.kind === 'entity' && card.entityName) {
                      onSelectEntity(card.entityName);
                      if (scope !== 'ego') setScope('ego');
                      resetView();
                    } else if (card.kind === 'date' && card.dateStr) {
                      onSelectDate(card.dateStr);
                      if (scope !== 'ego') setScope('ego');
                      resetView();
                    }
                  }}
                >
                  {eventTip ? <title>{eventTip}</title> : null}
                  {/* Subtle drop shadow for focused card only */}
                  {card.isFocus && (
                    <rect
                      x={left + 2}
                      y={top + 3}
                      width={card.w}
                      height={card.h}
                      rx={6}
                      fill="#0B1016"
                      opacity={0.07}
                    />
                  )}
                  <rect
                    x={left}
                    y={top}
                    width={card.w}
                    height={card.h}
                    rx={card.kind === 'entity' && card.entityType === 'person' ? 10 : 5}
                    fill={cardBg}
                    stroke={borderColor}
                    strokeWidth={card.isFocus ? 2 : 1.1}
                  />
                  {/* Micro top-left category indicator dot */}
                  <rect
                    x={left + 11}
                    y={top + 11}
                    width={6}
                    height={6}
                    rx={1.5}
                    fill={card.accentColor}
                  />
                  {/* Prominent Date (for Events) or Entity Type Tag */}
                  <text
                    x={left + 22}
                    y={top + 17}
                    className={`font-mono text-[10px] font-semibold tracking-tight ${
                      card.kind === 'event' ? 'fill-muted' : 'uppercase tracking-wider fill-muted'
                    }`}
                  >
                    {card.tag}
                  </text>
                  {/* Right metric (BTC 24h delta or event count) */}
                  {card.metaRight && (
                    <text
                      x={left + card.w - 11}
                      y={top + 17}
                      textAnchor="end"
                      className={`font-mono text-[10px] font-semibold tabular-nums ${
                        card.metaRightTone === 'neg'
                          ? 'fill-[#FDA4AF]'
                          : card.metaRightTone === 'pos'
                            ? 'fill-link'
                            : 'fill-muted'
                      }`}
                    >
                      {card.metaRight}
                    </text>
                  )}

                  {/* Card title wraps to the card width; the focused event can use extra lines. */}
                  {titleLines.map((line, idx) => (
                    <text
                      key={`${card.id}-title-${idx}`}
                      x={left + 11}
                      y={top + 35 + idx * 14}
                      className={
                        idx === 0
                          ? `text-[11.5px] ${card.isFocus ? 'font-bold fill-ink' : 'font-semibold fill-ink'}`
                          : 'text-[11px] font-medium fill-muted'
                      }
                    >
                      {line}
                    </text>
                  ))}

                  {/* Footer Subtitle (well below line 2 with generous breathing room) */}
                  <text
                    x={left + 11}
                    y={top + card.h - 10}
                    className="font-mono text-[9.5px] fill-muted"
                  >
                    {truncateCardText(card.subtitle, cardTitleLineChars(card.w, 9.5))}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-muted border-t border-line bg-surface">
        <User className="w-3 h-3 text-link" />
        <span>Click any card to pivot network · Drag or swipe to pan · Pinch to zoom</span>
      </div>
    </section>
  );
};
