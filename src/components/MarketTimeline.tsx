import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  GitCommitHorizontal,
  GitCommitVertical,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  categoryMeta,
  RELATION_LABELS,
  type DisplayTimezone,
  type MarketEventNode,
  type MarketGraphEdge,
  type PricePoint,
} from '../types/market-graph';
import {
  formatBtcPrice,
  formatEventTime,
  formatPct,
  eventEasternDate,
  formatShortDate,
  type SignalFilterMode,
} from '../lib/graph-analytics';
import { ET_ZONE } from '../lib/et-ticks';
import { plottedChartEvents } from '../lib/chart-plotted-events';
import { searchChartWindow, type ChartTimeWindow } from '../lib/chart-search-window';
import {
  formatChartWindowEtLabel,
  selectionChartWindow,
} from '../lib/chart-default-window';
import { moverShortText, moverShortTooltip, moverTextCanExpand } from '../lib/mover-text';
import { showsExpectedBadge } from '../lib/v3-dataset-map';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpectedBadge } from './ExpectedBadge';
import { ExpandableMoverText, moverExpandKeyDown } from './ExpandableMoverText';
import { PriceChart } from './PriceChart';
import {
  DEFAULT_CHART_TICKER,
  chartFeedCaption,
  chartHeading,
} from '../lib/chart-ticker';
import { SMA_200_PERIOD, SMA_50_PERIOD } from '../lib/chart-sma';
import { EMA_20_PERIOD } from '../lib/chart-indicators';
import {
  EMPTY_CHART_INDICATORS,
  type ChartIndicatorState,
} from '../lib/chart-url-state';
import { chartCatalystMove } from '../lib/chart-catalyst';
import { btcOverlayToggleVisible } from '../lib/chart-event-ticker';
import { EventSidePanel } from './EventSidePanel';
import { LedUpToList } from './LedUpToList';
import { groupChartTickers, groupTickersForChart, tickersForEvents } from '../lib/chart-group-tickers';
import { windowCoveringEvents } from '../lib/event-panel-list';
import { storyFlags } from '../lib/chart-story-flags';
import { storyLinkedMovers, storyReading, type StoryPanelReading } from '../lib/story-reading';
import type { EventGroupMembership } from '../types/market-graph';

export type TimelineOrientation = 'horizontal' | 'vertical';

const FALLBACK_CUTOFF_MS = Date.UTC(2026, 11, 7, 16, 0, 0);

function formatFullEtDate(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: ET_ZONE,
    timeZoneName: 'short',
  }).format(new Date(ms));
}

export interface MarketTimelineProps {
  events: readonly MarketEventNode[];
  /** Search, range, type, and Asset filter the side list only. Defaults to `events`. */
  listEvents?: readonly MarketEventNode[];
  totalUnfilteredCount: number;
  edges: readonly MarketGraphEdge[];
  prices: readonly PricePoint[];
  timezone: DisplayTimezone;
  signalMode: SignalFilterMode;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  selectedEventId: string | null;
  selectedDate?: string | null;
  selectedGroupId?: string | null;
  hoveredEventId: string | null;
  compareEventIds: readonly string[];
  onSelectEvent: (id: string) => void;
  onSelectDate?: (date: string) => void;
  onSelectGroup?: (groupId: string) => void;
  /** Search may auto-select a match without moving the chart or the landing window. */
  onSearchSelectEvent?: (id: string) => void;
  /** Reset returns the chart and selection to the page-load landing window. */
  onResetLanding?: () => void;
  onClearSelection?: () => void;
  onHoverEvent: (id: string | null) => void;
  onToggleCompare: (id: string) => void;
  orientation: TimelineOrientation;
  onChangeOrientation: (orientation: TimelineOrientation) => void;
  compact?: boolean;
  /** UTC timestamp of a `?event=` deep link; centres the default window on that event when needed. */
  focusTimestampMs?: number | null;
  /** UTC timestamp of the current selection; re-centres the chart when that event sits outside the landing window. */
  selectionTimestampMs?: number | null;
  /** Page-load clock. Relative windows stay on this instant for the life of the page. */
  clockMs?: number;
  /** Compact Filters menu, aligned to the right of the chart header. */
  filtersMenu?: React.ReactNode;
  /** US Eastern landing window label, shown with the chart rather than above the network. */
  windowLabel?: string;
  /** Price-feed ticker for the landing chart. Search and the Asset filter set this. */
  chartTicker?: string;
  /** Default the BTC overlay on when a selected non-BTC event is charted. */
  overlayBtc?: boolean;
  /** Header indicator toggles. When omitted, the timeline keeps local state. */
  indicators?: ChartIndicatorState;
  onChangeIndicators?: (next: ChartIndicatorState) => void;
  /** BTC overlay switch. When omitted, the timeline keeps local state. */
  overlayBtcOn?: boolean;
  onChangeOverlayBtcOn?: (on: boolean) => void;
  /** A history ticker with no bars falls back to the event ticker or BTC-USD. */
  onEmptyTicker?: (ticker: string) => void;
  /** Earlier causes of the selected event, including rows the Key Movers filter hid. */
  ledUpToEvents?: readonly MarketEventNode[];
  /** Incrementing signal fired when the reader clicks the brand link to return home. */
  homeResetCount?: number;
  /** Live event groups. A selected member can plot that group's tickers. */
  eventGroups?: readonly EventGroupMembership[];
  /**
   * Full public event set used to read group `price_move` tickers.
   * The plotted `events` list can hide quiet members that still name a ticker.
   */
  groupTickerEvents?: readonly MarketEventNode[];
  /**
   * False while the landing auto-select is showing. Extra group series stay
   * off the first load until the reader opens the event.
   */
  groupSeriesEnabled?: boolean;
  /** Opens the selected group's extra series after the reader asks for them. */
  onOpenGroupView?: () => void;
}

