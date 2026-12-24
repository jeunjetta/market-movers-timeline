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
  severityRank,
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
  interpolateBtcPrice,
  type SignalFilterMode,
} from '../lib/graph-analytics';
import { ET_ZONE } from '../lib/et-ticks';
import { formatEasternClock } from '../lib/time-format';
import { searchChartWindow, type ChartTimeWindow } from '../lib/chart-search-window';
import {
  formatChartWindowEtLabel,
  selectionChartWindow,
} from '../lib/chart-default-window';
import { moverShortText, moverShortTooltip, moverTextCanExpand } from '../lib/mover-text';
import { readableTextOn } from '../lib/chrome-palette';
import { showsExpectedBadge } from '../lib/v3-dataset-map';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpectedBadge } from './ExpectedBadge';
import { ExpandableMoverText, moverExpandKeyDown } from './ExpandableMoverText';
import { PriceChart } from './PriceChart';
import {
  DEFAULT_CHART_TICKER,
  chartFeedCaption,
  chartHeading,
  chartHoverHint,
} from '../lib/chart-ticker';
import { SMA_200_PERIOD } from '../lib/chart-sma';
import { chartCatalystMove } from '../lib/chart-catalyst';
import { btcOverlayToggleVisible } from '../lib/chart-event-ticker';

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
  totalUnfilteredCount: number;
  edges: readonly MarketGraphEdge[];
  prices: readonly PricePoint[];
  timezone: DisplayTimezone;
  signalMode: SignalFilterMode;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  selectedEventId: string | null;
  hoveredEventId: string | null;
  compareEventIds: readonly string[];
  onSelectEvent: (id: string) => void;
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
}

function nicePriceTicks(minVal: number, maxVal: number): number[] {
  const span = Math.max(1000, maxVal - minVal);
  const rawStep = span / 5;
  const niceSteps = [1000, 2000, 2500, 5000, 10000, 20000];
  const step = niceSteps.find((s) => s >= rawStep) ?? 10000;
  const start = Math.floor(minVal / step) * step;
  const end = Math.ceil(maxVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + 1; v += step) {
    ticks.push(v);
  }
  return ticks;
}

