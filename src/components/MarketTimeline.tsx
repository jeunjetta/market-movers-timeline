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
  STORYLINE_LENSES,
  formatBtcPrice,
  formatEventTime,
  formatPct,
  eventEasternDate,
  formatShortDate,
  interpolateBtcPrice,
  parseIsoDateMs,
  type SignalFilterMode,
  type StorylineLensId,
} from '../lib/graph-analytics';
import { ET_ZONE } from '../lib/et-ticks';
import { formatEasternClock } from '../lib/time-format';
import { searchChartWindow, type ChartTimeWindow } from '../lib/chart-search-window';
import { chartWindowIncludingEvent, defaultChartWindow } from '../lib/chart-default-window';
import { moverShortText, moverShortTooltip, moverTextCanExpand } from '../lib/mover-text';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpandableMoverText, moverExpandKeyDown } from './ExpandableMoverText';
import { PriceChart } from './PriceChart';

export type TimelineOrientation = 'horizontal' | 'vertical';

interface TimePreset {
  id: string;
  label: string;
  minMs: number;
  maxMs: number;
}

const FALLBACK_CUTOFF_MS = Date.UTC(2026, 11, 7, 16, 0, 0);

function formatCompactEtDate(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: ET_ZONE,
  }).format(new Date(ms));
}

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
  onChangeSignalMode: (mode: SignalFilterMode) => void;
  storylineLens: StorylineLensId;
  onChangeStorylineLens: (lens: StorylineLensId) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  selectedEventId: string | null;
  hoveredEventId: string | null;
  compareEventIds: readonly string[];
  onSelectEvent: (id: string) => void;
  onClearSelection?: () => void;
  onHoverEvent: (id: string | null) => void;
  onToggleCompare: (id: string) => void;
  orientation: TimelineOrientation;
  onChangeOrientation: (orientation: TimelineOrientation) => void;
  compact?: boolean;
  /** UTC timestamp of a `?event=` deep link; centres the default window on that event when needed. */
  focusTimestampMs?: number | null;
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
  onChangeSignalMode,
  storylineLens,
  onChangeStorylineLens,
  searchQuery,
  onChangeSearchQuery,
  selectedEventId,
  hoveredEventId,
  compareEventIds,
  onSelectEvent,
  onClearSelection,
  onHoverEvent,
  onToggleCompare,
  orientation,
  onChangeOrientation,
  compact = false,
  focusTimestampMs = null,
}) => {
  const [clockMs] = useState(() => Date.now());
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
  const landingWindow = useMemo(() => {
    const base = defaultChartWindow(clockMs);
    return focusTimestampMs == null ? base : chartWindowIncludingEvent(base, focusTimestampMs);
  }, [clockMs, focusTimestampMs]);
  const [activePresetId, setActivePresetId] = useState<string>('around-now');
  const [customWindow, setCustomWindow] = useState<ChartTimeWindow | null>(null);
  const customWindowRef = useRef(customWindow);
  customWindowRef.current = customWindow;
  const activePresetIdRef = useRef(activePresetId);
  activePresetIdRef.current = activePresetId;
  const selectedEventIdRef = useRef(selectedEventId);
  selectedEventIdRef.current = selectedEventId;
  const onSelectEventRef = useRef(onSelectEvent);
  onSelectEventRef.current = onSelectEvent;
  const onClearSelectionRef = useRef(onClearSelection);
  onClearSelectionRef.current = onClearSelection;
  const searchMatchKey = `${searchQuery.trim()}\0${events
    .map((event) => event.id)
    .sort()
    .join('\0')}`;
  const appliedSearchKey = useRef<string | null>(null);
  const savedSearchView = useRef<{ window: ChartTimeWindow | null; presetId: string } | undefined>(
    undefined
  );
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

  const liveShortLabel = useMemo(() => formatCompactEtDate(liveCutoffMs), [liveCutoffMs]);
  const liveFullLabel = useMemo(() => formatFullEtDate(liveCutoffMs), [liveCutoffMs]);

  const timePresets = useMemo<TimePreset[]>(() => {
    const pastWeekStartMs = liveCutoffMs - 7 * 86400 * 1000;
    const upcomingEndMs = Math.max(parseIsoDateMs('2027-02-20'), upcomingStartMs + 45 * 86400 * 1000);
    return [
      {
        id: 'around-now',
        label: `${formatCompactEtDate(landingWindow.minMs)} – ${formatCompactEtDate(landingWindow.maxMs)}`,
        minMs: landingWindow.minMs,
        maxMs: landingWindow.maxMs,
      },
      {
        id: 'occurred',
        label: `Sep – ${liveShortLabel} (Live BTC)`,
        minMs: parseIsoDateMs('2026-09-01'),
        maxMs: liveEndMs,
      },
      {
        id: 'past-week',
        label: `Past 7 Days (${formatCompactEtDate(pastWeekStartMs)}–${liveShortLabel})`,
        minMs: pastWeekStartMs,
        maxMs: liveEndMs,
      },
      {
        id: 'nov-crash',
        label: 'Nov Slide (1–28 Nov)',
        minMs: parseIsoDateMs('2026-11-01'),
        maxMs: parseIsoDateMs('2026-11-28'),
      },
      {
        id: 'upcoming',
        label: `Upcoming (${formatCompactEtDate(upcomingStartMs)}–Feb '27)`,
        minMs: upcomingStartMs,
        maxMs: upcomingEndMs,
      },
      {
        id: 'all',
        label: "Sep '26 – Feb '27",
        minMs: parseIsoDateMs('2026-09-01'),
        maxMs: upcomingEndMs,
      },
    ];
  }, [landingWindow, liveCutoffMs, liveEndMs, liveShortLabel, upcomingStartMs]);

  // Automatically zoom chart window when user activates a Storyline Lens
  useEffect(() => {
    const lens = STORYLINE_LENSES.find((l) => l.id === storylineLens);
    if (storylineLens === 'upcoming') {
      setCustomWindow({
        minMs: upcomingStartMs,
        maxMs: Math.max(parseIsoDateMs('2027-01-25'), upcomingStartMs + 45 * 86400 * 1000),
      });
    } else if (lens?.presetWindow) {
      setCustomWindow({
        minMs: parseIsoDateMs(lens.presetWindow.start),
        maxMs: Math.max(parseIsoDateMs(lens.presetWindow.end), storylineLens === 'crypto-ai-scare' ? liveEndMs : 0),
      });
    } else if (storylineLens === 'all') {
      setCustomWindow(null);
      setActivePresetId('around-now');
    }
  }, [storylineLens, upcomingStartMs, liveEndMs]);

  // Move the plotted window onto the matches as soon as the query changes.
  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) {
      appliedSearchKey.current = null;
      const saved = savedSearchView.current;
      if (saved === undefined) return;
      savedSearchView.current = undefined;
      setCustomWindow(saved.window);
      setActivePresetId(saved.presetId);
      return;
    }

    // A live dataset refresh keeps the same matches. Don't undo a manual zoom or pin choice.
    if (appliedSearchKey.current === searchMatchKey) return;
    appliedSearchKey.current = searchMatchKey;

    if (events.length === 0) {
      if (selectedEventIdRef.current) onClearSelectionRef.current?.();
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
        presetId: activePresetIdRef.current,
      };
    }
    setCustomWindow((prev) =>
      prev && prev.minMs === next.minMs && prev.maxMs === next.maxMs ? prev : next
    );
  }, [searchQuery, searchMatchKey, events, liveCutoffMs, upcomingStartMs, liveEndMs]);

  // If user searches inside the chart and all matching occurred events fall in a tight window (e.g. "cryptography"),
  // let them optionally fit to matches with a 1-click button
  const activeLens = useMemo(
    () => STORYLINE_LENSES.find((l) => l.id === storylineLens) ?? STORYLINE_LENSES[0]!,
    [storylineLens]
  );

  const activePreset = useMemo(
    () => timePresets.find((p) => p.id === activePresetId) ?? timePresets[0]!,
    [timePresets, activePresetId]
  );

  const { minMs, maxMs } = useMemo(() => {
    if (customWindow) return customWindow;
    return {
      minMs: activePreset.minMs,
      maxMs: activePreset.maxMs,
    };
  }, [activePreset, customWindow]);

  const visiblePrices = useMemo(
    () => prices.filter((p) => p.timestampMs >= minMs && p.timestampMs <= maxMs),
    [prices, minMs, maxMs]
  );

  const visibleEvents = useMemo(
    () => events.filter((e) => e.timestampMs >= minMs && e.timestampMs <= maxMs),
    [events, minMs, maxMs]
  );

  const isFutureOnlyWindow = visiblePrices.length === 0;
  const isModifiedView =
    customWindow !== null ||
    activePresetId !== 'around-now' ||
    searchQuery.trim().length > 0 ||
    storylineLens !== 'all';

  const resetChartView = () => {
    savedSearchView.current = undefined;
    appliedSearchKey.current = null;
    setCustomWindow(null);
    setActivePresetId('around-now');
    setScrubX(null);
    if (searchQuery.trim()) onChangeSearchQuery('');
    if (storylineLens !== 'all') onChangeStorylineLens('all');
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
          storylineLens !== 'all' ||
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
  }, [plottedEvents, showKeyCallouts, selectedEventId, innerW, storylineLens, searchQuery]);

  const zoomBy = (factor: number) => {
    const center = (minMs + maxMs) / 2;
    const half = ((maxMs - minMs) / 2) * factor;
    const minSpan = 2 * 86400 * 1000;
    const maxSpan = 520 * 86400 * 1000;
    const clampedHalf = Math.max(minSpan / 2, Math.min(maxSpan / 2, half));
    setCustomWindow({ minMs: center - clampedHalf, maxMs: center + clampedHalf });
  };

  const panBy = (fraction: number) => {
    const shift = (maxMs - minMs) * fraction;
    setCustomWindow({ minMs: minMs + shift, maxMs: maxMs + shift });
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

  return (
    <section className="flex flex-col bg-white border border-[#DDE4EC] rounded-xl overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-[#E5ECF2] bg-[#FAFBFD]">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#142130] tracking-tight">
            Coinbase BTC/USD Trend & Market Movers
          </h2>
          <p className="text-xs text-[#5A6D82] tabular-nums">
            Real Coinbase candles ({visiblePrices.length} pts) · showing {visibleEvents.length} of{' '}
            {totalUnfilteredCount} rows ({signalMode === 'all' ? 'unfiltered' : 'quiet rows hidden'})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Signal / Noise Filter directly on chart */}
          <div className="inline-flex items-center p-0.5 bg-[#EDF2F7] rounded-lg text-[11px]">
            {(
              [
                { key: 'movers', label: 'Key Movers' },
                { key: 'shocks', label: 'Major Shocks' },
                { key: 'all', label: 'All Rows' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => onChangeSignalMode(opt.key)}
                className={`px-2 py-1 font-medium rounded-md transition-colors whitespace-nowrap ${
                  signalMode === opt.key
                    ? 'bg-white text-[#142130] shadow-xs'
                    : 'text-[#526478] hover:text-[#142130]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Chart / Feed switcher */}
          <div className="inline-flex items-center p-0.5 bg-[#EDF2F7] rounded-lg">
            <button
              type="button"
              onClick={() => onChangeOrientation('horizontal')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                orientation === 'horizontal'
                  ? 'bg-white text-[#142130] shadow-xs'
                  : 'text-[#526478] hover:text-[#142130]'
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
                  ? 'bg-white text-[#142130] shadow-xs'
                  : 'text-[#526478] hover:text-[#142130]'
              }`}
            >
              <GitCommitVertical className="w-3.5 h-3.5" />
              Feed
            </button>
          </div>
        </div>
      </div>

      {/* In-Chart Search & Storyline Crux Lenses (Directly accessible inside Chart View!) */}
      <div className="px-4 py-2.5 border-b border-[#EDF1F5] bg-white space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Storyline Lenses */}
          <div className="flex flex-wrap items-center gap-1">
            {STORYLINE_LENSES.map((lens) => (
              <button
                key={lens.id}
                type="button"
                onClick={() => onChangeStorylineLens(lens.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  storylineLens === lens.id
                    ? 'bg-[#0F766E] text-white'
                    : 'bg-[#F1F5F9] text-[#334155] hover:bg-[#E2E8F0]'
                }`}
              >
                {lens.shortLabel}
              </button>
            ))}
          </div>

          {/* Direct Chart Search Box (understands cryptography, RSA, RSI, encryption, quantum, AI, Fed, etc.) */}
          <div className="flex items-center gap-1.5 flex-1 min-w-[210px] max-w-xs">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onChangeSearchQuery(e.target.value)}
                placeholder="Filter chart: cryptography, RSA, AI, Fed..."
                className="w-full pl-8 pr-7 py-1 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#142130] placeholder:text-[#64748B] focus:outline-none focus:bg-white focus:border-[#0F766E]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear chart search"
                  onClick={() => onChangeSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#142130]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {searchQuery.trim() && events.length > 0 && (
              <button
                type="button"
                onClick={fitToFilteredEvents}
                className="px-2 py-1 text-[11px] font-medium rounded-md bg-[#142130] text-white hover:bg-[#1E293B] whitespace-nowrap"
              >
                Zoom ({events.length})
              </button>
            )}
          </div>
        </div>

        {/* Crux Summary Strip when a specific Storyline Lens is active */}
        {storylineLens !== 'all' && (
          <div className="p-3 rounded-lg bg-[#F4F8FB] border border-[#D7E3EE] space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-semibold text-[#142130] leading-snug">
                {activeLens.cruxHeadline}
              </p>
              <button
                type="button"
                onClick={() => onChangeStorylineLens('all')}
                className="text-[11px] font-medium text-[#526478] hover:text-[#142130] whitespace-nowrap"
              >
                Reset
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1">
              {activeLens.cruxSteps.map((step, i) => (
                <p key={i} className="text-[11.5px] text-[#334155] leading-snug">
                  <span className="font-mono font-semibold text-[#0F766E] mr-1.5">{i + 1}.</span>
                  {step}
                </p>
              ))}
            </div>
          </div>
        )}

        {/* Range Presets + Chart Micro-Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#F1F5F9]">
          <div className="flex flex-wrap items-center gap-1">
            {timePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setActivePresetId(preset.id);
                  setCustomWindow(null);
                }}
                className={`px-2 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  activePresetId === preset.id && !customWindow
                    ? 'bg-[#142130] text-white'
                    : 'text-[#526478] hover:bg-[#EDF2F7] hover:text-[#142130]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {orientation === 'horizontal' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex items-center p-0.5 bg-[#EDF2F7] rounded-md text-[11px]">
                <button
                  type="button"
                  onClick={() => setMoveHorizon('24h')}
                  className={`px-1.5 py-0.5 font-mono font-medium rounded ${
                    moveHorizon === '24h' ? 'bg-white text-[#142130] shadow-xs' : 'text-[#526478]'
                  }`}
                >
                  24h Δ
                </button>
                <button
                  type="button"
                  onClick={() => setMoveHorizon('1h')}
                  className={`px-1.5 py-0.5 font-mono font-medium rounded ${
                    moveHorizon === '1h' ? 'bg-white text-[#142130] shadow-xs' : 'text-[#526478]'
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
                    ? 'bg-[#F1F5F9] text-[#142130] border-[#CBD5E1]'
                    : 'bg-white text-[#64748B] border-[#DDE4EC]'
                }`}
              >
                Pins
              </button>

              <button
                type="button"
                onClick={() => setShowKeyCallouts((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                  showKeyCallouts
                    ? 'bg-[#F1F5F9] text-[#142130] border-[#CBD5E1]'
                    : 'bg-white text-[#64748B] border-[#DDE4EC]'
                }`}
              >
                Labels
              </button>

              <div className="inline-flex items-center border border-[#DDE4EC] rounded-md bg-white overflow-hidden">
                <button
                  type="button"
                  aria-label="Pan earlier"
                  onClick={() => panBy(-0.25)}
                  className="p-1 text-[#526478] hover:bg-[#F1F5F9] hover:text-[#142130]"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => zoomBy(0.6)}
                  className="p-1 text-[#526478] hover:bg-[#F1F5F9] hover:text-[#142130] border-l border-[#EDF1F5]"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => zoomBy(1.6)}
                  className="p-1 text-[#526478] hover:bg-[#F1F5F9] hover:text-[#142130] border-l border-[#EDF1F5]"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Pan later"
                  onClick={() => panBy(0.25)}
                  className="p-1 text-[#526478] hover:bg-[#F1F5F9] hover:text-[#142130] border-l border-[#EDF1F5]"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {isModifiedView && (
                <button
                  type="button"
                  onClick={resetChartView}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-[#CBD5E1] bg-white text-[#142130] hover:bg-[#F1F5F9] whitespace-nowrap"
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
      <div className="px-4 py-2.5 bg-[#F8FAFC] border-b border-[#EDF1F5] text-xs space-y-1">
        {scrubInfo && !scrubInfo.nearest && scrubInfo.btc !== null ? (
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="text-[#526478]">{formatEasternClock(scrubInfo.ms)}</span>
            <span className="font-semibold text-[#2546A6]">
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
                <span className="font-mono text-[#334155] font-medium tabular-nums">
                  {formatEventTime(focusedEvent, timezone)}
                </span>
                <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                <span
                  className="font-semibold"
                  style={{ color: categoryMeta(focusedEvent.category).color }}
                >
                  {categoryMeta(focusedEvent.category).shortLabel}
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                <span className="text-[#334155]">
                  BTC {formatBtcPrice(focusedEvent.btcPriceAtTime)}
                </span>
                <span
                  className={
                    (focusedEvent.btcMove1hPct ?? 0) < 0
                      ? 'text-[#BE123C]'
                      : (focusedEvent.btcMove1hPct ?? 0) > 0
                        ? 'text-[#0F766E]'
                        : 'text-[#64748B]'
                  }
                >
                  {focusedEvent.btcMove1hPct === null ? '' : `1h ${formatPct(focusedEvent.btcMove1hPct)}`}
                </span>
                <span
                  className={`font-semibold ${
                    (focusedEvent.btcMove24hPct ?? 0) < 0
                      ? 'text-[#BE123C]'
                      : (focusedEvent.btcMove24hPct ?? 0) > 0
                        ? 'text-[#0F766E]'
                        : 'text-[#64748B]'
                  }`}
                >
                  {focusedEvent.btcMove24hPct === null ? '' : `24h ${formatPct(focusedEvent.btcMove24hPct)}`}
                </span>
              </div>
            </div>
            {moverTextCanExpand(focusedEvent) ? (
              <div
                role="button"
                tabIndex={0}
                aria-expanded={readoutExpanded}
                data-testid="chart-readout-short"
                onClick={() => setReadoutExpanded((open) => !open)}
                onKeyDown={(e) => moverExpandKeyDown(e, () => setReadoutExpanded((open) => !open))}
                className="cursor-pointer rounded-md -mx-1 px-1 py-0.5 hover:bg-white"
              >
                <ExpandableMoverText event={focusedEvent} expanded={readoutExpanded} />
              </div>
            ) : (
              <p className="text-xs font-medium text-[#142130] leading-relaxed" data-testid="chart-readout-short">
                {moverShortText(focusedEvent)}
              </p>
            )}
          </>
        ) : (
          <span className="text-[#64748B]">
            Hover or tap along the Coinbase BTC curve or any numbered pin below to read the full event details.
          </span>
        )}
      </div>

      {orientation === 'horizontal' ? (
        <div ref={containerRef} className="relative w-full select-none bg-white">
          <PriceChart
            events={events}
            fallbackPrices={prices}
            selectedEventId={selectedEventId}
            onSelectEvent={onSelectEvent}
            windowMinMs={minMs}
            windowMaxMs={maxMs}
            focusTimestampMs={focusTimestampMs}
          />


          {/* Contextual Notice Banner when viewing a Future/Scheduled Window beyond live BTC data */}
          {isFutureOnlyWindow && (
            <div className="px-4 py-2 bg-[#F4F8FB] border-t border-[#D7E3EE] flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[#334155]">
                Scheduled future window — live Coinbase BTC history runs through{' '}
                <span className="font-mono font-medium text-[#142130]">{liveFullLabel}</span>.
              </span>
              <button
                type="button"
                onClick={resetChartView}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md bg-[#142130] text-white hover:bg-[#1E293B] whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                Back to Live BTC (Sep–{liveShortLabel})
              </button>
            </div>
          )}

          {/* Numbered Full-Sentence Key Catalysts Legend (Readable in full on tablet, phone & desktop!) */}
          {cleanCallouts.length > 0 && (
            <div className="border-t border-[#EDF1F5] bg-[#FAFBFD] px-4 py-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-[#64748B]">
                <span>Key Catalysts Marked on Chart</span>
                <span>Tap any row to expand</span>
              </div>
              <div className="divide-y divide-[#EDF1F5]">
                {cleanCallouts.map(({ event }, idx) => {
                  const isSelected = event.id === selectedEventId;
                  const cat = categoryMeta(event.category);
                  const canExpand = moverTextCanExpand(event);
                  const expanded = expandedEventIds.has(event.id);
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
                        isSelected ? 'bg-[#EDF7F6]' : 'hover:bg-white'
                      }`}
                    >
                      <span
                        className="mt-0.5 w-5 h-5 rounded-full shrink-0 inline-flex items-center justify-center font-mono text-[10px] font-bold border"
                        style={{
                          backgroundColor: isSelected ? cat.color : '#FFFFFF',
                          borderColor: cat.color,
                          color: isSelected ? '#FFFFFF' : '#142130',
                        }}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums">
                          <span className="font-semibold text-[#334155]">
                            {formatShortDate(eventEasternDate(event))}
                          </span>
                          <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                          <span style={{ color: cat.color }} className="font-sans font-medium">
                            {cat.shortLabel}
                          </span>
                          {event.isCommentary && <CommentaryBadge />}
                          {event.btcPriceAtTime && (
                            <>
                              <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                              <span className="text-[#475569]">
                                {formatBtcPrice(event.btcPriceAtTime)}
                              </span>
                            </>
                          )}
                          {event.btcMove24hPct !== null && (
                            <>
                              <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                              <span
                                className={`font-semibold ${
                                  event.btcMove24hPct < 0 ? 'text-[#BE123C]' : 'text-[#0F766E]'
                                }`}
                              >
                                {formatPct(event.btcMove24hPct)} (24h)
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
        <div className="max-h-[520px] overflow-y-auto divide-y divide-[#EDF1F5]">
          {eventsByDay.map(([day, dayEvents]) => (
            <div key={day} className="px-4 py-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-mono text-xs font-semibold text-[#142130] tabular-nums">
                  {formatShortDate(day)}
                </h3>
                <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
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
                          ? 'bg-[#F0FDFA]/60 border-[#0F766E]'
                          : 'bg-white border-[#E5ECF2] hover:border-[#B8C7D9]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#526478] mb-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono tabular-nums text-[#334155]">
                            {formatEventTime(ev, timezone)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium" style={{ color: cat.color }}>
                            {cat.shortLabel}
                          </span>
                          {ev.isCommentary && <CommentaryBadge />}
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{ev.confidence}</span>
                          {ev.status !== 'occurred' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-[#3B5BDB] uppercase text-[10px]">
                                {ev.status}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono tabular-nums">
                          {ev.btcPriceAtTime && (
                            <span className="text-[#334155]">{formatBtcPrice(ev.btcPriceAtTime)}</span>
                          )}
                          {ev.btcMove24hPct !== null && (
                            <span
                              className={`inline-flex items-center gap-0.5 font-medium ${
                                ev.btcMove24hPct < 0 ? 'text-[#BE123C]' : 'text-[#0F766E]'
                              }`}
                            >
                              {ev.btcMove24hPct < 0 ? (
                                <ArrowDownRight className="w-3 h-3" />
                              ) : (
                                <ArrowUpRight className="w-3 h-3" />
                              )}
                              {formatPct(ev.btcMove24hPct)} (24h)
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
                                ? 'bg-[#0F766E] text-white border-[#0F766E]'
                                : 'text-[#526478] border-[#CFD9E4]'
                            }`}
                          >
                            {isCompared ? 'Pinned' : 'Compare'}
                          </button>
                        </div>
                      </div>
                      <ExpandableMoverText event={ev} expanded={expanded} />
                      {(incoming.length > 0 || outgoing.length > 0) && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 pt-1.5 border-t border-[#F1F5F9] text-[11px] text-[#526478]">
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
                                className="hover:text-[#0F766E] underline decoration-[#CBD5E1] underline-offset-2"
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
                                className="hover:text-[#BE123C] underline decoration-[#CBD5E1] underline-offset-2"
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
