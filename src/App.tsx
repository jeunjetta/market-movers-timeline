import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Globe, Plus, Search, X } from 'lucide-react';
import {
  CATEGORY_GROUPS,
  categoryMeta,
  isUpcomingStatus,
  severityRank,
  type ConfidenceLevel,
  type DisplayTimezone,
  type EventSeverity,
  type EventStatus,
  type ImpactDirection,
  type MarketGraphDataset,
  type MarketGraphMeta,
} from './types/market-graph';
import {
  discoverPotentialRelationships,
  getDatasetSummaryStats,
  isEventMatchingSignal,
  isHiddenByCommentaryFilter,
  matchesEventSearch,
  matchesStorylineLens,
  type SignalFilterMode,
  type StorylineLensId,
} from './lib/graph-analytics';
import { MarketTimeline, type TimelineOrientation } from './components/MarketTimeline';
import { CausalGraphView } from './components/CausalGraphView';
import { EventDetailPanel } from './components/EventDetailPanel';
import { EventsLedgerView } from './components/EventsLedgerView';
import { ResearchAndAddModal, type ModalTab } from './components/ResearchAndAddModal';
import { LastUpdatedBadge } from './components/LastUpdatedBadge';
import { VisitorAuthControls, VisitorMutationBridge } from './components/VisitorAuthControls';
import { authorizedJsonHeaders, visitorWriteErrorMessage } from './lib/api-auth';
import { readSelectedEventId, withEventSearch } from './lib/comment-draft';
import { connectDatasetStream } from './lib/dataset-stream';
import { isChartV2Search } from './lib/chart-v2-flag';

// ECharts 6 spike (#39): only fetched when the page is opened with ?chart=v2
const MarketTimelineV2Spike = lazy(() => import('./components/MarketTimelineV2Spike'));

function ChartV2Fallback() {
  return (
    <div
      className="bg-white border border-[#DDE4EC] rounded-xl p-4 text-sm text-[#526478]"
      style={{ minHeight: 470 }}
      role="status"
    >
      Loading the ECharts 6 preview chart...
    </div>
  );
}

type WorkspaceView = 'split' | 'timeline' | 'graph' | 'ledger';
type CategoryGroupKey = 'all' | 'macro' | 'markets' | 'rails' | 'tech' | 'risk';
type StatusFilter = 'all' | 'occurred' | 'upcoming';

