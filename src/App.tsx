import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  categoryMeta,
  isUpcomingStatus,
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
  eventEasternDate,
  isEventMatchingSignal,
  isHiddenByCommentaryFilter,
  matchesEventSearch,
  type SignalFilterMode,
} from './lib/graph-analytics';
import { ChartFiltersMenu } from './components/ChartFiltersMenu';
import { MarketTimeline, type TimelineOrientation } from './components/MarketTimeline';
import { CausalGraphView } from './components/CausalGraphView';
import { EventDetailPanel } from './components/EventDetailPanel';
import type { ModalTab } from './components/ResearchAndAddModal';
import { LastUpdatedBadge } from './components/LastUpdatedBadge';
import { VisitorAuthControls, VisitorMutationBridge } from './components/VisitorAuthControls';
import { WorkspaceLoadingShell } from './components/WorkspaceLoadingShell';
import { LandingExplainer } from './components/LandingExplainer';
import { LandingJourney } from './components/LandingJourney';
import { JourneyFocusPanel } from './components/JourneyFocusPanel';
import { NonProdDbBanner } from './components/NonProdDbBanner';
import { authorizedJsonHeaders, visitorWriteErrorMessage } from './lib/api-auth';
import {
  defaultLandingEventId,
  formatChartWindowEtLabel,
  selectionChartWindow,
} from './lib/chart-default-window';
import {
  eventsInChartWindow,
  includeSelectedWindowEvent,
  networkChartWindow,
} from './lib/graph-window';
import { readSelectedEventId } from './lib/comment-draft';
import { connectDatasetStream } from './lib/dataset-stream';
import {
  consumeMarketGraphPrefetch,
  datasetStreamUrl,
  fetchFullMarketGraph,
  peekCachedMarketGraph,
  rememberFullMarketGraph,
  shouldConnectDatasetStream,
} from './lib/initial-load';
import { isSummaryDataset } from './lib/graph-summary';
import { isChartV2Search } from './lib/chart-v2-flag';
import {
  CHART_TICKERS,
  DEFAULT_CHART_TICKER,
  isUnresolvedChartSearch,
  knownChartTicker,
  resolveChartTicker,
} from './lib/chart-ticker';
import { btcOverlayDefaultOn, btcOverlayToggleVisible, heldChartTicker, tickerFromEvent } from './lib/chart-event-ticker';
import { primaryTickerForEvents } from './lib/chart-group-tickers';
import { ledUpToEvents as linkedCausesOf } from './lib/chart-led-up-to';
import { chartEventsForPlot } from './lib/chart-plotted-events';
import {
  chartFollowsEventOnLoad,
  readChartUrlState,
  writeChartUrlState,
  type ChartIndicatorState,
  type ChartRangeFilter,
} from './lib/chart-url-state';
import {
  HOME_PATH,
  createHomeResetState,
  isPlainPrimaryClick,
  needsHomeUrlNavigation,
  resolveSelectedEventOnDatasetUpdate,
} from './lib/home-reset';
import {
  clearStoredLandingJourney,
  journeyFocus,
  readInitialDeepLinkEventId,
  readStoredLandingJourney,
  writeLandingAutoEventId,
  type LandingJourneyState,
} from './lib/landing-journey';

// ECharts 6 spike (#39): only fetched when the page is opened with ?chart=v2
const MarketTimelineV2Spike = lazy(() => import('./components/MarketTimelineV2Spike'));
const EventsLedgerView = lazy(() =>
  import('./components/EventsLedgerView').then((mod) => ({ default: mod.EventsLedgerView }))
);
const ResearchAndAddModal = lazy(() =>
  import('./components/ResearchAndAddModal').then((mod) => ({ default: mod.ResearchAndAddModal }))
);