export const MarketTimeline: React.FC<MarketTimelineProps> = ({
  events,
  totalUnfilteredCount,
  edges,
  prices,
  timezone,
  signalMode,
  searchQuery,
  onChangeSearchQuery,
  selectedEventId,
  hoveredEventId,
  compareEventIds,
  onSelectEvent,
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
}) => {
  const [mountedClockMs] = useState(() => Date.now());
  const [showSma200, setShowSma200] = useState(false);
  const [dailyBarCount, setDailyBarCount] = useState(0);
  const overlayToggleVisible = btcOverlayToggleVisible(chartTicker);
  const [overlayBtcOn, setOverlayBtcOn] = useState(overlayBtc);
  const smaAvailable = dailyBarCount >= SMA_200_PERIOD;
  const pageClockMs = clockMs ?? mountedClockMs;
  const [expandedEventIds, setExpandedEventIds] = useState<ReadonlySet<string>>(() => new Set());
  const [readoutExpanded, setReadoutExpanded] = useState(false);
  const toggleExpanded = (id: string) => {
    setExpandedEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const landingWindow = useMemo(
    () => selectionChartWindow(pageClockMs, selectionTimestampMs ?? focusTimestampMs),
    [pageClockMs, selectionTimestampMs, focusTimestampMs]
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
  const searchMatchKey = `${searchQuery.trim()}\0${events
    .map((event) => event.id)
    .sort()
    .join('\0')}`;
  const appliedSearchKey = useRef<string | null>(null);
  const savedSearchView = useRef<{ window: ChartTimeWindow | null } | undefined>(undefined);
  const [moveHorizon, setMoveHorizon] = useState<'24h' | '1h'>('24h');
  const [showKeyCallouts, setShowKeyCallouts] = useState<boolean>(true);
  const [showCurveMarkers, setShowCurveMarkers] = useState<boolean>(true);
  const [scrubX, setScrubX] = useState<number | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>(880);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 220) setWidth(el.clientWidth);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

    if (events.length === 0) {
      if (selectedEventIdRef.current) onClearSelectionRef.current?.();
      // A ticker-only query (NVDA) can match no rows. Keep the landing window
      // instead of leaving a previous search span on screen.
      const saved = savedSearchView.current;
      if (saved !== undefined) setCustomWindow(saved.window);
      return;
    }
    const earliest = events.reduce((best, event) =>
      event.timestampMs < best.timestampMs ? event : best
    );
    const currentId = selectedEventIdRef.current;
    if (!currentId || !events.some((event) => event.id === currentId)) {
      onSelectEventRef.current(earliest.id);
    }

    const next = searchChartWindow(events, { liveCutoffMs, upcomingStartMs, liveEndMs });
    if (!next) return;
    if (savedSearchView.current === undefined) {
      savedSearchView.current = {
        window: customWindowRef.current,
      };
    }
    setCustomWindow((prev) =>
      prev && prev.minMs === next.minMs && prev.maxMs === next.maxMs ? prev : next
    );
  }, [searchQuery, searchMatchKey, events, liveCutoffMs, upcomingStartMs, liveEndMs]);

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
    setScrubX(null);
  }, [selectionTimestampMs, focusTimestampMs, minMs, maxMs, searchQuery]);

  const visiblePrices = useMemo(
    () => prices.filter((p) => p.timestampMs >= minMs && p.timestampMs <= maxMs),
    [prices, minMs, maxMs]
  );

  const visibleEvents = useMemo(
    () => events.filter((e) => e.timestampMs >= minMs && e.timestampMs <= maxMs),
    [events, minMs, maxMs]
  );

  const isFutureOnlyWindow = visiblePrices.length === 0;
  const isModifiedView = customWindow !== null || searchQuery.trim().length > 0;

  const resetChartView = () => {
    savedSearchView.current = undefined;
    appliedSearchKey.current = null;
    setCustomWindow(null);
    setScrubX(null);
    if (searchQuery.trim()) onChangeSearchQuery('');
    onResetLanding?.();
  };

  const fitToFilteredEvents = () => {
    const next = searchChartWindow(events, { liveCutoffMs, upcomingStartMs, liveEndMs });
    if (!next) return;
    setScrubX(null);

    // Immediately select a matched event so the full-sentence readout card updates right away
    if (!selectedEventId || !events.some((e) => e.id === selectedEventId)) {
      onSelectEvent(events[0]!.id);
    }

    setCustomWindow(next);
  };

  // Chart layout geometry
  const pricePanelH = compact ? 240 : 296;
  const margin = { top: 34, right: 20, bottom: 32, left: 62 };
  const innerW = Math.max(240, width - margin.left - margin.right);

  const xScale = (ms: number): number => {
    if (maxMs <= minMs) return margin.left;
    return margin.left + ((ms - minMs) / (maxMs - minMs)) * innerW;
  };

  const yPrice = (val: number) => {
    const vals = visiblePrices.map((p) => p.btc).filter((v) => v > 0);
    const rawMin = vals.length > 0 ? Math.min(...vals) : 40000;
    const rawMax = vals.length > 0 ? Math.max(...vals) : 90000;
    const ticks = nicePriceTicks(rawMin - 1500, rawMax + 2000);
    const yMin = ticks[0] ?? 40000;
    const yMax = ticks[ticks.length - 1] ?? 90000;
    const t = (val - yMin) / Math.max(1, yMax - yMin);
    return margin.top + pricePanelH - t * pricePanelH;
  };

  const plottedEvents = useMemo(() => {
    return visibleEvents.map((ev) => {
      const x = xScale(ev.timestampMs);
      const priceVal = ev.btcPriceAtTime ?? interpolateBtcPrice(prices, ev.timestampMs);
      const py =
        ev.status === 'occurred' && priceVal !== null && !isFutureOnlyWindow
          ? yPrice(priceVal)
          : margin.top + pricePanelH * 0.56;
      const movePct = moveHorizon === '24h' ? ev.btcMove24hPct : ev.btcMove1hPct;
      return { event: ev, x, py, priceVal, movePct };
    });
  }, [visibleEvents, prices, yPrice, pricePanelH, moveHorizon, isFutureOnlyWindow]);

  // Strict collision-free numbered key catalyst pins (1..6, guaranteed >= 38px apart so zero overlap on phones/tablets)
  const cleanCallouts = useMemo(() => {
    if (!showKeyCallouts) return [];
    const ranked = [...plottedEvents]
      .filter(
        (p) =>
          severityRank(p.event.severity) >= 4 ||
          p.event.id === selectedEventId ||
          searchQuery.trim().length > 0
      )
      .sort((a, b) => {
        if (a.event.id === selectedEventId) return -1;
        if (b.event.id === selectedEventId) return 1;
        if (b.event.severity !== a.event.severity) return severityRank(b.event.severity) - severityRank(a.event.severity);
        return Math.abs(b.movePct ?? 0) - Math.abs(a.movePct ?? 0);
      });

    const maxPins = Math.max(4, Math.min(6, Math.floor(innerW / 72)));
    const chosen: typeof plottedEvents = [];
    for (const item of ranked) {
      if (chosen.length >= maxPins) break;
      if (item.x < margin.left + 16 || item.x > margin.left + innerW - 16) continue;
      if (chosen.every((c) => Math.abs(c.x - item.x) >= 38)) {
        chosen.push(item);
      }
    }
    return chosen.sort((a, b) => a.x - b.x);
  }, [plottedEvents, showKeyCallouts, selectedEventId, innerW, searchQuery]);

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

  const scrubInfo = useMemo(() => {
    if (scrubX === null) return null;
    const clampedX = Math.max(margin.left, Math.min(margin.left + innerW, scrubX));
    const frac = (clampedX - margin.left) / Math.max(1, innerW);
    const ms = minMs + frac * (maxMs - minMs);
    const btc = ms <= liveCutoffMs ? interpolateBtcPrice(prices, ms) : null;

    let nearest: (typeof plottedEvents)[number] | null = null;
    let bestDist = 18;
    for (const item of plottedEvents) {
      const d = Math.abs(item.x - clampedX);
      if (d < bestDist) {
        bestDist = d;
        nearest = item;
      }
    }
    return { x: clampedX, ms, btc, nearest };
  }, [scrubX, innerW, minMs, maxMs, prices, plottedEvents, liveCutoffMs]);

  const focusedEvent = useMemo(() => {
    const id = hoveredEventId ?? scrubInfo?.nearest?.event.id ?? selectedEventId;
    return id ? (events.find((e) => e.id === id) ?? null) : null;
  }, [hoveredEventId, scrubInfo, selectedEventId, events]);
  const focusedMove = focusedEvent
    ? chartCatalystMove(focusedEvent, chartTicker, edges, events)
    : null;

  useEffect(() => {
    setReadoutExpanded(false);
  }, [focusedEvent?.id]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, MarketEventNode[]>();
    const sorted = [...visibleEvents].sort((a, b) => b.timestampMs - a.timestampMs);
    for (const ev of sorted) {
      const day = eventEasternDate(ev);
      const list = map.get(day) ?? [];
      list.push(ev);
      map.set(day, list);
    }
    return Array.from(map.entries());
  }, [visibleEvents]);

  const eventMap = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

  useEffect(() => {
    setShowSma200(false);
    setDailyBarCount(0);
    setOverlayBtcOn(overlayBtc && btcOverlayToggleVisible(chartTicker));
  }, [chartTicker, overlayBtc]);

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
      className="flex flex-col bg-surface border border-line rounded-xl overflow-hidden"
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
            {chartFeedCaption(chartTicker, visiblePrices.length)} · showing {visibleEvents.length} of{' '}
            {totalUnfilteredCount} rows ({signalMode === 'all' ? 'unfiltered' : 'quiet rows hidden'})
          </p>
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
              {searchQuery.trim() && events.length > 0 && (
                <button
                  type="button"
                  onClick={fitToFilteredEvents}
                  className="px-2 py-1 text-[11px] font-medium rounded-md bg-brand text-white border border-brand-border hover:bg-brand-hover whitespace-nowrap"
                >
                  Zoom ({events.length})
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

      {/* Full-Sentence Live Readout Card (zero 3-word truncation on tablet/mobile!) */}
      <div className="px-4 py-2.5 bg-inset border-b border-line text-xs space-y-1">
        {chartTicker === DEFAULT_CHART_TICKER && scrubInfo && !scrubInfo.nearest && scrubInfo.btc !== null ? (
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="text-muted">{formatEasternClock(scrubInfo.ms)}</span>
            <span className="font-semibold text-link">
              Coinbase BTC/USD: {formatBtcPrice(scrubInfo.btc)}
            </span>
          </div>
        ) : focusedEvent ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: categoryMeta(focusedEvent.category).color }}
                />
                <span className="font-mono text-ink font-medium tabular-nums">
                  {formatEventTime(focusedEvent, timezone)}
                </span>
                <span className="text-muted" aria-hidden="true">·</span>
                <span className="font-semibold text-ink">
                  {categoryMeta(focusedEvent.category).shortLabel}
                </span>
              </div>
              {focusedMove ? (
                <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                  {focusedMove.price != null && (
                    <span className="text-ink">
                      {chartTicker === DEFAULT_CHART_TICKER ? 'BTC ' : `${chartTicker} `}
                      {formatBtcPrice(focusedMove.price)}
                    </span>
                  )}
                  {chartTicker === DEFAULT_CHART_TICKER && (
                    <span
                      className={
                        (focusedEvent.btcMove1hPct ?? 0) < 0
                          ? 'move-loss'
                          : (focusedEvent.btcMove1hPct ?? 0) > 0
                            ? 'text-link'
                            : 'text-muted'
                      }
                    >
                      {focusedEvent.btcMove1hPct === null ? '' : `1h ${formatPct(focusedEvent.btcMove1hPct)}`}
                    </span>
                  )}
                  {focusedMove.pct != null && (
                    <span
                      className={`font-semibold ${
                        focusedMove.pct < 0
                          ? 'move-loss'
                          : focusedMove.pct > 0
                            ? 'text-link'
                            : 'text-muted'
                      }`}
                    >
                      {`24h ${formatPct(focusedMove.pct)}`}
                    </span>
                  )}
                </div>
              ) : null}
            </div>
            {moverTextCanExpand(focusedEvent) ? (
              <div
                role="button"
                tabIndex={0}
                aria-expanded={readoutExpanded}
                data-testid="chart-readout-short"
                onClick={() => setReadoutExpanded((open) => !open)}
                onKeyDown={(e) => moverExpandKeyDown(e, () => setReadoutExpanded((open) => !open))}
                className="cursor-pointer rounded-md -mx-1 px-1 py-0.5 hover:bg-raised"
              >
                <ExpandableMoverText event={focusedEvent} expanded={readoutExpanded} />
              </div>
            ) : (
              <p className="text-xs font-medium text-ink leading-relaxed" data-testid="chart-readout-short">
                {moverShortText(focusedEvent)}
              </p>
            )}
          </>
        ) : (
          <span className="text-muted">
            {chartHoverHint(chartTicker)}
          </span>
        )}
      </div>

      {orientation === 'horizontal' ? (
        <div ref={containerRef} className="relative w-full select-none bg-surface">
          <div
            className="flex flex-wrap items-center gap-2 border-b border-line bg-inset px-4 py-2"
            data-testid="chart-header"
          >
            <div className="flex min-w-[210px] flex-1 items-center gap-1.5">
              {chartSearchField}
              {searchQuery.trim() && events.length > 0 && (
                <button
                  type="button"
                  onClick={fitToFilteredEvents}
                  className="whitespace-nowrap rounded-md border border-brand-border bg-brand px-2 py-1 text-[11px] font-medium text-white hover:bg-brand-hover"
                >
                  Zoom ({events.length})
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
            <button
              type="button"
              aria-pressed={showSma200 && smaAvailable}
              aria-disabled={!smaAvailable}
              disabled={!smaAvailable}
              title={
                smaAvailable
                  ? 'Toggle the 200-day simple moving average'
                  : `Needs ${SMA_200_PERIOD} daily bars (${dailyBarCount} loaded)`
              }
              onClick={() => setShowSma200((on) => !on)}
              className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium ${
                showSma200 && smaAvailable
                  ? 'border-brand-border bg-brand text-white'
                  : 'border-line bg-surface text-muted disabled:opacity-60'
              }`}
            >
              SMA 200
            </button>
          </div>
          <PriceChart
            events={events}
            fallbackPrices={prices}
            selectedEventId={selectedEventId}
            onSelectEvent={onSelectEvent}
            windowMinMs={minMs}
            windowMaxMs={maxMs}
            focusTimestampMs={focusTimestampMs}
            ticker={chartTicker}
            overlayBtc={overlayToggleVisible && overlayBtcOn}
            showSma200={showSma200 && smaAvailable}
            onDailyBarCount={setDailyBarCount}
          />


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

          {/* Numbered Full-Sentence Key Catalysts Legend (Readable in full on tablet, phone & desktop!) */}
          {cleanCallouts.length > 0 && (
            <div className="border-t border-line bg-inset px-4 py-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-muted">
                <span>Key Catalysts Marked on Chart</span>
                <span>Tap any row to expand</span>
              </div>
              <div className="divide-y divide-line">
                {cleanCallouts.map(({ event }, idx) => {
                  const isSelected = event.id === selectedEventId;
                  const cat = categoryMeta(event.category);
                  const canExpand = moverTextCanExpand(event);
                  const expanded = expandedEventIds.has(event.id);
                  const assetMove = chartCatalystMove(event, chartTicker, edges, events);
                  return (
                    <button
                      key={`legend-${event.id}`}
                      type="button"
                      aria-expanded={canExpand ? expanded : undefined}
                      onClick={() => {
                        onSelectEvent(event.id);
                        if (canExpand) toggleExpanded(event.id);
                      }}
                      onMouseEnter={() => onHoverEvent(event.id)}
                      onMouseLeave={() => onHoverEvent(null)}
                      className={`w-full text-left py-2 px-2 -mx-2 rounded-md flex items-start gap-2.5 transition-colors ${
                        isSelected ? 'bg-raised' : 'hover:bg-raised'
                      }`}
                    >
                      <span
                        className="mt-0.5 w-5 h-5 rounded-full shrink-0 inline-flex items-center justify-center font-mono text-[10px] font-bold border"
                        style={{
                          backgroundColor: isSelected ? cat.color : 'var(--chrome-surface)',
                          borderColor: cat.color,
                          color: isSelected ? readableTextOn(cat.color) : 'var(--chrome-ink)',
                        }}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums">
                          <span className="font-semibold text-ink">
                            {formatShortDate(eventEasternDate(event))}
                          </span>
                          <span className="text-muted" aria-hidden="true">·</span>
                          <span className="font-sans font-medium text-ink">
                            {cat.shortLabel}
                          </span>
                          {event.isCommentary && <CommentaryBadge />}
                          {showsExpectedBadge(event.isForecast, event.timestampMs, pageClockMs) && (
                            <ExpectedBadge />
                          )}
                          {assetMove?.price != null && (
                            <>
                              <span className="text-muted" aria-hidden="true">·</span>
                              <span className="text-muted">
                                {formatBtcPrice(assetMove.price)}
                              </span>
                            </>
                          )}
                          {assetMove?.pct != null && (
                            <>
                              <span className="text-muted" aria-hidden="true">·</span>
                              <span
                                className={`font-semibold ${
                                  assetMove.pct < 0 ? 'move-loss' : 'text-link'
                                }`}
                              >
                                {formatPct(assetMove.pct)} (24h)
                              </span>
                            </>
                          )}
                        </div>
                        <ExpandableMoverText event={event} expanded={expanded} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Vertical Chronological Event Feed grouped by Date Node */
        <div className="max-h-[520px] overflow-y-auto divide-y divide-line">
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