export const MarketTimeline: React.FC<MarketTimelineProps> = ({
  events,
  listEvents,
  totalUnfilteredCount,
  edges,
  prices,
  timezone,
  signalMode,
  searchQuery,
  onChangeSearchQuery,
  selectedEventId,
  selectedDate = null,
  selectedGroupId = null,
  hoveredEventId: _hoveredEventId,
  compareEventIds,
  onSelectEvent,
  onSelectDate,
  onSelectGroup,
  onSearchSelectEvent,
  onResetLanding,
  onClearSelection,
  onHoverEvent,
  onToggleCompare,
  orientation,
  onChangeOrientation,
  compact = false,
  focusTimestampMs = null,
  selectionTimestampMs = null,
  clockMs,
  filtersMenu,
  windowLabel,
  chartTicker = DEFAULT_CHART_TICKER,
  overlayBtc = false,
  indicators,
  onChangeIndicators,
  overlayBtcOn: overlayBtcOnProp,
  onChangeOverlayBtcOn,
  onEmptyTicker,
  ledUpToEvents = [],
  homeResetCount = 0,
  eventGroups = [],
  groupTickerEvents,
  groupSeriesEnabled = true,
  onOpenGroupView,
}) => {
  const [mountedClockMs] = useState(() => Date.now());
  const [localIndicators, setLocalIndicators] = useState<ChartIndicatorState>(EMPTY_CHART_INDICATORS);
  const activeIndicators = indicators ?? localIndicators;
  const setIndicators = (next: ChartIndicatorState) => {
    if (onChangeIndicators) onChangeIndicators(next);
    else setLocalIndicators(next);
  };
  const [dailyBarCount, setDailyBarCount] = useState(0);
  const [volumeAvailable, setVolumeAvailable] = useState(false);
  const [flashEventId, setFlashEventId] = useState<string | null>(null);
  const [revealEventId, setRevealEventId] = useState<string | null>(null);
  const overlayToggleVisible = btcOverlayToggleVisible(chartTicker);
  const [localOverlayBtcOn, setLocalOverlayBtcOn] = useState(overlayBtc);
  const overlayBtcOn = overlayBtcOnProp ?? localOverlayBtcOn;
  const groupedTickers = useMemo(
    () =>
      groupChartTickers({
        selectedEventId,
        events: groupTickerEvents ?? events,
        eventGroups,
        primaryTicker: chartTicker,
      }),
    [selectedEventId, groupTickerEvents, events, eventGroups, chartTicker]
  );
  const listPlotIds = useMemo(() => {
    if (selectedGroupId) {
      const group = eventGroups.find((item) => item.id === selectedGroupId);
      return group ? [...group.memberIds] : [];
    }
    if (selectedDate) {
      return (listEvents ?? events)
        .filter((event) => eventEasternDate(event) === selectedDate)
        .map((event) => event.id);
    }
    return [];
  }, [selectedGroupId, selectedDate, eventGroups, listEvents, events]);
  const groupTickers = useMemo(() => {
    if (listPlotIds.length > 0 && groupSeriesEnabled) {
      const source = groupTickerEvents ?? events;
      const picked = source.filter((event) => listPlotIds.includes(event.id));
      return tickersForEvents(picked, chartTicker);
    }
    return groupTickersForChart({
      chartFollowsSelection: groupSeriesEnabled,
      selectedEventId,
      events: groupTickerEvents ?? events,
      eventGroups,
      primaryTicker: chartTicker,
    });
  }, [
    listPlotIds,
    groupSeriesEnabled,
    selectedEventId,
    groupTickerEvents,
    events,
    eventGroups,
    chartTicker,
  ]);
  const storyGroupMemberIds = useMemo(() => {
    if (!selectedEventId) return [];
    const ids = new Set<string>();
    for (const group of eventGroups) {
      if (!group.memberIds.includes(selectedEventId)) continue;
      for (const id of group.memberIds) ids.add(id);
    }
    return [...ids];
  }, [eventGroups, selectedEventId]);
  const chartStoryFlags = useMemo(
    () =>
      storyFlags({
        selectedEventId,
        events: groupTickerEvents ?? events,
        groupMemberIds: storyGroupMemberIds,
        ledUpToIds: ledUpToEvents.map((event) => event.id),
        nowMs: clockMs ?? mountedClockMs,
        plotEventIds: listPlotIds,
      }),
    [
      selectedEventId,
      groupTickerEvents,
      events,
      storyGroupMemberIds,
      ledUpToEvents,
      clockMs,
      mountedClockMs,
      listPlotIds,
    ]
  );
  const chartStoryReadings = useMemo(() => {
    const source = groupTickerEvents ?? events;
    const byId = new Map(source.map((event) => [event.id, event]));
    const nowMs = clockMs ?? mountedClockMs;
    const readings: Record<string, StoryPanelReading> = {};
    for (const flag of chartStoryFlags) {
      const event = byId.get(flag.eventId);
      if (!event) continue;
      const linked = storyLinkedMovers(
        flag.eventId,
        flag.eventId === selectedEventId
          ? ledUpToEvents
          : chartStoryFlags
              .filter((other) => other.timeMs < flag.timeMs)
              .map((other) => byId.get(other.eventId))
              .filter((item): item is MarketEventNode => Boolean(item)),
        eventGroups
      );
      const reading = storyReading({ event, linked, nowMs });
      readings[flag.eventId] = {
        ...reading,
        eventId: flag.eventId,
        classLabel: flag.classLabel,
        timeMs: flag.timeMs,
        expected: flag.expected,
        createdByName: event.createdByName ?? null,
        verifierName: event.latestVerification?.verifierName ?? null,
        verifiedAtEt: event.latestVerification?.displayTimeEt ?? null,
      };
    }
    return readings;
  }, [
    chartStoryFlags,
    clockMs,
    events,
    groupTickerEvents,
    eventGroups,
    ledUpToEvents,
    mountedClockMs,
    selectedEventId,
  ]);
  const selectedEventWindow = useMemo(() => {
    const selected = events.find((event) => event.id === selectedEventId);
    if (!selected) return null;
    if (!groupSeriesEnabled) return null;
    const group = eventGroups.find((item) => item.memberIds.includes(selected.id));
    if (!group) return null;
    const startMs =
      group.startAtMs != null && Number.isFinite(group.startAtMs) ? group.startAtMs : selected.timestampMs;
    const groupEnd = group?.endAtMs;
    const endMs =
      groupEnd != null && Number.isFinite(groupEnd) && groupEnd > startMs
        ? groupEnd
        : (selected.endTimestampMs ?? null);
    return { startMs, endMs };
  }, [events, selectedEventId, eventGroups, groupSeriesEnabled]);
  const setOverlayBtcOn = (next: boolean | ((on: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(overlayBtcOn) : next;
    if (onChangeOverlayBtcOn) onChangeOverlayBtcOn(value);
    else setLocalOverlayBtcOn(value);
  };
  const sma50Available = dailyBarCount >= SMA_50_PERIOD;
  const emaAvailable = dailyBarCount >= EMA_20_PERIOD;
  const smaAvailable = dailyBarCount >= SMA_200_PERIOD;
  const pageClockMs = clockMs ?? mountedClockMs;
  const [expandedEventIds, setExpandedEventIds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleExpanded = (id: string) => {
    setExpandedEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const panelEvents = listEvents ?? events;
  const linkedCauseTimestamps = useMemo(
    () => ledUpToEvents.map((event) => event.timestampMs),
    [ledUpToEvents]
  );
  const landingWindow = useMemo(
    () =>
      selectionChartWindow(
        pageClockMs,
        selectionTimestampMs ?? focusTimestampMs,
        linkedCauseTimestamps
      ),
    [pageClockMs, selectionTimestampMs, focusTimestampMs, linkedCauseTimestamps]
  );
  const landingWindowLabel = useMemo(() => formatChartWindowEtLabel(landingWindow), [landingWindow]);
  const [customWindow, setCustomWindow] = useState<ChartTimeWindow | null>(null);
  const customWindowRef = useRef(customWindow);
  customWindowRef.current = customWindow;
  const selectedEventIdRef = useRef(selectedEventId);
  selectedEventIdRef.current = selectedEventId;
  const onSelectEventRef = useRef(onSearchSelectEvent ?? onSelectEvent);
  onSelectEventRef.current = onSearchSelectEvent ?? onSelectEvent;
  const onClearSelectionRef = useRef(onClearSelection);
  onClearSelectionRef.current = onClearSelection;
  const searchMatchKey = `${searchQuery.trim()}\0${panelEvents
    .map((event) => event.id)
    .sort()
    .join('\0')}`;
  const appliedSearchKey = useRef<string | null>(null);
  const savedSearchView = useRef<{ window: ChartTimeWindow | null } | undefined>(undefined);
  const [moveHorizon, setMoveHorizon] = useState<'24h' | '1h'>('24h');
  const [showKeyCallouts, setShowKeyCallouts] = useState<boolean>(true);
  const [showCurveMarkers, setShowCurveMarkers] = useState<boolean>(true);

  // Dynamically track the latest real Coinbase candle timestamp so Live BTC never falls behind
  const liveCutoffMs = useMemo(() => {
    const latestPriceMs =
      prices.length > 0 ? prices[prices.length - 1]!.timestampMs : FALLBACK_CUTOFF_MS;
    return Math.max(FALLBACK_CUTOFF_MS, latestPriceMs);
  }, [prices]);

  const liveEndMs = liveCutoffMs + 6 * 3600 * 1000;
  const upcomingStartMs = useMemo(() => {
    const d = new Date(liveCutoffMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  }, [liveCutoffMs]);

  const liveFullLabel = useMemo(() => formatFullEtDate(liveCutoffMs), [liveCutoffMs]);

  // Move the plotted window onto the matches as soon as the query changes.
  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) {
      appliedSearchKey.current = null;
      const saved = savedSearchView.current;
      if (saved === undefined) return;
      savedSearchView.current = undefined;
      setCustomWindow(saved.window);
      return;
    }

    // A live dataset refresh keeps the same matches. Don't undo a manual zoom or pin choice.
    if (appliedSearchKey.current === searchMatchKey) return;
    appliedSearchKey.current = searchMatchKey;

    if (panelEvents.length === 0) {
      if (selectedEventIdRef.current) onClearSelectionRef.current?.();
      // A ticker-only query (NVDA) can match no rows. Keep the landing window
      // instead of leaving a previous search span on screen.
      const saved = savedSearchView.current;
      if (saved !== undefined) setCustomWindow(saved.window);
      return;
    }
    const earliest = panelEvents.reduce((best, event) =>
      event.timestampMs < best.timestampMs ? event : best
    );
    const currentId = selectedEventIdRef.current;
    if (!currentId || !panelEvents.some((event) => event.id === currentId)) {
      onSelectEventRef.current(earliest.id);
    }

    const next = searchChartWindow(panelEvents, { liveCutoffMs, upcomingStartMs, liveEndMs });
    if (!next) return;
    if (savedSearchView.current === undefined) {
      savedSearchView.current = {
        window: customWindowRef.current,
      };
    }
    setCustomWindow((prev) =>
      prev && prev.minMs === next.minMs && prev.maxMs === next.maxMs ? prev : next
    );
  }, [searchQuery, searchMatchKey, panelEvents, liveCutoffMs, upcomingStartMs, liveEndMs]);

  const { minMs, maxMs } = useMemo(() => {
    if (customWindow) return customWindow;
    return landingWindow;
  }, [customWindow, landingWindow]);

  // A Ledger, network, or chart selection that sits outside a zoomed/search window
  // must bring the plotted span back onto the shared landing window.
  const previousSelectionMs = useRef(selectionTimestampMs ?? focusTimestampMs);
  useEffect(() => {
    const selectedMs = selectionTimestampMs ?? focusTimestampMs;
    const previousMs = previousSelectionMs.current;
    previousSelectionMs.current = selectedMs;
    if (selectedMs == null || !Number.isFinite(selectedMs) || selectedMs === previousMs) return;
    if (searchQuery.trim()) return;
    if (selectedMs >= minMs && selectedMs <= maxMs) return;
    setCustomWindow(null);
  }, [selectionTimestampMs, focusTimestampMs, minMs, maxMs, searchQuery]);

  const visiblePrices = useMemo(
    () => prices.filter((p) => p.timestampMs >= minMs && p.timestampMs <= maxMs),
    [prices, minMs, maxMs]
  );

  const chartEvents = useMemo(
    () => plottedChartEvents(searchQuery, events, panelEvents, ledUpToEvents),
    [searchQuery, events, panelEvents, ledUpToEvents]
  );
  const linkedCauseIds = useMemo(
    () => new Set(ledUpToEvents.map((event) => event.id)),
    [ledUpToEvents]
  );

  const isFutureOnlyWindow = visiblePrices.length === 0;
  const isModifiedView = customWindow !== null || searchQuery.trim().length > 0;

  const lastHomeResetRef = useRef(homeResetCount);
  useEffect(() => {
    if (homeResetCount === lastHomeResetRef.current) return;
    lastHomeResetRef.current = homeResetCount;
    savedSearchView.current = undefined;
    appliedSearchKey.current = null;
    setCustomWindow(null);
  }, [homeResetCount]);

  const resetChartView = () => {
    savedSearchView.current = undefined;
    appliedSearchKey.current = null;
    setCustomWindow(null);
    if (searchQuery.trim()) onChangeSearchQuery('');
    onResetLanding?.();
  };

  const fitToFilteredEvents = () => {
    const next = searchChartWindow(panelEvents, { liveCutoffMs, upcomingStartMs, liveEndMs });
    if (!next) return;

    if (!selectedEventId || !panelEvents.some((e) => e.id === selectedEventId)) {
      onSelectEvent(panelEvents[0]!.id);
    }

    setCustomWindow(next);
  };

  const zoomBy = (factor: number) => {
    const center = (minMs + maxMs) / 2;
    const half = ((maxMs - minMs) / 2) * factor;
    const minSpan = 2 * 86400 * 1000;
    const maxSpan = 520 * 86400 * 1000;
    const clampedHalf = Math.max(minSpan / 2, Math.min(maxSpan / 2, half));
    setCustomWindow({
      minMs: Math.round(center - clampedHalf),
      maxMs: Math.round(center + clampedHalf),
    });
  };

  const panBy = (fraction: number) => {
    const shift = (maxMs - minMs) * fraction;
    setCustomWindow({ minMs: Math.round(minMs + shift), maxMs: Math.round(maxMs + shift) });
  };

  const listVisibleEvents = useMemo(() => {
    if (searchQuery.trim()) return [...panelEvents];
    if (selectedGroupId) {
      const group = eventGroups.find((item) => item.id === selectedGroupId);
      const memberIds = new Set(group?.memberIds ?? []);
      return panelEvents.filter((event) => memberIds.has(event.id));
    }
    if (selectedDate) {
      const dayIds = new Set(
        panelEvents.filter((event) => eventEasternDate(event) === selectedDate).map((event) => event.id)
      );
      for (const group of eventGroups) {
        if (group.memberIds.some((id) => dayIds.has(id))) {
          for (const id of group.memberIds) dayIds.add(id);
        }
      }
      return panelEvents.filter((event) => dayIds.has(event.id));
    }
    const windowed = panelEvents.filter(
      (event) => event.timestampMs >= minMs && event.timestampMs <= maxMs
    );
    if (!selectedEventId) return windowed;
    const selectedGroup = eventGroups.find(
      (group) => group.memberIds.includes(selectedEventId) && group.memberIds.length >= 2
    );
    if (!selectedGroup) return windowed;
    const keep = new Set(windowed.map((event) => event.id));
    for (const id of selectedGroup.memberIds) keep.add(id);
    return panelEvents.filter((event) => keep.has(event.id));
  }, [
    panelEvents,
    searchQuery,
    minMs,
    maxMs,
    selectedDate,
    selectedGroupId,
    selectedEventId,
    eventGroups,
  ]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, MarketEventNode[]>();
    const sorted = [...listVisibleEvents].sort((a, b) => b.timestampMs - a.timestampMs);
    for (const ev of sorted) {
      const day = eventEasternDate(ev);
      const list = map.get(day) ?? [];
      list.push(ev);
      map.set(day, list);
    }
    return Array.from(map.entries());
  }, [listVisibleEvents]);

  const eventMap = useMemo(() => new Map(panelEvents.map((e) => [e.id, e])), [panelEvents]);

  useEffect(() => {
    // Availability comes from the primary series daily bars. Overlay on/off
    // must not zero the count: PriceChart does not re-report when only the
    // BTC percent overlay changes.
    setDailyBarCount(0);
    setVolumeAvailable(false);
  }, [chartTicker]);

  useEffect(() => {
    if (overlayBtcOnProp === undefined) {
      setLocalOverlayBtcOn(overlayBtc && btcOverlayToggleVisible(chartTicker));
    }
  }, [chartTicker, overlayBtc, overlayBtcOnProp]);

  const chartSearchField = (
    <div className="relative flex-1">
      <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
      <input
        type="text"
        value={searchQuery}
        onChange={(e) => onChangeSearchQuery(e.target.value)}
        placeholder="Filter chart: cryptography, RSA, AI, Fed..."
        aria-label="Filter chart"
        className="w-full pl-8 pr-7 py-1 text-xs bg-inset border border-line rounded-md text-ink placeholder:text-muted focus:outline-none focus:bg-surface focus:border-brand-border"
      />
      {searchQuery && (
        <button
          type="button"
          aria-label="Clear chart search"
          onClick={() => onChangeSearchQuery('')}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  return (
    <section
      className="flex flex-col bg-surface border border-line rounded-xl overflow-x-clip"
      style={{ minHeight: compact ? 520 : 640 }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-line bg-inset">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink tracking-tight">
            {chartHeading(chartTicker)}
          </h2>
          <p className="text-xs text-muted tabular-nums min-h-8" data-testid="landing-window">
            {windowLabel ? `${windowLabel} · ` : ''}
            {chartFeedCaption(chartTicker, visiblePrices.length)} · showing {listVisibleEvents.length} of{' '}
            {totalUnfilteredCount} rows ({signalMode === 'all' ? 'unfiltered' : 'quiet rows hidden'})
          </p>
          {searchQuery.trim() && panelEvents.length === 0 ? (
            <p role="status" data-testid="chart-search-empty" className="text-xs text-muted">
              No events match this search.
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
          {/* Chart / Feed switcher */}
          <div className="inline-flex items-center p-0.5 bg-raised rounded-lg" aria-label="Chart or feed">
            <button
              type="button"
              onClick={() => onChangeOrientation('horizontal')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                orientation === 'horizontal'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <GitCommitHorizontal className="w-3.5 h-3.5" />
              Chart
            </button>
            <button
              type="button"
              onClick={() => onChangeOrientation('vertical')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                orientation === 'vertical'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <GitCommitVertical className="w-3.5 h-3.5" />
              Feed
            </button>
          </div>
          {filtersMenu}
        </div>
      </div>

      {/* Zoom tools stay with the chart. The ticker search lives in the chart header below. */}
      <div className="px-4 py-2 border-b border-line bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {orientation === 'vertical' ? (
            <div className="flex items-center gap-1.5 flex-1 min-w-[210px] max-w-xs">
              {chartSearchField}
              {searchQuery.trim() && panelEvents.length > 0 && (
                <button
                  type="button"
                  onClick={fitToFilteredEvents}
                  className="px-2 py-1 text-[11px] font-medium rounded-md bg-brand text-white border border-brand-border hover:bg-brand-hover whitespace-nowrap"
                >
                  Zoom ({panelEvents.length})
                </button>
              )}
            </div>
          ) : (
            <div className="flex-1" />
          )}

          {orientation === 'horizontal' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex items-center p-0.5 bg-raised rounded-md text-[11px]">
                <button
                  type="button"
                  onClick={() => setMoveHorizon('24h')}
                  className={`px-1.5 py-0.5 font-mono font-medium rounded ${
                    moveHorizon === '24h' ? 'bg-surface text-ink shadow-xs' : 'text-muted'
                  }`}
                >
                  24h Δ
                </button>
                <button
                  type="button"
                  onClick={() => setMoveHorizon('1h')}
                  className={`px-1.5 py-0.5 font-mono font-medium rounded ${
                    moveHorizon === '1h' ? 'bg-surface text-ink shadow-xs' : 'text-muted'
                  }`}
                >
                  1h Δ
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowCurveMarkers((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                  showCurveMarkers
                    ? 'bg-raised text-ink border-line'
                    : 'bg-surface text-muted border-line'
                }`}
              >
                Pins
              </button>

              <button
                type="button"
                onClick={() => setShowKeyCallouts((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                  showKeyCallouts
                    ? 'bg-raised text-ink border-line'
                    : 'bg-surface text-muted border-line'
                }`}
              >
                Labels
              </button>

              <div className="inline-flex items-center border border-line rounded-md bg-surface overflow-hidden">
                <button
                  type="button"
                  aria-label="Pan earlier"
                  onClick={() => panBy(-0.25)}
                  className="p-1 text-muted hover:bg-raised hover:text-ink"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => zoomBy(0.6)}
                  className="p-1 text-muted hover:bg-raised hover:text-ink border-l border-line"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => zoomBy(1.6)}
                  className="p-1 text-muted hover:bg-raised hover:text-ink border-l border-line"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Pan later"
                  onClick={() => panBy(0.25)}
                  className="p-1 text-muted hover:bg-raised hover:text-ink border-l border-line"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {isModifiedView && (
                <button
                  type="button"
                  onClick={resetChartView}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-line bg-surface text-ink hover:bg-raised whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {orientation === 'horizontal' ? (
        <div
          className="relative flex min-h-[420px] w-full flex-col-reverse bg-surface min-[640px]:h-[560px] min-[640px]:flex-row"
        >
          <EventSidePanel
            events={listVisibleEvents}
            eventGroups={eventGroups}
            selectedEventId={selectedEventId}
            selectedDay={selectedDate}
            selectedGroupId={selectedGroupId}
            timezone={timezone}
            searchQuery={searchQuery}
            onChangeSearchQuery={onChangeSearchQuery}
            onSelectEvent={(id) => {
              onSelectEvent(id);
              setFlashEventId(id);
            }}
            onSelectDay={(day, eventIds) => {
              onSelectDate?.(day);
              const picked = listVisibleEvents.filter((event) => eventIds.includes(event.id));
              const next = windowCoveringEvents(picked);
              if (next) setCustomWindow(next);
            }}
            onSelectGroup={(groupId, eventIds) => {
              onSelectGroup?.(groupId);
              const picked = listVisibleEvents.filter((event) => eventIds.includes(event.id));
              const next = windowCoveringEvents(picked);
              if (next) setCustomWindow(next);
            }}
            revealEventId={revealEventId}
          />
          <div className="relative min-h-[40vh] min-w-0 flex-1 select-none overflow-y-auto min-[640px]:min-h-0">
          <div
            className="flex flex-wrap items-center gap-2 border-b border-line bg-inset px-4 py-2"
            data-testid="chart-header"
          >
            <div className="flex min-w-[210px] flex-1 items-center gap-1.5">
              {chartSearchField}
              {searchQuery.trim() && panelEvents.length > 0 && (
                <button
                  type="button"
                  onClick={fitToFilteredEvents}
                  className="whitespace-nowrap rounded-md border border-brand-border bg-brand px-2 py-1 text-[11px] font-medium text-white hover:bg-brand-hover"
                >
                  Zoom ({panelEvents.length})
                </button>
              )}
            </div>
            {overlayToggleVisible ? (
              <button
                type="button"
                aria-pressed={overlayBtcOn}
                title="Toggle the BTC-USD percent overlay"
                data-testid="btc-overlay-toggle"
                onClick={() => setOverlayBtcOn((on) => !on)}
                className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium ${
                  overlayBtcOn
                    ? 'border-brand-border bg-brand text-white'
                    : 'border-line bg-surface text-muted'
                }`}
              >
                BTC overlay
              </button>
            ) : null}
            {(
              [
                {
                  key: 'sma50' as const,
                  label: 'SMA 50',
                  available: sma50Available,
                  period: SMA_50_PERIOD,
                  title: 'Toggle the 50-day simple moving average',
                },
                {
                  key: 'ema20' as const,
                  label: 'EMA 20',
                  available: emaAvailable,
                  period: EMA_20_PERIOD,
                  title: 'Toggle the 20-day exponential moving average',
                },
                {
                  key: 'sma200' as const,
                  label: 'SMA 200',
                  available: smaAvailable,
                  period: SMA_200_PERIOD,
                  title: 'Toggle the 200-day simple moving average',
                },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={activeIndicators[item.key] && item.available}
                aria-disabled={!item.available}
                disabled={!item.available}
                title={
                  item.available
                    ? item.title
                    : `Needs ${item.period} daily bars (${dailyBarCount} loaded)`
                }
                onClick={() =>
                  setIndicators({ ...activeIndicators, [item.key]: !activeIndicators[item.key] })
                }
                className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium ${
                  activeIndicators[item.key] && item.available
                    ? 'border-brand-border bg-brand text-white'
                    : 'border-line bg-surface text-muted disabled:opacity-60'
                }`}
              >
                {item.label}
              </button>
            ))}
            {volumeAvailable ? (
              <button
                type="button"
                aria-pressed={activeIndicators.volume}
                title="Toggle the volume histogram"
                onClick={() =>
                  setIndicators({ ...activeIndicators, volume: !activeIndicators.volume })
                }
                className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium ${
                  activeIndicators.volume
                    ? 'border-brand-border bg-brand text-white'
                    : 'border-line bg-surface text-muted'
                }`}
              >
                Volume
              </button>
            ) : null}
          </div>
          <PriceChart
            events={chartEvents}
            fallbackPrices={prices}
            selectedEventId={selectedEventId}
            onSelectEvent={onSelectEvent}
            onStoryFlagSelect={(id) => {
              onSelectEvent(id);
              setRevealEventId(id);
              setFlashEventId(id);
            }}
            windowMinMs={minMs}
            windowMaxMs={maxMs}
            focusTimestampMs={focusTimestampMs}
            ticker={chartTicker}
            overlayBtc={groupTickers.length < 2 && overlayToggleVisible && overlayBtcOn}
            groupTickers={groupTickers}
            eventWindow={selectedEventWindow}
            showSma200={activeIndicators.sma200 && smaAvailable}
            showSma50={activeIndicators.sma50 && sma50Available}
            showEma20={activeIndicators.ema20 && emaAvailable}
            showVolume={activeIndicators.volume && volumeAvailable}
            onDailyBarCount={setDailyBarCount}
            onVolumeAvailable={setVolumeAvailable}
            onEmptyTicker={onEmptyTicker}
            linkedCauseIds={linkedCauseIds}
            nowMs={pageClockMs}
            resetSignal={homeResetCount}
            storyFlags={showKeyCallouts ? chartStoryFlags : []}
            storyReadings={showKeyCallouts ? chartStoryReadings : undefined}
            flashEventId={flashEventId}
            onResetView={resetChartView}
          />
          {!groupSeriesEnabled && groupedTickers.length >= 2 && selectedEventId ? (
            <div className="px-4 py-2">
              <button
                type="button"
                data-testid="show-group-prices"
                onClick={() => onOpenGroupView?.()}
                className="min-h-11 rounded-md border border-brand-border bg-brand px-3 text-[12px] font-medium text-white"
              >
                Show the other prices
              </button>
            </div>
          ) : null}


          {/* Contextual Notice Banner when viewing a Future/Scheduled Window beyond live BTC data */}
          {isFutureOnlyWindow && (
            <div className="px-4 py-2 bg-inset border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-ink">
                Scheduled future window — live Coinbase BTC history runs through{' '}
                <span className="font-mono font-medium text-ink">{liveFullLabel}</span>.
              </span>
              <button
                type="button"
                onClick={resetChartView}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md bg-brand text-white border border-brand-border hover:bg-brand-hover whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                Back to {windowLabel ?? landingWindowLabel}
              </button>
            </div>
          )}

          {ledUpToEvents.length > 0 && (
            <div className="border-t border-line bg-inset px-4 py-3">
              <LedUpToList events={ledUpToEvents} timezone={timezone} onSelectEvent={onSelectEvent} />
            </div>
          )}
          </div>
        </div>
      ) : (
        /* Vertical Chronological Event Feed grouped by Date Node */
        <div
          data-testid="event-feed-scroll"
          className="max-h-[520px] overflow-y-auto overscroll-y-contain touch-pan-y divide-y divide-line"
        >
          {eventsByDay.map(([day, dayEvents]) => (
            <div key={day} className="px-4 py-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-mono text-xs font-semibold text-ink tabular-nums">
                  {formatShortDate(day)}
                </h3>
                <span className="font-mono text-[11px] text-muted tabular-nums">
                  {dayEvents.length} {dayEvents.length === 1 ? 'event' : 'events'}
                </span>
              </div>
              <div className="space-y-2">
                {dayEvents.map((ev) => {
                  const cat = categoryMeta(ev.category);
                  const isSelected = selectedEventId === ev.id;
                  const isCompared = compareEventIds.includes(ev.id);
                  const incoming = edges.filter((e) => e.target === ev.id);
                  const outgoing = edges.filter((e) => e.source === ev.id);
                  const canExpand = moverTextCanExpand(ev);
                  const expanded = expandedEventIds.has(ev.id);
                  const assetMove = chartCatalystMove(ev, chartTicker, edges, events);
                  const activate = () => {
                    onSelectEvent(ev.id);
                    if (canExpand) toggleExpanded(ev.id);
                  };
                  return (
                    <div
                      key={ev.id}
                      role="button"
                      tabIndex={0}
                      aria-expanded={canExpand ? expanded : undefined}
                      onClick={activate}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        moverExpandKeyDown(e, activate);
                      }}
                      onMouseEnter={() => onHoverEvent(ev.id)}
                      onMouseLeave={() => onHoverEvent(null)}
                      className={`p-3 rounded-lg border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-raised border-brand-border'
                          : 'bg-surface border-line hover:border-brand-border'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted mb-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono tabular-nums text-ink">
                            {formatEventTime(ev, timezone)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-ink">
                            {cat.shortLabel}
                          </span>
                          {ev.isCommentary && <CommentaryBadge />}
                          {showsExpectedBadge(ev.isForecast, ev.timestampMs, pageClockMs) && (
                            <ExpectedBadge />
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{ev.confidence}</span>
                          {ev.status !== 'occurred' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-link uppercase text-[10px]">
                                {ev.status}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono tabular-nums">
                          {assetMove?.price != null && (
                            <span className="text-ink">{formatBtcPrice(assetMove.price)}</span>
                          )}
                          {assetMove?.pct != null && (
                            <span
                              className={`inline-flex items-center gap-0.5 font-medium ${
                                assetMove.pct < 0 ? 'move-loss' : 'text-link'
                              }`}
                            >
                              {assetMove.pct < 0 ? (
                                <ArrowDownRight className="w-3 h-3" />
                              ) : (
                                <ArrowUpRight className="w-3 h-3" />
                              )}
                              {formatPct(assetMove.pct)} (24h)
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleCompare(ev.id);
                            }}
                            className={`px-2 py-0.5 font-sans text-[10.5px] font-medium rounded border ${
                              isCompared
                                ? 'bg-brand text-white border-brand-border'
                                : 'text-muted border-line'
                            }`}
                          >
                            {isCompared ? 'Pinned' : 'Compare'}
                          </button>
                        </div>
                      </div>
                      <ExpandableMoverText event={ev} expanded={expanded} />
                      {(incoming.length > 0 || outgoing.length > 0) && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 pt-1.5 border-t border-line text-[11px] text-muted">
                          {incoming.map((ed) => {
                            const src = eventMap.get(ed.source);
                            if (!src) return null;
                            return (
                              <button
                                key={ed.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectEvent(src.id);
                                }}
                                className="hover:text-link underline decoration-line underline-offset-2"
                                title={moverShortTooltip(src)}
                              >
                                ← {RELATION_LABELS[ed.type]} by {moverShortText(src)}
                              </button>
                            );
                          })}
                          {outgoing.map((ed) => {
                            const tgt = eventMap.get(ed.target);
                            if (!tgt) return null;
                            return (
                              <button
                                key={ed.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectEvent(tgt.id);
                                }}
                                className="hover:text-link underline decoration-line underline-offset-2"
                                title={moverShortTooltip(tgt)}
                              >
                                {RELATION_LABELS[ed.type]} {moverShortText(tgt)} →
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