function ChartV2Fallback() {
  return (
    <div
      className="bg-surface border border-line rounded-xl p-4 text-sm text-muted"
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
  const [dataset, setDataset] = useState<MarketGraphDataset | null>(() => peekCachedMarketGraph());
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;
  // Opt-in ECharts 6 spike; the default page keeps the hand-rolled SVG chart
  const [chartV2, setChartV2] = useState(
    () => isChartV2Search(typeof window === 'undefined' ? '' : window.location.search)
  );
  // Freshness/build metadata from the latest graph fetch or SSE push (mutation responses carry none)
  const [meta, setMeta] = useState<MarketGraphMeta | null>(null);
  const [loading, setLoading] = useState<boolean>(() => peekCachedMarketGraph() === null);
  const [error, setError] = useState<string | null>(null);

  const [journey, setJourney] = useState<LandingJourneyState | null>(null);
  const [journeyResetToken, setJourneyResetToken] = useState(0);
  const [forecastOnly, setForecastOnly] = useState(false);
  const [view, setView] = useState<WorkspaceView>('split');
  const journeyFocusApplied = useRef<number | null>(null);
  const [canMutate, setCanMutate] = useState(false);
  const onMutationAccess = useCallback((allowed: boolean) => {
    setCanMutate(allowed);
  }, []);
  const primaryNavRef = useRef<HTMLElement | null>(null);
  const [timelineOrientation, setTimelineOrientation] = useState<TimelineOrientation>('horizontal');
  const timezone: DisplayTimezone = 'ET';

  // Filters (default to Key Movers so running commentary & noisy rows stay hidden unless requested)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryGroup, setCategoryGroup] = useState<CategoryGroupKey>('all');
  const [eventGroupId] = useState<string>('all');
  const landingChartUrl = useMemo(
    () => readChartUrlState(typeof window === 'undefined' ? '' : window.location.search),
    []
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(
    () => landingChartUrl.range ?? 'all'
  );
  const [signalMode] = useState<SignalFilterMode>('movers');
  const [hideCommentary] = useState(false);
  const [assetFilter, setAssetFilter] = useState('BTC/USD');
  const [restoredTicker, setRestoredTicker] = useState<string | null>(landingChartUrl.ticker);
  const [chartIndicators, setChartIndicators] = useState<ChartIndicatorState>(
    landingChartUrl.indicators
  );
  const [overlayPref, setOverlayPref] = useState<boolean | null>(landingChartUrl.overlay);
  const historyPushRef = useRef(false);
  const applyingPopStateRef = useRef(false);
  const chartTickerRef = useRef(DEFAULT_CHART_TICKER);
  const assetFilterRef = useRef('BTC/USD');
  const assetOptionsRef = useRef<string[]>([]);
  // Freeze the landing clock once so today ±7 days ET does not drift while the page stays open.
  const [clockMs] = useState(() => Date.now());

  // Synchronized Selection across Timeline, Network Graph, Ledger & Inspector
  const [selectedEventId, setSelectedEventId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : readSelectedEventId(window.location.search)
  );
  // Capture the landing query before the selection effect writes ?event= for the auto-picked row.
  const [deepLinkEventId, setDeepLinkEventId] = useState<string | null>(() =>
    readInitialDeepLinkEventId()
  );
  // Once the reader explicitly returns home or clears selection, SSE refreshes stay unselected.
  const selectionClearedRef = useRef(false);
  // Plain `/` keeps recomputing the latest past event until the reader picks a row.
  // A `?event=` deep link is frozen in deepLinkEventId and ends this immediately.
  const landingSelectionPendingRef = useRef(
    typeof window === 'undefined' ? false : readSelectedEventId(window.location.search) === null
  );
  const deepLinkEventIdRef = useRef(deepLinkEventId);
  deepLinkEventIdRef.current = deepLinkEventId;
  const [homeResetCount, setHomeResetCount] = useState(0);
  // Landing auto-select and search auto-select must not move the chart.
  // A reader click, catalyst click, or ?event= deep link does.
  const [chartFollowsSelection, setChartFollowsSelection] = useState(() => {
    if (typeof window === 'undefined') return false;
    const url = readChartUrlState(window.location.search);
    return chartFollowsEventOnLoad(url.eventId, url.ticker, null);
  });
  // Extra group series wait for a deep link or Show the other prices.
  // A landing auto-select, or a marker tap while browsing, stays on one series.
  const [groupViewOpen, setGroupViewOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return readInitialDeepLinkEventId() !== null;
  });
  const [selectedEntityName, setSelectedEntityName] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [compareEventIds, setCompareEventIds] = useState<string[]>([]);

  // Modal state
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [modalTab, setModalTab] = useState<ModalTab>('research');
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const pickDefaultEventId = useCallback(
    (data: MarketGraphDataset): string | null => {
      // Plain `/` uses the page-load clock: latest event at or before now, else earliest upcoming.
      return defaultLandingEventId(data.events, clockMs);
    },
    [clockMs]
  );

  // Apply a dataset from a fetch or an SSE push: keep the selection if it still exists
  const applyLiveDataset = useCallback(
    (json: MarketGraphDataset) => {
      setDataset(json);
      if (json.meta) setMeta(json.meta);
      const eventIds = new Set(json.events.map((e) => e.id));
      // While the landing pick is pending, honour only the original `?event=`.
      // Auto-select later writes `?event=` for the cached row; that must not
      // freeze the reader on the stale landing event after fresh data arrives.
      const fromUrl = landingSelectionPendingRef.current
        ? deepLinkEventIdRef.current
        : typeof window === 'undefined'
          ? null
          : readSelectedEventId(window.location.search);
      const fallbackId = pickDefaultEventId(json);
      setSelectedEventId((prev) =>
        resolveSelectedEventOnDatasetUpdate({
          previousEventId: prev,
          urlEventId: fromUrl,
          eventIds,
          selectionClearedByUser: selectionClearedRef.current,
          defaultEventId: fallbackId,
          landingSelectionPending: landingSelectionPendingRef.current,
        })
      );
    },
    [pickDefaultEventId]
  );

  const fetchDataset = useCallback(async () => {
    try {
      const cached = peekCachedMarketGraph();
      if (cached) {
        applyLiveDataset(cached);
        setLoading(false);
      }
      if (cached && !isSummaryDataset(cached)) {
        const full = await fetchFullMarketGraph();
        applyLiveDataset(full);
        rememberFullMarketGraph(full);
        setError(null);
        return;
      }
      const first = await consumeMarketGraphPrefetch();
      applyLiveDataset(first);
      setError(null);
      setLoading(false);
      if (isSummaryDataset(first)) {
        const full = await fetchFullMarketGraph();
        applyLiveDataset(full);
        rememberFullMarketGraph(full);
      } else {
        rememberFullMarketGraph(first);
      }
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

  // Real-time SSE live updates: connect once the full graph is in memory.
  // Later pushes update `dataset` without tearing down the EventSource.
  const streamReady = shouldConnectDatasetStream(loading, dataset);
  useEffect(() => {
    if (!streamReady) return;
    const current = datasetRef.current;
    if (!current) return;
    const disconnect = connectDatasetStream(new EventSource(datasetStreamUrl(current.updatedAt, current)), (next) => {
      applyLiveDataset(next);
      rememberFullMarketGraph(next);
      setError(null);
    });
    return disconnect;
  }, [applyLiveDataset, streamReady]);

  // Shared chart/network window follows a reader click, not a search auto-select.
  const [windowAnchorMs, setWindowAnchorMs] = useState<number | null>(null);
  const windowAnchorReady = useRef(false);

  const handleSelectEvent = useCallback(
    (id: string) => {
      historyPushRef.current = true;
      selectionClearedRef.current = false;
      landingSelectionPendingRef.current = false;
      setRestoredTicker(null);
      setSelectedEventId(id);
      setChartFollowsSelection(true);
      setSelectedEntityName(null);
      setSelectedDate(null);
      setSelectedGroupId(null);
      const timestampMs = dataset?.events.find((event) => event.id === id)?.timestampMs;
      if (timestampMs != null && Number.isFinite(timestampMs)) setWindowAnchorMs(timestampMs);
    },
    [dataset]
  );

  const handleOpenGroupView = useCallback(() => {
    setGroupViewOpen(true);
    setChartFollowsSelection(true);
  }, []);

  const handleSearchSelectEvent = useCallback((id: string) => {
    // Auto-selecting a substring match must not chart that event's ticker.
    // "NET" matches "networks" and "SOL" matches "sold"; those rows are often BTC.
    selectionClearedRef.current = false;
    landingSelectionPendingRef.current = false;
    setSelectedEventId(id);
    setSelectedEntityName(null);
    setSelectedDate(null);
    setSelectedGroupId(null);
  }, []);

  const handleSearchQuery = useCallback((query: string) => {
    const nextTicker = resolveChartTicker(
      query,
      assetFilterRef.current,
      null,
      assetOptionsRef.current,
      null
    );
    // Intermediate keystrokes such as "N" / "NE" must not enter history.
    if (nextTicker !== chartTickerRef.current) historyPushRef.current = true;
    setRestoredTicker(null);
    setSearchQuery(query);
    // A typed query, including a whole-query ticker, leaves event-following.
    setChartFollowsSelection(false);
  }, []);

  const handleAssetChange = useCallback((asset: string) => {
    historyPushRef.current = true;
    setRestoredTicker(null);
    setAssetFilter(asset);
    // An explicit Filters Asset choice overrides a followed ?event= ticker.
    setChartFollowsSelection(false);
  }, []);

  const handleRangeChange = useCallback((range: StatusFilter) => {
    historyPushRef.current = true;
    setStatusFilter(range);
  }, []);

  const handleChartIndicators = useCallback((next: ChartIndicatorState) => {
    historyPushRef.current = true;
    setChartIndicators(next);
  }, []);

  const handleOverlayBtcOn = useCallback((on: boolean) => {
    historyPushRef.current = true;
    setOverlayPref(on);
  }, []);

  const handleResetLanding = useCallback(() => {
    if (!dataset) return;
    historyPushRef.current = true;
    selectionClearedRef.current = false;
    landingSelectionPendingRef.current = false;
    setRestoredTicker(null);
    const id = pickDefaultEventId(dataset);
    setSelectedEventId(id);
    setChartFollowsSelection(false);
    setGroupViewOpen(false);
    setSelectedEntityName(null);
    setSelectedDate(null);
    setSelectedGroupId(null);
    const timestampMs = id ? dataset.events.find((event) => event.id === id)?.timestampMs : null;
    setWindowAnchorMs(timestampMs != null && Number.isFinite(timestampMs) ? timestampMs : null);
  }, [dataset, pickDefaultEventId]);

  const handleEmptyTicker = useCallback(
    (ticker: string) => {
      if (!ticker || ticker === DEFAULT_CHART_TICKER) return;
      // An explicit search or Asset choice may show the empty state. History
      // and a followed landing event must not leave the chart blank.
      if (!restoredTicker && !chartFollowsSelection) return;
      const eventTicker = selectedEventId
        ? tickerFromEvent(dataset?.events.find((event) => event.id === selectedEventId))
        : null;
      const eventFallback =
        eventTicker && eventTicker !== ticker
          ? knownChartTicker(eventTicker, assetOptionsRef.current) ?? eventTicker
          : null;
      const next =
        eventFallback && eventFallback !== ticker ? eventFallback : DEFAULT_CHART_TICKER;
      setChartFollowsSelection(false);
      setSearchQuery('');
      setRestoredTicker(next === DEFAULT_CHART_TICKER ? null : next);
    },
    [dataset, selectedEventId, restoredTicker, chartFollowsSelection]
  );

  const handleClearSelection = useCallback(() => {
    historyPushRef.current = true;
    selectionClearedRef.current = true;
    landingSelectionPendingRef.current = false;
    setSelectedEventId(null);
    setChartFollowsSelection(false);
    setGroupViewOpen(false);
    setSelectedDate(null);
    setSelectedGroupId(null);
  }, []);

  const handleSelectEntity = useCallback((name: string) => {
    setSelectedEntityName(name);
    setSelectedDate(null);
  }, []);

  const handleSelectDate = useCallback(
    (date: string) => {
      historyPushRef.current = true;
      selectionClearedRef.current = true;
      landingSelectionPendingRef.current = false;
      setSelectedDate(date);
      setSelectedGroupId(null);
      setSelectedEventId(null);
      setSelectedEntityName(null);
      setChartFollowsSelection(true);
      setGroupViewOpen(true);
      const dayEvents = (dataset?.events ?? []).filter((event) => eventEasternDate(event) === date);
      const latest = [...dayEvents].sort((a, b) => b.timestampMs - a.timestampMs)[0];
      if (latest && Number.isFinite(latest.timestampMs)) setWindowAnchorMs(latest.timestampMs);
    },
    [dataset]
  );

  const handleSelectGroup = useCallback(
    (groupId: string) => {
      historyPushRef.current = true;
      selectionClearedRef.current = true;
      landingSelectionPendingRef.current = false;
      setSelectedGroupId(groupId);
      setSelectedDate(null);
      setSelectedEventId(null);
      setSelectedEntityName(null);
      setChartFollowsSelection(true);
      setGroupViewOpen(true);
      const group = dataset?.eventGroups?.find((item) => item.id === groupId);
      const members = (dataset?.events ?? []).filter((event) => group?.memberIds.includes(event.id));
      const latest = [...members].sort((a, b) => b.timestampMs - a.timestampMs)[0];
      if (latest && Number.isFinite(latest.timestampMs)) setWindowAnchorMs(latest.timestampMs);
    },
    [dataset]
  );

  const handleToggleCompare = useCallback((id: string) => {
    setCompareEventIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-2), id]
    );
  }, []);

  // Filtered events (when user explicitly searches, keep matching rows even if low-move)
  const filteredEvents = useMemo(() => {
    if (!dataset) return [];
    const hasSearch = searchQuery.trim().length > 0;
    return dataset.events.filter((ev) => {
      if (!hasSearch && !isEventMatchingSignal(ev, signalMode)) {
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
      if (forecastOnly && ev.isForecast !== true) return false;
      if (assetFilter !== 'BTC/USD') {
        const moves = ev.priceMoves ?? [];
        if (!moves.some((move) => (move.ticker === 'BTC-USD' ? 'BTC/USD' : move.ticker) === assetFilter)) {
          return false;
        }
      }
      return true;
    });
  }, [dataset, categoryGroup, eventGroupId, statusFilter, searchQuery, signalMode, hideCommentary, assetFilter, forecastOnly]);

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

  const ledUpTo = useMemo(() => {
    if (!dataset || !selectedEventId || !chartFollowsSelection) return [];
    return linkedCausesOf(
      selectedEventId,
      dataset.events,
      dataset.edges,
      dataset.eventGroups ?? []
    );
  }, [dataset, selectedEventId, chartFollowsSelection]);
  const linkedCauseTimestamps = useMemo(
    () => ledUpTo.map((event) => event.timestampMs),
    [ledUpTo]
  );

  const deepLinkTimestampMs = useMemo(() => {
    if (!dataset || !deepLinkEventId) return null;
    return dataset.events.find((e) => e.id === deepLinkEventId)?.timestampMs ?? null;
  }, [dataset, deepLinkEventId]);

  const discoveredLinks = useMemo(() => {
    if (!dataset) return [];
    return discoverPotentialRelationships(dataset.events, dataset.edges, selectedEventId);
  }, [dataset, selectedEventId]);

  useEffect(() => {
    if (!dataset || windowAnchorReady.current) return;
    windowAnchorReady.current = true;
    if (deepLinkTimestampMs != null) setWindowAnchorMs(deepLinkTimestampMs);
  }, [dataset, deepLinkTimestampMs]);
  const selectionTimestampMs = windowAnchorMs ?? deepLinkTimestampMs;
  const landingWindow = useMemo(
    () => selectionChartWindow(clockMs, selectionTimestampMs, linkedCauseTimestamps),
    [clockMs, selectionTimestampMs, linkedCauseTimestamps]
  );
  const landingWindowLabel = useMemo(() => formatChartWindowEtLabel(landingWindow), [landingWindow]);
  const networkWindow = useMemo(
    () => networkChartWindow(landingWindow, selectionTimestampMs),
    [landingWindow, selectionTimestampMs]
  );
  const networkEvents = useMemo(() => {
    if (selectedGroupId) {
      const group = dataset?.eventGroups?.find((item) => item.id === selectedGroupId);
      const memberIds = new Set(group?.memberIds ?? []);
      return filteredEvents.filter((event) => memberIds.has(event.id));
    }
    if (selectedDate) {
      return filteredEvents.filter((event) => eventEasternDate(event) === selectedDate);
    }
    const windowed = eventsInChartWindow(filteredEvents, networkWindow);
    return includeSelectedWindowEvent(
      windowed,
      dataset?.events ?? [],
      selectedEventId,
      networkWindow
    );
  }, [filteredEvents, networkWindow, dataset, selectedEventId, selectedDate, selectedGroupId]);
  const networkEventIdSet = useMemo(
    () => new Set(networkEvents.map((event) => event.id)),
    [networkEvents]
  );
  const networkEdges = useMemo(() => {
    if (!dataset) return [];
    return dataset.edges.filter(
      (edge) => networkEventIdSet.has(edge.source) && networkEventIdSet.has(edge.target)
    );
  }, [dataset, networkEventIdSet]);
  const assetOptions = useMemo(() => {
    const tickers = new Set<string>(['BTC/USD']);
    for (const item of CHART_TICKERS) {
      if (item.ticker !== 'BTC-USD') tickers.add(item.ticker);
    }
    for (const event of dataset?.events ?? []) {
      for (const move of event.priceMoves ?? []) {
        if (move.ticker) tickers.add(move.ticker === 'BTC-USD' ? 'BTC/USD' : move.ticker);
      }
    }
    return [...tickers];
  }, [dataset]);
  const selectedEventTicker = useMemo(() => {
    if (!chartFollowsSelection || !dataset) return null;
    if (selectedGroupId) {
      const group = dataset.eventGroups?.find((item) => item.id === selectedGroupId);
      const members = new Set(group?.memberIds ?? []);
      return primaryTickerForEvents(dataset.events.filter((event) => members.has(event.id)));
    }
    if (selectedDate) {
      return primaryTickerForEvents(
        dataset.events.filter((event) => eventEasternDate(event) === selectedDate)
      );
    }
    if (!selectedEventId) return null;
    return tickerFromEvent(dataset.events.find((event) => event.id === selectedEventId));
  }, [chartFollowsSelection, selectedEventId, selectedDate, selectedGroupId, dataset]);
  const [heldEventTicker, setHeldEventTicker] = useState<string | null>(null);
  const clearHeldTicker = Boolean((selectedDate || selectedGroupId) && !selectedEventTicker);
  useEffect(() => {
    setHeldEventTicker((previous) =>
      heldChartTicker(chartFollowsSelection, selectedEventTicker, previous, clearHeldTicker)
    );
  }, [chartFollowsSelection, selectedEventTicker, clearHeldTicker]);
  const followedEventTicker = heldChartTicker(
    chartFollowsSelection,
    selectedEventTicker,
    heldEventTicker,
    clearHeldTicker
  );
  const chartTicker = useMemo(
    () =>
      resolveChartTicker(
        searchQuery,
        assetFilter,
        followedEventTicker,
        assetOptions,
        restoredTicker
      ),
    [searchQuery, assetFilter, followedEventTicker, assetOptions, restoredTicker]
  );
  chartTickerRef.current = chartTicker;
  assetFilterRef.current = assetFilter;
  assetOptionsRef.current = assetOptions;
  useEffect(() => {
    if (!dataset || !restoredTicker) return;
    if (!knownChartTicker(restoredTicker, assetOptions)) setRestoredTicker(null);
  }, [dataset, restoredTicker, assetOptions]);
  const chartEvents = useMemo(() => {
    if (!dataset) return [];
    return chartEventsForPlot(dataset.events, {
      signalMode,
      hideCommentary,
      nowMs: clockMs,
      alwaysPlotIds: [deepLinkEventId, selectedEventId],
    });
  }, [dataset, signalMode, hideCommentary, clockMs, deepLinkEventId, selectedEventId]);
  const overlayBtc = btcOverlayDefaultOn(chartTicker, followedEventTicker);
  const overlayBtcOn = overlayPref ?? overlayBtc;
  const urlFollowHydrated = useRef(false);
  useEffect(() => {
    if (!dataset || urlFollowHydrated.current) return;
    urlFollowHydrated.current = true;
    if (!deepLinkEventId) return;
    const eventTicker = tickerFromEvent(dataset.events.find((event) => event.id === deepLinkEventId));
    setChartFollowsSelection(
      chartFollowsEventOnLoad(deepLinkEventId, landingChartUrl.ticker, eventTicker)
    );
  }, [dataset, deepLinkEventId, landingChartUrl.ticker]);

  // Keep chart header state on the URL so a shared link and back/forward reproduce the view.
  // Landing auto-select still replaceStates `?event=`; reader changes push a history entry.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (applyingPopStateRef.current) {
      applyingPopStateRef.current = false;
      historyPushRef.current = false;
      return;
    }
    // Leave the last committed URL alone while a search is still unresolved.
    if (!chartFollowsSelection && isUnresolvedChartSearch(searchQuery, assetOptions)) {
      historyPushRef.current = false;
      return;
    }
    const overlayParam = btcOverlayToggleVisible(chartTicker) ? overlayBtcOn : null;
    // Landing auto-select does not follow the event. Record the chart ticker,
    // including BTC-USD, so Back restores that series instead of the event ticker.
    const persistTicker =
      chartTicker !== DEFAULT_CHART_TICKER ||
      (!chartFollowsSelection && Boolean(selectedEventId));
    const nextSearch = writeChartUrlState(window.location.search, {
      eventId: selectedEventId,
      ticker: persistTicker ? chartTicker : null,
      indicators: chartIndicators,
      overlay: overlayParam,
      range: statusFilter as ChartRangeFilter,
    });
    const current = window.location.search || '';
    if (nextSearch === current) {
      historyPushRef.current = false;
      return;
    }
    const href = `${window.location.pathname}${nextSearch}${window.location.hash}`;
    if (historyPushRef.current) window.history.pushState(window.history.state, '', href);
    else window.history.replaceState(window.history.state, '', href);
    historyPushRef.current = false;
  }, [
    selectedEventId,
    chartTicker,
    chartIndicators,
    overlayBtcOn,
    statusFilter,
    searchQuery,
    assetOptions,
    chartFollowsSelection,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      applyingPopStateRef.current = true;
      const url = readChartUrlState(window.location.search);
      const safeTicker = url.ticker
        ? knownChartTicker(url.ticker, assetOptionsRef.current)
        : null;
      selectionClearedRef.current = url.eventId === null;
      landingSelectionPendingRef.current = false;
      setChartV2(isChartV2Search(window.location.search));
      setSelectedEventId(url.eventId);
      setSelectedGroupId(null);
      setSelectedDate(null);
      setDeepLinkEventId(url.eventId);
      setRestoredTicker(safeTicker);
      setChartIndicators(url.indicators);
      setOverlayPref(url.overlay);
      setStatusFilter(url.range ?? 'all');
      setAssetFilter('BTC/USD');
      const poppedEvent = url.eventId
        ? dataset?.events.find((event) => event.id === url.eventId) ?? null
        : null;
      setWindowAnchorMs(
        poppedEvent && Number.isFinite(poppedEvent.timestampMs) ? poppedEvent.timestampMs : null
      );
      const eventTicker = poppedEvent ? tickerFromEvent(poppedEvent) : null;
      const follows = chartFollowsEventOnLoad(url.eventId, safeTicker, eventTicker);
      setChartFollowsSelection(follows);
      // Restore the ticker search so Back keeps the search window, not only the series.
      setSearchQuery(
        !follows && safeTicker && safeTicker !== DEFAULT_CHART_TICKER ? safeTicker : ''
      );
      urlFollowHydrated.current = true;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [dataset]);

  const handleReturnHome = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainPrimaryClick(event)) return;
    event.preventDefault();
    const next = createHomeResetState();
    selectionClearedRef.current = true;
    landingSelectionPendingRef.current = false;
    historyPushRef.current = false;
    setChartV2(false);
    setView(next.view);
    setSelectedEventId(next.selectedEventId);
    setDeepLinkEventId(next.deepLinkEventId);
    setWindowAnchorMs(next.windowAnchorMs);
    setChartFollowsSelection(next.chartFollowsSelection);
    setGroupViewOpen(false);
    setHeldEventTicker(next.heldEventTicker);
    setRestoredTicker(next.restoredTicker);
    setSearchQuery(next.searchQuery);
    setCategoryGroup(next.categoryGroup);
    setStatusFilter(next.statusFilter);
    setAssetFilter(next.assetFilter);
    setChartIndicators(next.chartIndicators);
    setOverlayPref(next.overlayPref);
    setSelectedEntityName(next.selectedEntityName);
    setSelectedDate(next.selectedDate);
    setSelectedGroupId(null);
    setHoveredEventId(next.hoveredEventId);
    setCompareEventIds(next.compareEventIds);
    setActionNotice(null);
    setHomeResetCount((count) => count + 1);
    setForecastOnly(false);
    setJourney(null);
    if (typeof window !== 'undefined' && needsHomeUrlNavigation(window.location)) {
      window.history.pushState(window.history.state, '', HOME_PATH);
    }
  }, []);

  const handleJourneyComplete = useCallback((state: LandingJourneyState) => {
    setJourney(state);
    // A finished cause search or prediction check is a reader choice, so a later
    // graph revalidation must not replace it with the default `/` landing row.
    if (state.choice === 'top-down' || state.choice === 'bottom-up') {
      landingSelectionPendingRef.current = false;
    }
    if (state.choice === 'top-down') {
      setForecastOnly(true);
      setView('ledger');
      return;
    }
    setForecastOnly(false);
    if (state.choice === 'bottom-up') {
      setView('split');
      if (state.timestampMs != null) {
        setWindowAnchorMs(state.timestampMs);
        setChartFollowsSelection(true);
      }
    }
  }, []);

  const handleShowAllEvents = useCallback(() => {
    setForecastOnly(false);
  }, []);

  const handleChangeJourneyAnswers = useCallback(() => {
    clearStoredLandingJourney();
    setJourney(null);
    setForecastOnly(false);
    journeyFocusApplied.current = null;
    setJourneyResetToken((count) => count + 1);
  }, []);

  useEffect(() => {
    // Keep the remembered auto-select in step with the landing row. A stale
    // cache can pick an older event first; fresh data then moves `/` to the
    // latest past event, and a reload must still treat that URL as landing state.
    if (deepLinkEventId || !selectedEventId || !landingSelectionPendingRef.current) return;
    writeLandingAutoEventId(selectedEventId);
  }, [deepLinkEventId, selectedEventId]);

  useEffect(() => {
    if (!dataset || journey?.choice !== 'bottom-up' || journey.timestampMs == null) return;
    if (journeyFocusApplied.current === journey.timestampMs) return;
    journeyFocusApplied.current = journey.timestampMs;
    setWindowAnchorMs(journey.timestampMs);
    setChartFollowsSelection(true);
    if (deepLinkEventId) return;
    const focus = journeyFocus({
      timestampMs: journey.timestampMs,
      events: dataset.events,
      edges: dataset.edges,
      eventGroups: dataset.eventGroups ?? [],
    });
    if (!focus.nearestEventId) return;
    landingSelectionPendingRef.current = false;
    setSelectedEventId(focus.nearestEventId);
  }, [dataset, journey, deepLinkEventId]);
  const showUpcomingRange = useMemo(
    () => (dataset?.events ?? []).some((event) => isUpcomingStatus(event.status)),
    [dataset]
  );
  useEffect(() => {
    if (!showUpcomingRange && statusFilter === 'upcoming') setStatusFilter('all');
  }, [showUpcomingRange, statusFilter]);
  const filtersMenu = (
    <ChartFiltersMenu
      range={statusFilter}
      onRangeChange={handleRangeChange}
      eventType={categoryGroup}
      onEventTypeChange={setCategoryGroup}
      asset={assetFilter}
      assets={assetOptions}
      onAssetChange={handleAssetChange}
      showUpcoming={showUpcomingRange}
    />
  );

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

  return (
    <div className="min-h-screen bg-chrome text-ink flex flex-col">
      <VisitorMutationBridge onChange={onMutationAccess} />
      {/* Brand and actions stay on the first row. Tabs get a full-width scroll row on phones. */}
      <header className="sticky top-0 z-30 bg-surface border-b border-line">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 sm:h-14 flex flex-col sm:flex-row sm:items-center gap-x-4">
          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 py-2 sm:contents">
            <a
              href={HOME_PATH}
              onClick={handleReturnHome}
              aria-label="MarketMovers — Return to home page"
              className="font-bold text-[15px] tracking-tight text-ink hover:text-link transition-colors shrink-0 sm:order-1 inline-flex items-center min-h-11 sm:min-h-0"
            >
              MarketMovers
            </a>
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 sm:order-3 sm:shrink-0 sm:gap-2">
              <LastUpdatedBadge
                meta={meta}
                fallbackIso={dataset?.updatedAt}
                className="hidden md:flex flex-col shrink-0 text-right min-h-8 min-w-[11.5rem]"
              />
              <VisitorAuthControls />
              <button
                type="button"
                onClick={() => {
                  setModalTab('research');
                  setModalOpen(true);
                }}
                className="relative shrink-0 inline-flex items-center justify-center gap-1.5 min-h-11 min-w-11 px-3.5 text-xs font-semibold bg-brand text-white border border-brand-border rounded-lg hover:bg-brand-hover transition-colors whitespace-nowrap max-[389px]:px-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="max-[389px]:sr-only">Add Event</span>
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
                    ? 'text-ink font-semibold'
                    : 'text-muted hover:text-ink'
                }`}
              >
                {item.label}
                {view === item.id && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-brand" />
                )}
              </button>
            ))}
          </nav>
        </div>
        {/* Narrow screens: the readout sits on its own line so the nav never clips */}
        <div className="md:hidden border-t border-line bg-inset">
          <LastUpdatedBadge
            meta={meta}
            fallbackIso={dataset?.updatedAt}
            className="max-w-[1600px] mx-auto px-4 sm:px-6 py-1.5 flex flex-row flex-wrap gap-x-3"
          />
        </div>
      </header>

      <NonProdDbBanner />

      {actionNotice && (
        <p
          role="status"
          className="max-w-[1600px] mx-auto px-4 sm:px-6 pt-3 text-xs text-link"
        >
          {actionNotice}
        </p>
      )}

      {/* Main Workspace */}
      <main className="flex-1 max-w-[1600px] w-full min-w-0 mx-auto px-4 sm:px-6 py-4 space-y-3">
        <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-ink">
          Market Movers Timeline
        </h1>
        <LandingExplainer />
        <LandingJourney
          key={journeyResetToken}
          events={dataset?.events ?? []}
          clockMs={clockMs}
          resetToken={journeyResetToken}
          onComplete={handleJourneyComplete}
        />
        {journey?.choice === 'bottom-up' && journey.timestampMs != null && dataset && (
          <JourneyFocusPanel
            timestampMs={journey.timestampMs}
            events={dataset.events}
            edges={dataset.edges}
            eventGroups={dataset.eventGroups ?? []}
            onSelectEvent={handleSelectEvent}
          />
        )}
        {forecastOnly && (
          <p className="text-sm text-muted" data-testid="journey-forecasts-note">
            Predicted events. Open one to see what prices did afterwards.
          </p>
        )}
        {(journey != null || readStoredLandingJourney() != null) && (
          <div className="flex flex-wrap gap-3">
            {forecastOnly && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center text-sm font-medium text-link hover:text-ink"
                onClick={handleShowAllEvents}
              >
                Show all events
              </button>
            )}
            <button
              type="button"
              className="inline-flex min-h-11 items-center text-sm font-medium text-link hover:text-ink"
              onClick={handleChangeJourneyAnswers}
            >
              Change answers
            </button>
          </div>
        )}

        {/* Loading / Error States */}
        {loading && <WorkspaceLoadingShell />}

        {error && !loading && (
          <div className="bg-surface border border-loss rounded-xl p-4 text-sm text-ink">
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
                    events={networkEvents}
                    edges={networkEdges}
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
                    windowMinMs={networkWindow.minMs}
                    windowMaxMs={networkWindow.maxMs}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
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
                      events={chartEvents}
                      listEvents={filteredEvents}
                      totalUnfilteredCount={dataset.events.length}
                      edges={filteredEdges}
                      prices={dataset.prices}
                      timezone={timezone}
                      signalMode={signalMode}
                      searchQuery={searchQuery}
                      onChangeSearchQuery={handleSearchQuery}
                      selectedEventId={selectedEventId}
                      selectedDate={selectedDate}
                      selectedGroupId={selectedGroupId}
                      hoveredEventId={hoveredEventId}
                      compareEventIds={compareEventIds}
                      onSelectEvent={handleSelectEvent}
                      onSelectDate={handleSelectDate}
                      onSelectGroup={handleSelectGroup}
                      onSearchSelectEvent={handleSearchSelectEvent}
                      onResetLanding={handleResetLanding}
                      onClearSelection={handleClearSelection}
                      onHoverEvent={setHoveredEventId}
                      onToggleCompare={handleToggleCompare}
                      orientation={timelineOrientation}
                      onChangeOrientation={setTimelineOrientation}
                      compact
                      focusTimestampMs={deepLinkTimestampMs}
                      selectionTimestampMs={selectionTimestampMs}
                      clockMs={clockMs}
                      filtersMenu={filtersMenu}
                      windowLabel={landingWindowLabel}
                      chartTicker={chartTicker}
                      overlayBtc={overlayBtc}
                      overlayBtcOn={overlayBtcOn}
                      onChangeOverlayBtcOn={handleOverlayBtcOn}
                      onEmptyTicker={handleEmptyTicker}
                      indicators={chartIndicators}
                      onChangeIndicators={handleChartIndicators}
                      ledUpToEvents={ledUpTo}
                      homeResetCount={homeResetCount}
                      eventGroups={dataset.eventGroups ?? []}
                      groupTickerEvents={dataset.events}
                      groupSeriesEnabled={groupViewOpen}
                      onOpenGroupView={handleOpenGroupView}
                    />
                  )}
                </div>

                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
                    ledUpToEvents={ledUpTo}
                    eventGroups={dataset.eventGroups ?? []}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    selectedGroupId={selectedGroupId}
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
                      events={chartEvents}
                      listEvents={filteredEvents}
                      totalUnfilteredCount={dataset.events.length}
                      edges={filteredEdges}
                      prices={dataset.prices}
                      timezone={timezone}
                      signalMode={signalMode}
                      searchQuery={searchQuery}
                      onChangeSearchQuery={handleSearchQuery}
                      selectedEventId={selectedEventId}
                      selectedDate={selectedDate}
                      selectedGroupId={selectedGroupId}
                      hoveredEventId={hoveredEventId}
                      compareEventIds={compareEventIds}
                      onSelectEvent={handleSelectEvent}
                      onSelectDate={handleSelectDate}
                      onSelectGroup={handleSelectGroup}
                      onSearchSelectEvent={handleSearchSelectEvent}
                      onResetLanding={handleResetLanding}
                      onClearSelection={handleClearSelection}
                      onHoverEvent={setHoveredEventId}
                      onToggleCompare={handleToggleCompare}
                      orientation={timelineOrientation}
                      onChangeOrientation={setTimelineOrientation}
                      focusTimestampMs={deepLinkTimestampMs}
                      selectionTimestampMs={selectionTimestampMs}
                      clockMs={clockMs}
                      filtersMenu={filtersMenu}
                      windowLabel={landingWindowLabel}
                      chartTicker={chartTicker}
                      overlayBtc={overlayBtc}
                      overlayBtcOn={overlayBtcOn}
                      onChangeOverlayBtcOn={handleOverlayBtcOn}
                      onEmptyTicker={handleEmptyTicker}
                      indicators={chartIndicators}
                      onChangeIndicators={handleChartIndicators}
                      ledUpToEvents={ledUpTo}
                      homeResetCount={homeResetCount}
                      eventGroups={dataset.eventGroups ?? []}
                      groupTickerEvents={dataset.events}
                      groupSeriesEnabled={groupViewOpen}
                      onOpenGroupView={handleOpenGroupView}
                    />
                  )}
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
                    ledUpToEvents={ledUpTo}
                    eventGroups={dataset.eventGroups ?? []}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    selectedGroupId={selectedGroupId}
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
                    events={networkEvents}
                    edges={networkEdges}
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
                    windowMinMs={networkWindow.minMs}
                    windowMaxMs={networkWindow.maxMs}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
                    filtersMenu={filtersMenu}
                  />
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
                    ledUpToEvents={ledUpTo}
                    eventGroups={dataset.eventGroups ?? []}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    selectedGroupId={selectedGroupId}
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
                  <Suspense fallback={<WorkspaceLoadingShell />}>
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
                    filtersMenu={filtersMenu}
                    clockMs={clockMs}
                  />
                  </Suspense>
                </div>
                <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-18">
                  <EventDetailPanel
                    selectedEvent={selectedEvent}
                    canMutate={canMutate}
                    clockMs={clockMs}
                    chartTicker={chartTicker}
                    ledUpToEvents={ledUpTo}
                    eventGroups={dataset.eventGroups ?? []}
                    selectedEntityName={selectedEntityName}
                    selectedDate={selectedDate}
                    selectedGroupId={selectedGroupId}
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

      {/* Research and Manual Add Modal */}
      {dataset && modalOpen && (
        <Suspense fallback={null}>
          <ResearchAndAddModal
            open={modalOpen}
            initialTab={modalTab}
            existingEvents={dataset.events}
            onClose={() => setModalOpen(false)}
            onAddEvent={handleAddEvent}
          />
        </Suspense>
      )}
    </div>
  );
}
