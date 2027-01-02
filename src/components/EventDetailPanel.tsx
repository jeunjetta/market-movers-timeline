import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Calendar,
  ExternalLink,
  GitCompare,
  Link2,
  Plus,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  categoryMeta,
  RELATION_LABELS,
  type DiscoveredLink,
  type DisplayTimezone,
  type EntityProfile,
  type EntityRelation,
  type EventVerificationCheck,
  type MarketEventNode,
  type MarketGraphEdge,
  type PricePoint,
} from '../types/market-graph';
import {
  eventEasternDate,
  formatBtcPrice,
  formatEventTime,
  formatPct,
  formatShortDate,
  getEventPriceWindow,
} from '../lib/graph-analytics';
import { formatSydneyClock } from '../lib/time-format';
import { moverLongText, moverShortText, moverShortTooltip } from '../lib/mover-text';
import { confidenceWords, storyLinkedMovers, storyReading } from '../lib/story-reading';
import { showsExpectedBadge } from '../lib/v3-dataset-map';
import { chartCatalystMove } from '../lib/chart-catalyst';
import { LedUpToList } from './LedUpToList';
import { EventCommentForm } from './EventCommentForm';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpectedBadge } from './ExpectedBadge';

export interface EventDetailPanelProps {
  selectedEvent: MarketEventNode | null;
  selectedEntityName: string | null;
  selectedDate: string | null;
  selectedGroupId?: string | null;
  allEvents: readonly MarketEventNode[];
  edges: readonly MarketGraphEdge[];
  entityProfiles: readonly EntityProfile[];
  entityRelations: readonly EntityRelation[];
  prices: readonly PricePoint[];
  timezone: DisplayTimezone;
  compareEventIds: readonly string[];
  discoveredLinks: readonly DiscoveredLink[];
  onSelectEvent: (id: string) => void;
  onSelectEntity: (name: string) => void;
  onSelectDate: (date: string) => void;
  onToggleCompare: (id: string) => void;
  onClearCompare: () => void;
  onCreateLink: (payload: {
    source: string;
    target: string;
    type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
    label: string;
  }) => Promise<void>;
  onDeleteLink: (edgeId: string) => Promise<void>;
  onDeleteEvent: (eventId: string) => Promise<void>;
  onCreateEntityRelation: (payload: {
    sourceEntity: string;
    targetEntity: string;
    type: 'affiliated_with' | 'acquaintance_of' | 'competes_with' | 'collaborates_with';
    label: string;
  }) => Promise<void>;
  onDeleteEntityRelation: (id: string) => Promise<void>;
  onSubmitComment?: (eventId: string, text: string) => Promise<void>;
  /** True only for a signed-in visitor. Hides the causal-link form and trash icons. */
  canMutate?: boolean;
  /** Page-load clock. The Expected badge uses this instant for the life of the page. */
  clockMs?: number;
  /** Price and 24h change follow the charted asset. */
  chartTicker?: string;
  /** Earlier causes of the selected event (#176). */
  ledUpToEvents?: readonly MarketEventNode[];
  /** Live groups, used to keep the story why-line on the smallest group. */
  eventGroups?: readonly { id?: string; shortText?: string; memberIds: readonly string[] }[];
}

function formatVerificationTime(check: EventVerificationCheck, timezone: DisplayTimezone): string {
  if (timezone === 'AEDT') return formatSydneyClock(check.verifiedAtMs);
  if (timezone === 'UTC') return check.verifiedAt;
  return check.displayTimeEt;
}

function storyClassWords(conclusion: EventVerificationCheck['conclusion']): string {
  if (conclusion === 'confirmed') return 'Checked and confirmed';
  if (conclusion === 'refuted') return 'Checked and not supported';
  if (conclusion === 'inconclusive') return 'Checked, still unclear';
  if (conclusion === 'pending') return 'Check still open';
  return 'Not checked yet';
}

function bounceWords(bounce: 'yes' | 'partial' | 'no'): string {
  if (bounce === 'yes') return 'price came back';
  if (bounce === 'partial') return 'price partly came back';
  return 'price did not come back';
}

function VerificationCheckLine({
  check,
  timezone,
}: {
  check: EventVerificationCheck;
  timezone: DisplayTimezone;
}) {
  return (
    <p className="text-xs text-ink leading-relaxed">
      <span className="font-semibold text-ink">{check.verifierName}</span>
      {', '}
      <span>{storyClassWords(check.conclusion)}</span>
      {confidenceWords(check.confidence) ? (
        <>
          {', '}
          <span>{confidenceWords(check.confidence)}</span>
        </>
      ) : null}
      {', '}
      <span className="font-mono tabular-nums text-muted">{formatVerificationTime(check, timezone)}</span>
      {check.shortText ? (
        <>
          {', '}
          <span>{check.shortText}</span>
        </>
      ) : null}
    </p>
  );
}