export default function App() {
  const [dataset, setDataset] = useState<MarketGraphDataset | null>(null);
  // Opt-in ECharts 6 spike; the default page keeps the hand-rolled SVG chart
  const chartV2 = useMemo(
    () => isChartV2Search(typeof window === 'undefined' ? '' : window.location.search),
    []
  );
  // Freshness/build metadata from the latest graph fetch or SSE push (mutation responses carry none)
  const [meta, setMeta] = useState<MarketGraphMeta | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [view, setView] = useState<WorkspaceView>('split');
  const [canMutate, setCanMutate] = useState(false);
  const onMutationAccess = useCallback((allowed: boolean) => {
    setCanMutate(allowed);
  }, []);
  const primaryNavRef = useRef<HTMLElement | null>(null);
  const [timelineOrientation, setTimelineOrientation] = useState<TimelineOrientation>('horizontal');
  const [timezone, setTimezone] = useState<DisplayTimezone>('ET');

  // Filters (default to Key Movers so running commentary & noisy rows stay hidden unless requested)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryGroup, setCategoryGroup] = useState<CategoryGroupKey>('all');
  const [eventGroupId, setEventGroupId] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [signalMode, setSignalMode] = useState<SignalFilterMode>('movers');
  const [hideCommentary, setHideCommentary] = useState(false);
  const [storylineLens, setStorylineLens] = useState<StorylineLensId>('all');

  // Synchronized Selection across Timeline, Network Graph, Ledger & Inspector
  const [selectedEventId, setSelectedEventId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : readSelectedEventId(window.location.search)
  );
  // Capture the landing query before the selection effect writes ?event= for the auto-picked row.
  const [deepLinkEventId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : readSelectedEventId(window.location.search)
  );
  const [selectedEntityName, setSelectedEntityName] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [compareEventIds, setCompareEventIds] = useState<string[]>([]);

  // Modal state
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [modalTab, setModalTab] = useState<ModalTab>('research');
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const pickDefaultEventId = useCallback((data: MarketGraphDataset): string | null => {
    // Prefer a high-impact real event with rich causal & entity connections (Dec 3 NSA/CISA PQC statement or Dec 4 $41.6k crash)
    const preferred =
      data.events.find((e) => /nsa\/cisa\/oncd/i.test(e.summary)) ??
      data.events.find((e) => /shkreli|41,?679/i.test(e.summary)) ??
      data.events.find((e) => /binance.*6\.3b|lazarus/i.test(e.summary)) ??
      data.events.find((e) => severityRank(e.severity) >= 5) ??
      data.events[0];
    return preferred?.id ?? null;
  }, []);

  // Apply a dataset from a fetch or an SSE push: keep the selection if it still exists
  const applyLiveDataset = useCallback(
    (json: MarketGraphDataset) => {
      setDataset(json);
      if (json.meta) setMeta(json.meta);
      setSelectedEventId((prev) => {
        if (prev && json.events.some((e) => e.id === prev)) return prev;
        const fromUrl =
          typeof window === 'undefined' ? null : readSelectedEventId(window.location.search);
        if (fromUrl && json.events.some((e) => e.id === fromUrl)) return fromUrl;
        return pickDefaultEventId(json);
      });
    },
    [pickDefaultEventId]
  );

  const fetchDataset = useCallback(async () => {
    try {
      const res = await fetch('/api/market/graph');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      applyLiveDataset((await res.json()) as MarketGraphDataset);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load market graph.');
    } finally {
      setLoading(false);
    }
  }, [applyLiveDataset]);

  useEffect(() => {
    void fetchDataset();
  }, [fetchDataset]);

  useEffect(() => {
    const active = primaryNavRef.current?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);

  // Real-time SSE live updates: the server emits `init` on connect/reconnect and `update` on every change
  useEffect(() => {
    const disconnect = connectDatasetStream(new EventSource('/api/market/stream'), (next) => {
      applyLiveDataset(next);
      setError(null);
    });
    return disconnect;
  }, [applyLiveDataset]);

  const handleSelectEvent = useCallback((id: string) => {
    setSelectedEventId(id);
    setSelectedEntityName(null);
    setSelectedDate(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedEventId(null);
  }, []);

  // Keep the selected event on the URL so a Clerk OAuth return lands on the same event.
  useEffect(() => {
    if (typeof window === 'undefined' || !selectedEventId) return;
    const nextSearch = withEventSearch(window.location.search, selectedEventId);
    if (nextSearch === window.location.search) return;
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${nextSearch}${window.location.hash}`
    );
  }, [selectedEventId]);

  const handleSelectEntity = useCallback((name: string) => {
    setSelectedEntityName(name);
    setSelectedDate(null);
  }, []);

  const handleSelectDate = useCallback((date: string) => {
    setSelectedDate(date);
    setSelectedEntityName(null);
  }, []);

  const handleToggleCompare = useCallback((id: string) => {
    setCompareEventIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-2), id]
    );
  }, []);

  const handleChangeStorylineLens = useCallback(
    (lens: StorylineLensId) => {
      setStorylineLens(lens);
      if (!dataset) return;
      if (lens === 'crypto-ai-scare') {
        const anchor =
          dataset.events.find((e) => /nsa\/cisa\/oncd/i.test(e.summary)) ??
          dataset.events.find((e) => /41,?679/i.test(e.summary));
        if (anchor) handleSelectEvent(anchor.id);
      } else if (lens === 'nov-cascade') {
        const anchor =
          dataset.events.find((e) => /binance.*6\.3b/i.test(e.summary)) ??
          dataset.events.find((e) => /jensen huang resigns/i.test(e.summary));
        if (anchor) handleSelectEvent(anchor.id);
      }
    },
    [dataset, handleSelectEvent]
  );

  // Filtered events (when user explicitly searches or picks a storyline lens, keep matching rows even if low-move)
  const filteredEvents = useMemo(() => {
    if (!dataset) return [];
    const hasSearch = searchQuery.trim().length > 0;
    return dataset.events.filter((ev) => {
      if (!matchesStorylineLens(ev, storylineLens)) return false;
      if (!hasSearch && storylineLens === 'all' && !isEventMatchingSignal(ev, signalMode)) {
        return false;
      }
      if (isHiddenByCommentaryFilter(ev, hideCommentary)) return false;
      if (hasSearch && !matchesEventSearch(ev, searchQuery)) return false;
      if (categoryGroup !== 'all') {
        const meta = categoryMeta(ev.category);
        if (meta.group !== categoryGroup) return false;
      }
      if (eventGroupId !== 'all') {
        const group = dataset.eventGroups?.find((item) => item.id === eventGroupId);
        if (!group || !group.memberIds.includes(ev.id)) return false;
      }
      if (statusFilter === 'occurred' && isUpcomingStatus(ev.status)) return false;
      if (statusFilter === 'upcoming' && !isUpcomingStatus(ev.status)) return false;
      return true;
    });
  }, [dataset, categoryGroup, eventGroupId, statusFilter, searchQuery, signalMode, storylineLens, hideCommentary]);

  const filteredEventIdSet = useMemo(
    () => new Set(filteredEvents.map((e) => e.id)),
    [filteredEvents]
  );

  const filteredEdges = useMemo(() => {
    if (!dataset) return [];
    return dataset.edges.filter(
      (ed) => filteredEventIdSet.has(ed.source) && filteredEventIdSet.has(ed.target)
    );
  }, [dataset, filteredEventIdSet]);

  const selectedEvent = useMemo(() => {
    if (!dataset || !selectedEventId) return null;
    return dataset.events.find((e) => e.id === selectedEventId) ?? null;
  }, [dataset, selectedEventId]);

  const deepLinkTimestampMs = useMemo(() => {
    if (!dataset || !deepLinkEventId) return null;
    return dataset.events.find((e) => e.id === deepLinkEventId)?.timestampMs ?? null;
  }, [dataset, deepLinkEventId]);

  const discoveredLinks = useMemo(() => {
    if (!dataset) return [];
    return discoverPotentialRelationships(dataset.events, dataset.edges, selectedEventId);
  }, [dataset, selectedEventId]);

  const summaryStats = useMemo(() => (dataset ? getDatasetSummaryStats(dataset) : null), [dataset]);

  // API Mutations
  const handleAddEvent = async (payload: {
    title: string;
    shortLabel?: string;
    date: string;
    category: string;
    impactDirection: ImpactDirection;
    severity: EventSeverity;
    status?: EventStatus;
    confidence?: ConfidenceLevel;
    btcPriceAtTime: number | null;
    btcMove1hPct: number | null;
    btcMove24hPct: number | null;
    summary: string;
    perceivedImpactPathway: string;
    entities: string[];
    sources?: { title: string; url?: string }[];
    addedBy: 'user' | 'search';
    links?: {
      targetEventId: string;
      direction: 'outgoing' | 'incoming';
      type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
      label: string;
    }[];
  }) => {
    const res = await fetch('/api/market/events', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { error?: string; queued?: boolean };
    if (!res.ok) {
      throw new Error(visitorWriteErrorMessage(res.status, json.error || 'Failed to submit event'));
    }
    if (json.queued) {
      setActionNotice(
        'Event submitted for review. It will not appear on the timeline until it is approved.'
      );
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    const res = await fetch(`/api/market/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
      headers: await authorizedJsonHeaders(),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      setActionNotice(
        visitorWriteErrorMessage(res.status, json.error || 'Could not submit that request.')
      );
      return;
    }
    setActionNotice('Removal submitted for review. The published event is unchanged.');
  };

  const handleCreateLink = async (payload: {
    source: string;
    target: string;
    type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
    label: string;
  }) => {
    const res = await fetch('/api/market/edges', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(visitorWriteErrorMessage(res.status, json.error || 'Failed to submit link'));
    }
    setActionNotice('Causal link submitted for review. The published graph is unchanged.');
  };

  const handleDeleteLink = async (edgeId: string) => {
    const res = await fetch(`/api/market/edges/${encodeURIComponent(edgeId)}`, {
      method: 'DELETE',
      headers: await authorizedJsonHeaders(),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      setActionNotice(
        visitorWriteErrorMessage(res.status, json.error || 'Could not submit that request.')
      );
      return;
    }
    setActionNotice('Link removal submitted for review. The published graph is unchanged.');
  };

  const handleCreateEntityRelation = async (payload: {
    sourceEntity: string;
    targetEntity: string;
    type: 'affiliated_with' | 'acquaintance_of' | 'competes_with' | 'collaborates_with';
    label: string;
  }) => {
    const res = await fetch('/api/market/entity-relations', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(
        visitorWriteErrorMessage(res.status, json.error || 'Failed to submit relation')
      );
    }
    setActionNotice('Relationship submitted for review. The published graph is unchanged.');
  };

  const handleDeleteEntityRelation = async (id: string) => {
    const res = await fetch(`/api/market/entity-relations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: await authorizedJsonHeaders(),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      setActionNotice(
        visitorWriteErrorMessage(res.status, json.error || 'Could not submit that request.')
      );
      return;
    }
    setActionNotice('Relationship removal submitted for review. The published graph is unchanged.');
  };

  const handleSubmitComment = async (eventId: string, text: string) => {
    const res = await fetch('/api/market/comments', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify({ eventId, text }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(
        visitorWriteErrorMessage(res.status, json.error || 'Failed to submit comment')
      );
    }
    setActionNotice('Comment submitted for review.');
  };

  const handleUploadFile = async (file: File, replaceExisting: boolean) => {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    const base64 = btoa(binary);

    const res = await fetch('/api/market/import', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify({
        filename: file.name,
        contentBase64: base64,
        replaceExisting,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(visitorWriteErrorMessage(res.status, json.error || 'Import failed'));
    }
    if (json.dataset) setDataset(json.dataset as MarketGraphDataset);
    return {
      addedEvents: Number(json.addedEvents ?? 0),
      addedEdges: Number(json.addedEdges ?? 0),
      addedPrices: Number(json.addedPrices ?? 0),
      addedEntityRelations: Number(json.addedEntityRelations ?? 0),
    };
  };

  const handleConfigureFeed = async (feedUrl: string | null, autoRefreshMinutes: number) => {
    const res = await fetch('/api/market/sync-config', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
      body: JSON.stringify({ feedUrl, autoRefreshMinutes }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(
        visitorWriteErrorMessage(
          res.status,
          typeof json.error === 'string' ? json.error : 'Failed to save feed settings.'
        )
      );
    }
    if (json.dataset) setDataset(json.dataset as MarketGraphDataset);
  };

  const handleSyncNow = async () => {
    const res = await fetch('/api/market/sync-now', {
      method: 'POST',
      headers: await authorizedJsonHeaders(),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(
        visitorWriteErrorMessage(
          res.status,
          typeof json.error === 'string' ? json.error : 'Feed sync failed.'
        )
      );
    }
    if (json.dataset) setDataset(json.dataset as MarketGraphDataset);
  };

  return (
    <div className="min-h-screen bg-[#F3F6FA] text-[#142130] flex flex-col">
      <VisitorMutationBridge onChange={onMutationAccess} />
      {/* Brand and actions stay on the first row. Tabs get a full-width scroll row on phones. */}
      <header className="sticky top-0 z-30 bg-white border-b border-[#DDE4EC]">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 sm:h-14 flex flex-col sm:flex-row sm:items-center gap-x-4">
          <div className="flex w-full min-w-0 items-center justify-between gap-3 py-2 sm:contents">
            <span className="font-bold text-[15px] tracking-tight text-[#142130] shrink-0 sm:order-1">
              MarketMovers
            </span>
            <div className="flex min-w-0 items-center gap-2 sm:order-3 sm:shrink-0">
              <LastUpdatedBadge
                meta={meta}
                fallbackIso={dataset?.updatedAt}
                className="hidden md:flex flex-col shrink-0 text-right"
              />
              <VisitorAuthControls />
              <button
                type="button"
                onClick={() => {
                  setModalTab('research');
                  setModalOpen(true);
                }}
                className="relative shrink-0 inline-flex items-center justify-center gap-1.5 min-h-11 min-w-11 px-3.5 text-xs font-semibold bg-[#0F766E] text-white rounded-lg hover:bg-[#115E59] transition-colors whitespace-nowrap max-[359px]:px-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="max-[359px]:sr-only">Add Event</span>
              </button>
            </div>
          </div>

          <nav
            ref={primaryNavRef}
            aria-label="Primary views"
            className="flex min-w-0 items-center gap-4 overflow-x-auto overscroll-x-contain snap-x snap-proximity pb-2 sm:order-2 sm:flex-1 sm:pb-0"
          >
            {(
              [
                { id: 'split', label: 'Compare' },
                { id: 'timeline', label: 'Timeline' },
                { id: 'graph', label: 'Network' },
                { id: 'ledger', label: 'Ledger' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={view === item.id ? 'page' : undefined}
                onClick={() => setView(item.id)}
                className={`relative shrink-0 snap-start inline-flex items-center min-h-11 sm:min-h-0 sm:py-4 text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                  view === item.id
                    ? 'text-[#142130] font-semibold'
                    : 'text-[#526478] hover:text-[#142130]'
                }`}
              >
                {item.label}
                {view === item.id && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[#0F766E]" />
                )}
              </button>
            ))}
          </nav>
        </div>
        {/* Narrow screens: the readout sits on its own line so the nav never clips */}
        <div className="md:hidden border-t border-[#EDF2F7] bg-[#F8FAFC]">
          <LastUpdatedBadge
            meta={meta}
            fallbackIso={dataset?.updatedAt}
            className="max-w-[1600px] mx-auto px-4 sm:px-6 py-1.5 flex flex-row flex-wrap gap-x-3"
          />
        </div>
      </header>

      {actionNotice && (
        <p
          role="status"
          className="max-w-[1600px] mx-auto px-4 sm:px-6 pt-3 text-xs text-[#0F766E]"
        >
          {actionNotice}
        </p>
      )}

      {/* Main Workspace */}
      <main className="flex-1 max-w-[1600px] w-full min-w-0 mx-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Clean Workspace Filter & Action Strip */}
        <div className="bg-white border border-[#DDE4EC] rounded-xl px-4 py-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Search Box */}
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cryptography, RSA, AI, Fed, Nvidia, hacks..."
                className="w-full pl-8 pr-8 py-1.5 text-xs bg-[#F8FAFC] border border-[#DDE4EC] rounded-lg text-[#142130] placeholder:text-[#64748B] focus:outline-none focus:bg-white focus:border-[#0F766E]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#142130]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Dataset Summary Readout (clean plain text with middot separators) */}
            {summaryStats && (
              <div className="hidden xl:flex items-center gap-2 text-xs text-[#526478] font-mono tabular-nums">
                <span className="font-semibold text-[#142130]">{filteredEvents.length} shown</span>
                <span aria-hidden="true">/</span>
                <span>{summaryStats.totalEvents} total</span>
                <span aria-hidden="true">·</span>
                <span>{summaryStats.uniqueEntities} players</span>
                <span aria-hidden="true">·</span>
                <span>{summaryStats.entityRelationsCount} org links</span>
              </div>
            )}

            {/* Right Controls: Timezone + Web Research + Import */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                aria-label="Display timezone"
                className="inline-flex items-center p-0.5 bg-[#EDF2F7] rounded-lg text-[11px] font-mono"
              >
                {(['ET', 'UTC', 'AEDT'] as const).map((tz) => (
                  <button
                    key={tz}
                    type="button"
                    onClick={() => setTimezone(tz)}
                    className={`px-2 py-1 rounded-md font-medium transition-colors ${
                      timezone === tz
                        ? 'bg-white text-[#142130] shadow-xs'
                        : 'text-[#526478] hover:text-[#142130]'
                    }`}
                  >
                    {tz === 'AEDT' ? 'Sydney' : tz}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setModalTab('research');
                  setModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#142130] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-[#0F766E]" />
                Web Search
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalTab('sync');
                  setModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#142130] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#2546A6]" />
                Import / Sync
              </button>
            </div>
          </div>

          {/* Category Group + Status Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F1F5F9]">
            <div className="flex flex-wrap items-center gap-1">
              {CATEGORY_GROUPS.map((grp) => (
                <button
                  key={grp.key}
                  type="button"
                  onClick={() => setCategoryGroup(grp.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    categoryGroup === grp.key
                      ? 'bg-[#142130] text-white'
                      : 'text-[#526478] hover:bg-[#EDF2F7] hover:text-[#142130]'
                  }`}
                >
                  {grp.key !== 'all' && (
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: categoryGroup === grp.key ? '#FFFFFF' : grp.color,
                      }}
                    />
                  )}
                  {grp.label}
                </button>
              ))}
            </div>

            {(dataset?.eventGroups?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setEventGroupId('all')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    eventGroupId === 'all'
                      ? 'bg-[#142130] text-white'
                      : 'text-[#526478] hover:bg-[#EDF2F7] hover:text-[#142130]'
                  }`}
                >
                  All groups
                </button>
                {dataset?.eventGroups?.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => setEventGroupId(group.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                      eventGroupId === group.id
                        ? 'bg-[#2546A6] text-white'
                        : 'text-[#526478] hover:bg-[#EDF2F7] hover:text-[#142130]'
                    }`}
                  >
                    {group.shortText}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => setHideCommentary((hide) => !hide)}
                aria-pressed={hideCommentary}
                className={`px-2 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  hideCommentary
                    ? 'bg-[#0F766E] text-white'
                    : 'text-[#64748B] hover:text-[#142130]'
                }`}
              >
                {hideCommentary ? 'Commentary hidden' : 'Hide commentary'}
              </button>
              {(
                [
                  { key: 'all', label: 'All Dates' },
                  { key: 'occurred', label: 'Occurred' },
                  { key: 'upcoming', label: 'Upcoming' },
                ] as const
              ).map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setStatusFilter(st.key)}
                  className={`px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                    statusFilter === st.key
                      ? 'bg-[#EDF2F7] text-[#142130] font-semibold'
                      : 'text-[#64748B] hover:text-[#142130]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Loading / Error States */}
        {loading && (
          <div className="bg-white border border-[#DDE4EC] rounded-xl p-10 text-center text-sm text-[#526478]">
            Loading market timeline and entity graph...
          </div>
        )}

        {error && !loading && (
          <div className="bg-[#FFF1F2] border border-[#FECDD3] rounded-xl p-4 text-sm text-[#9F1239]">
            {error}
          </div>
        )}

        {/* Active Views */}
        {dataset && !loading && (
          <>
            {view === 'split' && (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-8 min-w-0 space-y-4">
                  <CausalGraphView
                    events={filteredEvents}
                    edges={filteredEdges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    selectedEventId={selectedEventId}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    hoveredEventId={hoveredEventId}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onHoverEvent={setHoveredEventId}
                    compact
                  />

                  {chartV2 ? (
                    <Suspense fallback={<ChartV2Fallback />}>
                      <MarketTimelineV2Spike
                        events={filteredEvents}
                        prices={dataset.prices}
                        selectedEventId={selectedEventId}
                        onSelectEvent={handleSelectEvent}
                      />
                    </Suspense>
                  ) : (
                    <MarketTimeline
                      events={filteredEvents}
                      totalUnfilteredCount={dataset.events.length}
                      edges={filteredEdges}
                      prices={dataset.prices}
                      timezone={timezone}
                      signalMode={signalMode}
                      onChangeSignalMode={setSignalMode}
                      storylineLens={storylineLens}
                      onChangeStorylineLens={handleChangeStorylineLens}
                      searchQuery={searchQuery}
                      onChangeSearchQuery={setSearchQuery}
                      selectedEventId={selectedEventId}
                      hoveredEventId={hoveredEventId}
                      compareEventIds={compareEventIds}
                      onSelectEvent={handleSelectEvent}
                      onClearSelection={handleClearSelection}
                      onHoverEvent={setHoveredEventId}
                      onToggleCompare={handleToggleCompare}
                      orientation={timelineOrientation}
                      onChangeOrientation={setTimelineOrientation}
                      compact
                      focusTimestampMs={deepLinkTimestampMs}
                    />
                  )}
                </div>

                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    allEvents={dataset.events}
                    edges={dataset.edges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    prices={dataset.prices}
                    timezone={timezone}
                    compareEventIds={compareEventIds}
                    discoveredLinks={discoveredLinks}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onToggleCompare={handleToggleCompare}
                    onClearCompare={() => setCompareEventIds([])}
                    onCreateLink={handleCreateLink}
                    onDeleteLink={handleDeleteLink}
                    onDeleteEvent={handleDeleteEvent}
                    onCreateEntityRelation={handleCreateEntityRelation}
                    onDeleteEntityRelation={handleDeleteEntityRelation}
                    onSubmitComment={handleSubmitComment}
                  />
                </div>
              </div>
            )}

            {view === 'timeline' && (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-8 min-w-0">
                  {chartV2 ? (
                    <Suspense fallback={<ChartV2Fallback />}>
                      <MarketTimelineV2Spike
                        events={filteredEvents}
                        prices={dataset.prices}
                        selectedEventId={selectedEventId}
                        onSelectEvent={handleSelectEvent}
                      />
                    </Suspense>
                  ) : (
                    <MarketTimeline
                      events={filteredEvents}
                      totalUnfilteredCount={dataset.events.length}
                      edges={filteredEdges}
                      prices={dataset.prices}
                      timezone={timezone}
                      signalMode={signalMode}
                      onChangeSignalMode={setSignalMode}
                      storylineLens={storylineLens}
                      onChangeStorylineLens={handleChangeStorylineLens}
                      searchQuery={searchQuery}
                      onChangeSearchQuery={setSearchQuery}
                      selectedEventId={selectedEventId}
                      hoveredEventId={hoveredEventId}
                      compareEventIds={compareEventIds}
                      onSelectEvent={handleSelectEvent}
                      onClearSelection={handleClearSelection}
                      onHoverEvent={setHoveredEventId}
                      onToggleCompare={handleToggleCompare}
                      orientation={timelineOrientation}
                      onChangeOrientation={setTimelineOrientation}
                      focusTimestampMs={deepLinkTimestampMs}
                    />
                  )}
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    allEvents={dataset.events}
                    edges={dataset.edges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    prices={dataset.prices}
                    timezone={timezone}
                    compareEventIds={compareEventIds}
                    discoveredLinks={discoveredLinks}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onToggleCompare={handleToggleCompare}
                    onClearCompare={() => setCompareEventIds([])}
                    onCreateLink={handleCreateLink}
                    onDeleteLink={handleDeleteLink}
                    onDeleteEvent={handleDeleteEvent}
                    onCreateEntityRelation={handleCreateEntityRelation}
                    onDeleteEntityRelation={handleDeleteEntityRelation}
                    onSubmitComment={handleSubmitComment}
                  />
                </div>
              </div>
            )}

            {view === 'graph' && (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-8 min-w-0">
                  <CausalGraphView
                    events={filteredEvents}
                    edges={filteredEdges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    selectedEventId={selectedEventId}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    hoveredEventId={hoveredEventId}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onHoverEvent={setHoveredEventId}
                  />
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    allEvents={dataset.events}
                    edges={dataset.edges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    prices={dataset.prices}
                    timezone={timezone}
                    compareEventIds={compareEventIds}
                    discoveredLinks={discoveredLinks}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onToggleCompare={handleToggleCompare}
                    onClearCompare={() => setCompareEventIds([])}
                    onCreateLink={handleCreateLink}
                    onDeleteLink={handleDeleteLink}
                    onDeleteEvent={handleDeleteEvent}
                    onCreateEntityRelation={handleCreateEntityRelation}
                    onDeleteEntityRelation={handleDeleteEntityRelation}
                    onSubmitComment={handleSubmitComment}
                  />
                </div>
              </div>
            )}

            {view === 'ledger' && (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-8 min-w-0">
                  <EventsLedgerView
                    events={filteredEvents}
                    edges={dataset.edges}
                    timezone={timezone}
                    selectedEventId={selectedEventId}
                    compareEventIds={compareEventIds}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={(name) => {
                      handleSelectEntity(name);
                    }}
                    onToggleCompare={handleToggleCompare}
                  />
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    allEvents={dataset.events}
                    edges={dataset.edges}
                    entityProfiles={dataset.entityProfiles}
                    entityRelations={dataset.entityRelations}
                    prices={dataset.prices}
                    timezone={timezone}
                    compareEventIds={compareEventIds}
                    discoveredLinks={discoveredLinks}
                    onSelectEvent={handleSelectEvent}
                    onSelectEntity={handleSelectEntity}
                    onSelectDate={handleSelectDate}
                    onToggleCompare={handleToggleCompare}
                    onClearCompare={() => setCompareEventIds([])}
                    onCreateLink={handleCreateLink}
                    onDeleteLink={handleDeleteLink}
                    onDeleteEvent={handleDeleteEvent}
                    onCreateEntityRelation={handleCreateEntityRelation}
                    onDeleteEntityRelation={handleDeleteEntityRelation}
                    onSubmitComment={handleSubmitComment}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* Research, Manual Add, and Multi-Sheet Sync Modal */}
      {dataset && (
        <ResearchAndAddModal
          open={modalOpen}
          initialTab={modalTab}
          existingEvents={dataset.events}
          syncConfig={dataset.sync}
          onClose={() => setModalOpen(false)}
          onAddEvent={handleAddEvent}
          onUploadFile={handleUploadFile}
          onConfigureFeed={handleConfigureFeed}
          onSyncNow={handleSyncNow}
        />
      )}
    </div>
  );
}