const MiniWindowSparkline: React.FC<{
  prices: readonly PricePoint[];
  timestampMs: number;
  color: string;
}> = ({ prices, timestampMs, color }) => {
  const { points } = useMemo(
    () => getEventPriceWindow(prices, timestampMs, 4, 4),
    [prices, timestampMs]
  );

  if (points.length < 2) {
    return (
      <div className="h-[46px] flex items-center text-[10.5px] font-mono text-muted">
        Upcoming / outside Coinbase BTC window
      </div>
    );
  }

  const w = 180;
  const h = 46;
  const minP = Math.min(...points.map((p) => p.pctFromEvent), -2);
  const maxP = Math.max(...points.map((p) => p.pctFromEvent), 2);
  const spanP = Math.max(2, maxP - minP);
  const minHr = points[0]!.hourOffset;
  const maxHr = points[points.length - 1]!.hourOffset;
  const spanHr = Math.max(1, maxHr - minHr);

  const mapX = (hr: number) => 4 + ((hr - minHr) / spanHr) * (w - 8);
  const mapY = (pct: number) => h - 6 - ((pct - minP) / spanP) * (h - 12);

  const pathD = points
    .map(
      (pt, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapX(pt.hourOffset).toFixed(1)} ${mapY(pt.pctFromEvent).toFixed(1)}`
    )
    .join(' ');
  const zeroX = mapX(0);
  const zeroY = mapY(0);

  return (
    <svg width={w} height={h} className="block overflow-visible">
      <line x1={4} x2={w - 4} y1={zeroY} y2={zeroY} stroke="#8B9AAB" strokeDasharray="2 2" />
      <line x1={zeroX} x2={zeroX} y1={2} y2={h - 2} stroke="#C5D0DC" strokeDasharray="2 2" />
      <path d={pathD} fill="none" stroke={color} strokeWidth={1.7} strokeLinejoin="round" />
      <circle cx={zeroX} cy={zeroY} r={2.8} fill={color} stroke="#1A2028" strokeWidth={1.2} />
    </svg>
  );
};

export const EventDetailPanel: React.FC<EventDetailPanelProps> = ({
  selectedEvent,
  selectedEntityName,
  selectedDate,
  selectedGroupId = null,
  allEvents,
  edges,
  entityProfiles,
  entityRelations,
  prices,
  timezone,
  compareEventIds,
  discoveredLinks,
  onSelectEvent,
  onSelectEntity,
  onSelectDate,
  onToggleCompare,
  onClearCompare,
  onCreateLink,
  onDeleteLink,
  onDeleteEvent,
  onCreateEntityRelation,
  onDeleteEntityRelation,
  onSubmitComment,
  canMutate = false,
  clockMs,
  chartTicker = 'BTC-USD',
  ledUpToEvents = [],
  eventGroups = [],
}) => {
  const [mountedClockMs] = useState(() => Date.now());
  const pageClockMs = clockMs ?? mountedClockMs;
  // Event causal link creation state
  const [linkTargetId, setLinkTargetId] = useState<string>('');
  const [linkDirection, setLinkDirection] = useState<'outgoing' | 'incoming'>('outgoing');
  const [linkType, setLinkType] = useState<'triggered' | 'amplified' | 'preceded' | 'mitigated'>(
    'triggered'
  );
  const [linkLabel, setLinkLabel] = useState<string>('');
  const [submittingLink, setSubmittingLink] = useState(false);

  // Entity-to-entity relation creation state
  const [relTargetEntity, setRelTargetEntity] = useState<string>('');
  const [relType, setRelType] = useState<
    'affiliated_with' | 'acquaintance_of' | 'competes_with' | 'collaborates_with'
  >('affiliated_with');
  const [relLabel, setRelLabel] = useState<string>('');
  const [submittingRel, setSubmittingRel] = useState(false);

  const eventMap = useMemo(() => new Map(allEvents.map((e) => [e.id, e])), [allEvents]);
  const chartedIsBtc = chartTicker === 'BTC-USD';
  const compareEvents = useMemo(
    () =>
      compareEventIds.map((id) => eventMap.get(id)).filter((e): e is MarketEventNode => Boolean(e)),
    [compareEventIds, eventMap]
  );

  const allEntityNames = useMemo(() => {
    const set = new Set<string>();
    entityProfiles.forEach((p) => set.add(p.name));
    allEvents.forEach((e) => e.entities.forEach((ent) => set.add(ent)));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [entityProfiles, allEvents]);

  // 1. SIDE-BY-SIDE COMPARISON MODE (when 2+ events are pinned)
  if (compareEvents.length >= 2) {
    return (
      <aside className="bg-surface border border-line rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-inset">
          <div className="flex items-center gap-2">
            <GitCompare className="w-4 h-4 text-link" />
            <h2 className="text-sm font-semibold text-ink">
              Side-by-Side Event Comparison ({compareEvents.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClearCompare}
            className="text-xs font-medium text-muted hover:text-ink"
          >
            Clear pinned
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-line">
          {compareEvents.map((ev) => {
            const cat = categoryMeta(ev.category);
            return (
              <div key={ev.id} className="p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted mb-1">
                    <span className="font-mono tabular-nums">{formatEventTime(ev, timezone)}</span>
                    <button
                      type="button"
                      onClick={() => onToggleCompare(ev.id)}
                      aria-label="Remove from comparison"
                      className="text-muted hover:text-ink"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectEvent(ev.id)}
                    className="text-left text-sm font-semibold text-ink hover:text-link leading-snug"
                    title={moverShortTooltip(ev)}
                  >
                    {moverShortText(ev)}
                  </button>
                  <p className="text-xs text-muted mt-1 leading-relaxed">{moverLongText(ev)}</p>
                </div>

                <div className="space-y-2.5 pt-2.5 border-t border-line">
                  {(() => {
                    const move = chartCatalystMove(ev, chartTicker, edges, allEvents);
                    if (!move) return null;
                    return (
                  <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                    {move.price != null && (
                    <div>
                      <span className="block text-[10px] font-sans text-muted">
                        {chartedIsBtc ? 'BTC Spot' : `${chartTicker} Spot`}
                      </span>
                      <span className="font-semibold text-ink">
                        {formatBtcPrice(move.price)}
                      </span>
                    </div>
                    )}
                    {chartedIsBtc && ev.btcMove1hPct !== null && (
                      <div>
                        <span className="block text-[10px] font-sans text-muted">1h Move</span>
                        <span
                          className={`font-semibold ${
                            ev.btcMove1hPct < 0
                              ? 'move-loss'
                              : ev.btcMove1hPct > 0
                                ? 'text-link'
                                : 'text-muted'
                          }`}
                        >
                          {formatPct(ev.btcMove1hPct)}
                        </span>
                      </div>
                    )}
                    {move.pct !== null && (
                      <div>
                        <span className="block text-[10px] font-sans text-muted">24h Move</span>
                        <span
                          className={`font-semibold ${
                            move.pct < 0
                              ? 'move-loss'
                              : move.pct > 0
                                ? 'text-link'
                                : 'text-muted'
                          }`}
                        >
                          {formatPct(move.pct)}
                        </span>
                      </div>
                    )}
                  </div>
                    );
                  })()}
                  <div>
                    <span className="block text-[10px] text-muted mb-1">
                      BTC price, 4 days before and after
                    </span>
                    <MiniWindowSparkline
                      prices={prices}
                      timestampMs={ev.timestampMs}
                      color={cat.color}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </aside>
    );
  }

  // 2. ENTITY / ORGANISATION / PERSON / ACQUAINTANCE INSPECTOR
  if (selectedEntityName) {
    const lower = selectedEntityName.toLowerCase();
    const profile = entityProfiles.find((p) => p.name.toLowerCase() === lower);
    const linkedRelations = entityRelations.filter(
      (r) => r.sourceEntity.toLowerCase() === lower || r.targetEntity.toLowerCase() === lower
    );
    const linkedEvents = allEvents
      .filter((e) => e.entities.some((ent) => ent.toLowerCase() === lower))
      .sort((a, b) => b.timestampMs - a.timestampMs);

    const handleAddRel = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!relTargetEntity.trim()) return;
      setSubmittingRel(true);
      try {
        await onCreateEntityRelation({
          sourceEntity: profile?.name ?? selectedEntityName,
          targetEntity: relTargetEntity.trim(),
          type: relType,
          label: relLabel.trim() || RELATION_LABELS[relType],
        });
        setRelTargetEntity('');
        setRelLabel('');
      } catch {
        // The page status line reports the reason.
      } finally {
        setSubmittingRel(false);
      }
    };

    return (
      <aside className="bg-surface border border-line rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-line bg-inset">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono uppercase tracking-wider text-muted mb-1">
            <span className="inline-flex items-center gap-1.5 text-link font-semibold">
              {profile?.entityType === 'person' ? (
                <User className="w-3.5 h-3.5" />
              ) : (
                <Building2 className="w-3.5 h-3.5" />
              )}
              {profile?.entityType?.replace('_', ' ') ?? 'Organisation / Player'}
            </span>
            <span>{linkedEvents.length} events</span>
          </div>
          <h2 className="text-base font-bold text-ink tracking-tight">
            {profile?.name ?? selectedEntityName}
          </h2>
          {profile?.role && <p className="text-xs text-muted mt-0.5">{profile.role}</p>}
        </div>

        <div className="p-4 space-y-5 overflow-y-auto max-h-[680px]">
          {/* Linked Organisations, People & Acquaintances */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted mb-2">
              Organisations, Acquaintances & Rivals ({linkedRelations.length})
            </h3>
            {linkedRelations.length === 0 ? (
              <p className="text-xs text-muted">
                No direct organisation or acquaintance links yet. Add one below to enrich the
                network.
              </p>
            ) : (
              <div className="space-y-1.5">
                {linkedRelations.map((rel) => {
                  const isSource = rel.sourceEntity.toLowerCase() === lower;
                  const other = isSource ? rel.targetEntity : rel.sourceEntity;
                  return (
                    <div
                      key={rel.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-line bg-inset"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectEntity(other)}
                        className="text-left min-w-0 flex-1"
                      >
                        <span className="block break-words text-xs font-semibold text-ink hover:text-link">
                          {other}
                        </span>
                        <span className="block text-[11px] text-muted">
                          {RELATION_LABELS[rel.type]} · {rel.label}
                        </span>
                      </button>
                      {canMutate && (
                        <button
                          type="button"
                          aria-label="Remove entity link"
                          onClick={() => onDeleteEntityRelation(rel.id)}
                          className="p-1 text-muted hover:text-link"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {canMutate && (
            <form
              onSubmit={handleAddRel}
              className="mt-3 p-3 rounded-lg border border-line bg-inset space-y-2"
            >
              <span className="block text-[11px] font-semibold text-ink">
                Link to Organisation or Acquaintance
              </span>
              <div className="grid grid-cols-1 gap-2">
                <input
                  type="text"
                  list="entity-suggestions"
                  value={relTargetEntity}
                  onChange={(e) => setRelTargetEntity(e.target.value)}
                  placeholder="Pick or type person / organisation..."
                  className="w-full px-2.5 py-1.5 text-xs bg-surface border border-line rounded-md text-ink focus:outline-none focus:border-brand-border"
                />
                <datalist id="entity-suggestions">
                  {allEntityNames
                    .filter((n) => n.toLowerCase() !== lower)
                    .map((n) => (
                      <option key={n} value={n} />
                    ))}
                </datalist>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={relType}
                    onChange={(e) =>
                      setRelType(
                        e.target.value as
                          | 'affiliated_with'
                          | 'acquaintance_of'
                          | 'competes_with'
                          | 'collaborates_with'
                      )
                    }
                    className="px-2 py-1.5 text-xs bg-surface border border-line rounded-md text-ink"
                  >
                    <option value="affiliated_with">Affiliated With</option>
                    <option value="acquaintance_of">Acquaintance / Connected</option>
                    <option value="collaborates_with">Partners / Deals</option>
                    <option value="competes_with">Competes / Rivals</option>
                  </select>
                  <input
                    type="text"
                    value={relLabel}
                    onChange={(e) => setRelLabel(e.target.value)}
                    placeholder="Role / note (optional)"
                    className="px-2.5 py-1.5 text-xs bg-surface border border-line rounded-md text-ink"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingRel || !relTargetEntity.trim()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-brand text-white border border-brand-border rounded-md hover:bg-brand-hover disabled:bg-raised disabled:text-muted disabled:border-line"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save Network Connection
                </button>
              </div>
            </form>
            )}
          </div>

          {/* Events involving this Entity */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted mb-2">
              Linked Market Events ({linkedEvents.length})
            </h3>
            <div className="space-y-2">
              {linkedEvents.slice(0, 14).map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onSelectEvent(ev.id)}
                  className="w-full text-left p-2.5 rounded-lg border border-line hover:border-brand-border bg-surface transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-muted mb-0.5">
                    <span>{formatShortDate(eventEasternDate(ev))}</span>
                    {(() => {
                      const move = chartCatalystMove(ev, chartTicker, edges, allEvents);
                      if (!move || (move.pct == null && move.price == null)) return null;
                      return (
                    <span
                      className={
                        (move.pct ?? 0) < 0
                          ? 'move-loss font-semibold'
                          : (move.pct ?? 0) > 0
                            ? 'text-link font-semibold'
                            : ''
                      }
                    >
                      {move.pct !== null
                        ? `${formatPct(move.pct)} (24h)`
                        : formatBtcPrice(move.price)}
                    </span>
                      );
                    })()}
                  </div>
                  <span
                    className="block text-xs font-semibold text-ink leading-snug"
                    title={moverShortTooltip(ev)}
                  >
                    {moverShortText(ev)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // 3. GROUP INSPECTOR — short titles only. Long text stays on a child story.
  if (selectedGroupId && !selectedDate) {
    const group = eventGroups.find((item) => 'id' in item && item.id === selectedGroupId);
    const memberIds = new Set(group && 'memberIds' in group ? group.memberIds : []);
    const members = allEvents
      .filter((event) => memberIds.has(event.id))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    const label =
      group && 'shortText' in group && typeof group.shortText === 'string' && group.shortText
        ? group.shortText
        : 'Selected group';
    return (
      <aside className="bg-surface border border-line rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-line bg-inset">
          <h2 className="text-base font-bold text-ink">{label}</h2>
          <p className="text-xs text-muted">
            {members.length} {members.length === 1 ? 'event' : 'events'} in this group
          </p>
        </div>
        <div className="p-4 space-y-2 overflow-y-auto max-h-[680px]">
          {members.map((event) => (
            <button
              key={event.id}
              type="button"
              onClick={() => onSelectEvent(event.id)}
              className="w-full text-left px-3 py-2 rounded-lg border border-line hover:border-brand-border bg-surface"
            >
              <span className="block text-xs text-ink">{moverShortText(event)}</span>
            </button>
          ))}
        </div>
      </aside>
    );
  }

  // 4. DATE NODE INSPECTOR
  if (selectedDate) {
    const dayEvents = allEvents
      .filter((e) => eventEasternDate(e) === selectedDate)
      .sort((a, b) => a.timestampMs - b.timestampMs);

    return (
      <aside className="bg-surface border border-line rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-line bg-inset">
          <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-muted mb-1">
            <Calendar className="w-3.5 h-3.5 text-link" />
            Date Graph Node
          </div>
          <h2 className="text-base font-bold text-ink">{formatShortDate(selectedDate)}</h2>
          <p className="text-xs text-muted">
            {dayEvents.length} {dayEvents.length === 1 ? 'event' : 'events'} recorded on this US
            Eastern date
          </p>
        </div>

        <div className="p-4 space-y-2.5 overflow-y-auto max-h-[680px]">
          {dayEvents.map((ev) => (
            <button
              key={ev.id}
              type="button"
              onClick={() => onSelectEvent(ev.id)}
              className="w-full text-left p-3 rounded-lg border border-line hover:border-brand-border bg-surface transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-muted mb-1">
                <span>{formatEventTime(ev, timezone)}</span>
                {(() => {
                  const move = chartCatalystMove(ev, chartTicker, edges, allEvents);
                  if (!move || (move.pct == null && move.price == null)) return null;
                  return (
                <span
                  className={
                    (move.pct ?? 0) < 0
                      ? 'move-loss font-semibold'
                      : (move.pct ?? 0) > 0
                        ? 'text-link font-semibold'
                        : ''
                  }
                >
                  {move.price != null ? formatBtcPrice(move.price) : ''}
                  {move.pct === null ? '' : `${move.price != null ? ' · ' : ''}${formatPct(move.pct)}`}
                </span>
                  );
                })()}
              </div>
              <p
                className="text-xs font-semibold text-ink leading-snug"
                title={moverShortTooltip(ev)}
              >
                {moverShortText(ev)}
              </p>
              <p className="text-[11px] text-muted mt-1" title={moverLongText(ev) || undefined}>
                {moverLongText(ev)}
              </p>
            </button>
          ))}
        </div>
      </aside>
    );
  }

  // 4. EVENT INSPECTOR (DEFAULT)
  if (!selectedEvent) {
    return (
      <aside className="bg-surface border border-line rounded-xl p-5 text-sm text-muted">
        Select any event on the BTC timeline or any card in the network graph to inspect market
        impact, linked organisations, and causal sequences.
      </aside>
    );
  }

  const earlierChecks = (selectedEvent.verificationHistory ?? []).filter(
    (check) => check.id !== selectedEvent.latestVerification?.id
  );
  const cat = categoryMeta(selectedEvent.category);
  const selectedMove = chartCatalystMove(selectedEvent, chartTicker, edges, allEvents);
  const openedTitle = moverShortText(selectedEvent);
  const openedLong = moverLongText(selectedEvent);
  const reading = storyReading({
    event: selectedEvent,
    linked: storyLinkedMovers(selectedEvent.id, ledUpToEvents, eventGroups),
    nowMs: pageClockMs ?? selectedEvent.timestampMs,
  });
  const isCompared = compareEventIds.includes(selectedEvent.id);
  const incoming = edges.filter((e) => e.target === selectedEvent.id && eventMap.has(e.source));
  const outgoing = edges.filter((e) => e.source === selectedEvent.id && eventMap.has(e.target));

  const relevantDiscovered = discoveredLinks.filter(
    (d) => d.sourceEventId === selectedEvent.id || d.targetEventId === selectedEvent.id
  );

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkTargetId) return;
    setSubmittingLink(true);
    try {
      await onCreateLink({
        source: linkDirection === 'outgoing' ? selectedEvent.id : linkTargetId,
        target: linkDirection === 'outgoing' ? linkTargetId : selectedEvent.id,
        type: linkType,
        label: linkLabel.trim() || RELATION_LABELS[linkType],
      });
      setLinkTargetId('');
      setLinkLabel('');
    } catch {
      // The page status line reports the reason.
    } finally {
      setSubmittingLink(false);
    }
  };

  return (
    <aside className="bg-surface border border-line rounded-xl overflow-hidden flex flex-col">
      {/* Event Header */}
      <div className="px-4 py-3.5 border-b border-line bg-inset">
        <div className="flex items-center justify-end gap-2 text-[11px] text-muted mb-1.5">
          <button
            type="button"
            onClick={() => onToggleCompare(selectedEvent.id)}
            className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${
              isCompared
                ? 'bg-brand text-white border-brand-border'
                : 'bg-surface text-muted border-line hover:border-brand-border'
            }`}
          >
            {isCompared ? 'Pinned' : 'Compare'}
          </button>
        </div>

        <h2 className="break-words text-[15px] font-bold text-ink leading-snug tracking-tight">
          {openedTitle}
        </h2>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-[11px] font-mono text-muted tabular-nums">
          <button
            type="button"
            onClick={() => onSelectDate(eventEasternDate(selectedEvent))}
            className="inline-flex items-center gap-1 hover:text-link underline decoration-line underline-offset-2"
          >
            <Calendar className="w-3 h-3" />
            {formatEventTime(selectedEvent, timezone)}
          </button>
        </div>
      </div>

      <div className="p-4 space-y-4 overflow-y-auto max-h-[680px]">
        <div data-testid="event-story-reading">
          <h3 className="text-[11px] font-semibold text-ink">What happened</h3>
          <p className="mt-0.5 text-xs text-ink leading-relaxed">{reading.happened}</p>
          {reading.why ? (
            <>
              <h3 className="mt-2 text-[11px] font-semibold text-ink">Why the price moved</h3>
              <p className="mt-0.5 whitespace-pre-line text-xs text-ink leading-relaxed">{reading.why}</p>
            </>
          ) : null}
          {reading.takeaway ? (
            <>
              <h3 className="mt-2 text-[11px] font-semibold text-ink">What it means</h3>
              <p className="mt-0.5 text-xs text-ink leading-relaxed">{reading.takeaway}</p>
            </>
          ) : null}
        </div>
        <LedUpToList events={ledUpToEvents} timezone={timezone} onSelectEvent={onSelectEvent} />
        {/* Market Reaction Snapshot: price and 24h change only for the charted asset. */}
        {selectedMove ? (
          <div className="grid grid-cols-3 gap-2 p-3 rounded-lg bg-inset border border-line font-mono tabular-nums">
          {selectedMove.price != null && (
          <div>
            <span className="block text-[10px] font-sans uppercase tracking-wider text-muted">
              {chartedIsBtc ? 'BTC Spot' : `${chartTicker} Spot`}
            </span>
            <span className="text-sm font-bold text-ink">
              {formatBtcPrice(selectedMove.price)}
            </span>
          </div>
          )}
          {chartedIsBtc && selectedEvent.btcMove1hPct !== null && (
            <div>
              <span className="block text-[10px] font-sans uppercase tracking-wider text-muted">
                1h Move
              </span>
              <span
                className={`text-sm font-bold ${
                  selectedEvent.btcMove1hPct < 0
                    ? 'move-loss'
                    : selectedEvent.btcMove1hPct > 0
                      ? 'text-link'
                      : 'text-muted'
                }`}
              >
                {formatPct(selectedEvent.btcMove1hPct)}
              </span>
            </div>
          )}
          {selectedMove.pct !== null && (
            <div>
              <span className="block text-[10px] font-sans uppercase tracking-wider text-muted">
                24h Move
              </span>
              <span
                className={`text-sm font-bold ${
                  selectedMove.pct < 0
                    ? 'move-loss'
                    : selectedMove.pct > 0
                      ? 'text-link'
                      : 'text-muted'
                }`}
              >
                {formatPct(selectedMove.pct)}
              </span>
            </div>
          )}
          </div>
        ) : null}

        {/* Local ±4d Trajectory */}
        <div className="flex items-center justify-between gap-2 px-1">
          <div>
            <span className="block text-[11px] font-semibold text-ink">
              BTC price, 4 days before and after
            </span>
            <span className="block text-[10.5px] text-muted">
              Coinbase BTC spot around this event
            </span>
          </div>
          <MiniWindowSparkline
            prices={prices}
            timestampMs={selectedEvent.timestampMs}
            color={cat.color}
          />
        </div>

        {/* Full Spreadsheet Description */}
        {((openedLong !== openedTitle && reading.happened !== openedLong) || selectedEvent.confidenceNote) && (
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
            Event Details
          </h3>
          {openedLong !== openedTitle && reading.happened !== openedLong && (
            <p className="text-xs text-ink leading-relaxed">{openedLong}</p>
          )}
          {selectedEvent.confidenceNote && (
            <p className="text-[11px] text-muted mt-1.5 italic">
              Confidence note: {selectedEvent.confidenceNote}
            </p>
          )}
        </div>
        )}

        <details className="min-w-0" data-testid="event-details">
          <summary className="min-h-11 cursor-pointer text-xs font-medium text-ink">Details</summary>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: cat.color }}
            />
            <span className="font-semibold text-ink">{cat.label}</span>
            <span aria-hidden="true">·</span>
            <span className="capitalize">{selectedEvent.confidence}</span>
            {selectedEvent.status !== 'occurred' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono uppercase text-[10px] font-semibold text-link">
                  {selectedEvent.status}
                </span>
              </>
            )}
            {selectedEvent.isCommentary && <CommentaryBadge />}
            {showsExpectedBadge(selectedEvent.isForecast, selectedEvent.timestampMs, pageClockMs) && (
              <ExpectedBadge />
            )}
          </div>
          <p className="mt-1 font-mono text-[11px] text-muted">{selectedEvent.id}</p>
          {selectedEvent.severity !== 'unknown' && (
            <p className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-link">
              Impact {selectedEvent.severity}
            </p>
          )}
        {typeof selectedEvent.createdByName === 'string' && (
          <section aria-labelledby="event-attribution-heading" className="mt-2 min-w-0">
            <h3
              id="event-attribution-heading"
              className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5"
            >
              Attribution
            </h3>
            <p className="text-xs text-ink leading-relaxed" data-testid="event-created-by">
              Created by{' '}
              <span className="font-semibold text-ink">{selectedEvent.createdByName}</span>
            </p>
            {selectedEvent.latestVerification ? (
              <div className="mt-2" data-testid="event-latest-verification">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-link mb-1">
                  Latest check
                </p>
                <VerificationCheckLine check={selectedEvent.latestVerification} timezone={timezone} />
              </div>
            ) : (
              <p className="text-xs text-muted mt-2">No verification yet</p>
            )}
            {earlierChecks.length > 0 && (
              <details key={selectedEvent.id} className="mt-2 min-w-0">
                <summary className="cursor-pointer text-xs font-medium text-link hover:underline">
                  Earlier checks ({earlierChecks.length})
                </summary>
                <ol className="mt-2 space-y-2" data-testid="event-verification-history">
                  {earlierChecks.map((check) => (
                    <li key={check.id} className="min-w-0">
                      <VerificationCheckLine check={check} timezone={timezone} />
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>
        )}
        {onSubmitComment && (
          <EventCommentForm eventId={selectedEvent.id} onSubmitComment={onSubmitComment} />
        )}
        </details>

        {(selectedEvent.perceivedImpactPathway ||
          selectedEvent.whoBenefits ||
          (selectedEvent.actorSkews?.length ?? 0) > 0) && (
          <div className="p-3 rounded-lg bg-inset border border-line space-y-2">
            {selectedEvent.perceivedImpactPathway && (
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink mb-1">
                  Why it mattered
                </h3>
                <p className="text-xs text-ink leading-relaxed">{selectedEvent.perceivedImpactPathway}</p>
              </div>
            )}
            {selectedEvent.whoBenefits && (
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink mb-1">
                  Who benefits
                </h3>
                <p className="text-xs text-ink leading-relaxed">{selectedEvent.whoBenefits}</p>
              </div>
            )}
            {(selectedEvent.actorSkews?.length ?? 0) > 0 && (
              <p className="text-xs text-link leading-relaxed">
                {selectedEvent.actorSkews.map((item) => `${item.name}: ${item.skew}`).join(' · ')}
              </p>
            )}
          </div>
        )}
        {(selectedEvent.priceMoves ?? []).some((move) => move.priceDeltaPct !== null || move.bounceBack) && (
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5">
              Linked price moves
            </h3>
            <ul className="text-xs text-ink space-y-0.5 tabular-nums">
              {(selectedEvent.priceMoves ?? [])
                .filter((move) => move.priceDeltaPct !== null || move.bounceBack)
                .map((move) => (
                  <li key={move.id}>
                    {move.ticker}
                    {move.priceDeltaPct === null ? '' : ` ${formatPct(move.priceDeltaPct)}`}
                    {move.bounceBack ? ` · ${bounceWords(move.bounceBack)}` : ''}
                  </li>
                ))}
            </ul>
          </div>
        )}

        {/* Clickable Entities / Players (Pivot directly into Entity Network!) */}
        {selectedEvent.entities.length > 0 ? (
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5">
            Players, People & Organisations
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {selectedEvent.entities.map((ent) => {
              const prof = entityProfiles.find((p) => p.name.toLowerCase() === ent.toLowerCase());
              const relCount = entityRelations.filter(
                (r) =>
                  r.sourceEntity.toLowerCase() === ent.toLowerCase() ||
                  r.targetEntity.toLowerCase() === ent.toLowerCase()
              ).length;
              return (
                <button
                  key={ent}
                  type="button"
                  onClick={() => onSelectEntity(ent)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-line bg-surface text-ink hover:border-brand-border hover:text-link transition-colors"
                >
                  {prof?.entityType === 'person' ? (
                    <User className="w-3 h-3 text-link" />
                  ) : (
                    <Building2 className="w-3 h-3 text-link" />
                  )}
                  <span>{ent}</span>
                  {relCount > 0 && (
                    <span className="font-mono text-[10px] text-muted">({relCount})</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        ) : null}

        {/* Causal Sequence Links */}
        {incoming.length + outgoing.length > 0 || relevantDiscovered.length > 0 || canMutate ? (
        <div className="space-y-2.5 pt-2 border-t border-line">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Causal Event Chain ({incoming.length + outgoing.length})
          </h3>

          {incoming.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-[10.5px] font-medium text-muted">
                Upstream Drivers
              </span>
              {incoming.map((ed) => {
                const src = eventMap.get(ed.source);
                if (!src) return null;
                return (
                  <div
                    key={ed.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-line bg-inset"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectEvent(src.id)}
                      className="text-left min-w-0 flex-1"
                    >
                      <span className="block text-[10.5px] font-mono text-muted">
                        {formatShortDate(eventEasternDate(src))} · {RELATION_LABELS[ed.type]}
                      </span>
                      <span
                        className="block break-words text-xs font-semibold text-ink hover:text-link"
                        title={moverShortTooltip(src)}
                      >
                        {moverShortText(src)}
                      </span>
                    </button>
                    {canMutate && (
                      <button
                        type="button"
                        aria-label="Delete causal link"
                        onClick={() => onDeleteLink(ed.id)}
                        className="p-1 text-muted hover:text-link"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {outgoing.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-[10.5px] font-medium text-muted">
                Downstream Effects
              </span>
              {outgoing.map((ed) => {
                const tgt = eventMap.get(ed.target);
                if (!tgt) return null;
                return (
                  <div
                    key={ed.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-line bg-inset"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectEvent(tgt.id)}
                      className="text-left min-w-0 flex-1"
                    >
                      <span className="block text-[10.5px] font-mono move-loss">
                        {RELATION_LABELS[ed.type]} → {formatShortDate(eventEasternDate(tgt))}
                      </span>
                      <span
                        className="block break-words text-xs font-semibold text-ink hover:text-link"
                        title={moverShortTooltip(tgt)}
                      >
                        {moverShortText(tgt)}
                      </span>
                    </button>
                    {canMutate && (
                      <button
                        type="button"
                        aria-label="Delete causal link"
                        onClick={() => onDeleteLink(ed.id)}
                        className="p-1 text-muted hover:text-link"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Graph-discovered candidate links */}
          {relevantDiscovered.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-link">
                <Sparkles className="w-3 h-3" />
                Suggested Connections
              </span>
              {relevantDiscovered.slice(0, 3).map((d) => {
                const otherId =
                  d.sourceEventId === selectedEvent.id ? d.targetEventId : d.sourceEventId;
                const other = eventMap.get(otherId);
                if (!other) return null;
                return (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-2 p-2 rounded-md border border-dashed border-line bg-surface"
                  >
                    <div className="min-w-0 flex-1">
                      <span
                        className="block break-words text-xs font-medium text-ink"
                        title={moverShortTooltip(other)}
                      >
                        {moverShortText(other)}
                      </span>
                      <span className="block text-[10.5px] text-muted">{d.reason}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onCreateLink({
                          source: d.sourceEventId,
                          target: d.targetEventId,
                          type: d.suggestedType,
                          label: d.reason,
                        })
                      }
                      className="shrink-0 px-2 py-1 text-[11px] font-medium rounded bg-raised text-link hover:bg-brand hover:text-white transition-colors"
                    >
                      Link
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {canMutate && (
          <form
            onSubmit={handleLinkSubmit}
            className="p-2.5 rounded-lg border border-line bg-inset space-y-2"
          >
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink">
              <Link2 className="w-3 h-3" />
              Add Causal Link
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={linkDirection}
                onChange={(e) => setLinkDirection(e.target.value as 'outgoing' | 'incoming')}
                className="px-2 py-1 text-xs bg-surface border border-line rounded"
              >
                <option value="outgoing">This event →</option>
                <option value="incoming">← Driven by</option>
              </select>
              <select
                value={linkType}
                onChange={(e) =>
                  setLinkType(
                    e.target.value as 'triggered' | 'amplified' | 'preceded' | 'mitigated'
                  )
                }
                className="px-2 py-1 text-xs bg-surface border border-line rounded"
              >
                <option value="triggered">Triggered</option>
                <option value="amplified">Amplified</option>
                <option value="preceded">Preceded</option>
                <option value="mitigated">Countered</option>
              </select>
            </div>
            <select
              value={linkTargetId}
              onChange={(e) => setLinkTargetId(e.target.value)}
              className="w-full px-2 py-1 text-xs bg-surface border border-line rounded"
            >
              <option value="">Select target event...</option>
              {allEvents
                .filter((e) => e.id !== selectedEvent.id)
                .map((e) => (
                  <option key={e.id} value={e.id} title={moverShortTooltip(e)}>
                    {eventEasternDate(e)} — {moverShortText(e)}
                  </option>
                ))}
            </select>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
                placeholder="Mechanism note (optional)"
                className="flex-1 px-2 py-1 text-xs bg-surface border border-line rounded"
              />
              <button
                type="submit"
                disabled={!linkTargetId || submittingLink}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-brand text-white border border-brand-border rounded hover:bg-brand-hover disabled:bg-raised disabled:text-muted disabled:border-line"
              >
                <ArrowRight className="w-3 h-3" />
                Add
              </button>
            </div>
          </form>
          )}
        </div>
        ) : null}

        {/* Sources & Actions */}
        {selectedEvent.sources.length > 0 && (
          <div className="pt-2 border-t border-line">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5">
              Sources ({selectedEvent.sources.length})
            </h3>
            <ul className="space-y-1">
              {selectedEvent.sources.map((src, idx) => (
                <li key={idx} className="text-xs">
                  {src.url ? (
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-link hover:underline break-all"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      {src.title}
                    </a>
                  ) : (
                    <span className="text-muted">{src.title}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {canMutate && selectedEvent.addedBy !== 'sheet' && (
          <div className="pt-2 border-t border-line flex justify-end">
            <button
              type="button"
              onClick={() => onDeleteEvent(selectedEvent.id)}
              className="inline-flex items-center gap-1 text-xs move-loss hover:underline"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove added event
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
