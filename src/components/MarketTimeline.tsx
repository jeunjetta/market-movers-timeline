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
  formatAxisDate,
  formatBtcPrice,
  formatEventTime,
  formatPct,
  eventEasternDate,
  formatShortDate,
  interpolateBtcPrice,
  parseIsoDateMs,
  traceCausalChain,
  type SignalFilterMode,
  type StorylineLensId,
} from '../lib/graph-analytics';
import { ET_ZONE } from '../lib/et-ticks';
import { formatEasternClock } from '../lib/time-format';
import { searchChartWindow, type ChartTimeWindow } from '../lib/chart-search-window';
import { chartWindowIncludingEvent, defaultChartWindow } from '../lib/chart-default-window';
import { eventTitleTooltip, fullEventTitle } from '../lib/event-title';
import { CommentaryBadge } from './CommentaryBadge';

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

  const spanDays = Math.max(1, (maxMs - minMs) / (86400 * 1000));

  const visiblePrices = useMemo(
    () => prices.filter((p) => p.timestampMs >= minMs && p.timestampMs <= maxMs),
    [prices, minMs, maxMs]
  );

  const visibleEvents = useMemo(
    () => events.filter((e) => e.timestampMs >= minMs && e.timestampMs <= maxMs),
    [events, minMs, maxMs]
  );

  const activeFocusId = hoveredEventId ?? selectedEventId;
  const activeChain = useMemo(
    () => (activeFocusId ? traceCausalChain(activeFocusId, edges) : null),
    [activeFocusId, edges]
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
  const histGap = 18;
  const histPanelH = 74;
  const margin = { top: 34, right: 20, bottom: 32, left: 62 };
  const totalH = margin.top + pricePanelH + histGap + histPanelH + margin.bottom;
  const innerW = Math.max(240, width - margin.left - margin.right);

  const xScale = (ms: number): number => {
    if (maxMs <= minMs) return margin.left;
    return margin.left + ((ms - minMs) / (maxMs - minMs)) * innerW;
  };

  // Real continuous Coinbase BTC curve path & dollar Y-axis
  const { btcPath, btcAreaPath, yTicks, yPrice } = useMemo(() => {
    const vals = visiblePrices.map((p) => p.btc).filter((v) => v > 0);
    const rawMin = vals.length > 0 ? Math.min(...vals) : 40000;
    const rawMax = vals.length > 0 ? Math.max(...vals) : 90000;
    const ticks = nicePriceTicks(rawMin - 1500, rawMax + 2000);
    const yMin = ticks[0] ?? 40000;
    const yMax = ticks[ticks.length - 1] ?? 90000;

    const mapY = (val: number) => {
      const t = (val - yMin) / Math.max(1, yMax - yMin);
      return margin.top + pricePanelH - t * pricePanelH;
    };

    const coords = visiblePrices.map((p) => ({
      x: xScale(p.timestampMs),
      y: mapY(p.btc),
    }));

    const line = coords
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(' ');

    const area =
      coords.length > 1
        ? `${line} L ${coords[coords.length - 1]!.x.toFixed(1)} ${(margin.top + pricePanelH).toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${(margin.top + pricePanelH).toFixed(1)} Z`
        : '';

    return {
      btcPath: line,
      btcAreaPath: area,
      yTicks: ticks.map((val) => ({
        val,
        y: mapY(val),
        label: `$${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`,
      })),
      yPrice: mapY,
    };
  }, [visiblePrices, pricePanelH, innerW, minMs, maxMs]);

  const histTop = margin.top + pricePanelH + histGap;
  const histZeroY = histTop + histPanelH / 2;
  const maxAbsMove = useMemo(() => {
    const moves = visibleEvents
      .map((e) => Math.abs((moveHorizon === '24h' ? e.btcMove24hPct : e.btcMove1hPct) ?? 0))
      .filter((v) => v > 0);
    return Math.max(5, Math.min(25, moves.length > 0 ? Math.max(...moves) : 12));
  }, [visibleEvents, moveHorizon]);

  const xTicks = useMemo(() => {
    const count = Math.max(4, Math.min(8, Math.floor(innerW / 110)));
    const list: { x: number; ms: number; label: string }[] = [];
    for (let i = 0; i <= count; i++) {
      const ms = minMs + (i / count) * (maxMs - minMs);
      list.push({ x: xScale(ms), ms, label: formatAxisDate(ms, spanDays) });
    }
    return list;
  }, [minMs, maxMs, innerW, spanDays]);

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

  const plottedById = useMemo(
    () => new Map(plottedEvents.map((p) => [p.event.id, p])),
    [plottedEvents]
  );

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

  const nowX =
    liveCutoffMs >= minMs && liveCutoffMs <= maxMs ? xScale(liveCutoffMs) : null;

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
            <p className="text-xs font-medium text-[#142130] leading-relaxed">
              {focusedEvent.summary}
            </p>
          </>
        ) : (
          <span className="text-[#64748B]">
            Hover or tap along the Coinbase BTC curve or any numbered pin below to read the full event details.
          </span>
        )}
      </div>

      {orientation === 'horizontal' ? (
        <div ref={containerRef} className="relative w-full select-none bg-white">
          <svg
            width={width}
            height={totalH}
            className="block w-full"
            data-span-days={spanDays}
            data-min-ms={minMs}
            data-max-ms={maxMs}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const mx = e.clientX - rect.left;
              setScrubX(mx);
            }}
            onMouseLeave={() => {
              setScrubX(null);
              onHoverEvent(null);
            }}
            onClick={() => {
              if (scrubInfo?.nearest) {
                onSelectEvent(scrubInfo.nearest.event.id);
              }
            }}
          >
            <defs>
              <linearGradient id="btcInstitutionalWash" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2546A6" stopOpacity="0.14" />
                <stop offset="100%" stopColor="#2546A6" stopOpacity="0.01" />
              </linearGradient>
              <pattern id="futureHatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="8" stroke="#E2E8F0" strokeWidth="1" />
              </pattern>
            </defs>

            {/* Future / Scheduled Region Shading */}
            {nowX !== null && nowX < margin.left + innerW && (
              <g pointerEvents="none">
                <rect
                  x={nowX}
                  y={margin.top}
                  width={Math.max(0, margin.left + innerW - nowX)}
                  height={pricePanelH + histGap + histPanelH}
                  fill="url(#futureHatch)"
                  opacity={0.45}
                />
                <line
                  x1={nowX}
                  x2={nowX}
                  y1={margin.top}
                  y2={histTop + histPanelH}
                  stroke="#64748B"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                {margin.left + innerW - nowX > 66 && (
                  <text
                    x={nowX + 6}
                    y={margin.top + 14}
                    className="fill-[#475569] font-mono text-[9.5px] font-semibold"
                  >
                    UPCOMING →
                  </text>
                )}
              </g>
            )}

            {/* Future-Only Scheduled Window Canvas (No misleading empty $20k–$100k grid!) */}
            {isFutureOnlyWindow ? (
              <g pointerEvents="none">
                <rect
                  x={margin.left}
                  y={margin.top}
                  width={innerW}
                  height={pricePanelH}
                  fill="url(#futureHatch)"
                  opacity={0.42}
                />
                <line
                  x1={margin.left}
                  x2={margin.left + innerW}
                  y1={margin.top + pricePanelH * 0.56}
                  y2={margin.top + pricePanelH * 0.56}
                  stroke="#94A3B8"
                  strokeWidth={1.25}
                  strokeDasharray="4 4"
                />
                <text
                  x={margin.left - 10}
                  y={margin.top + pricePanelH * 0.56 + 3.5}
                  textAnchor="end"
                  className="fill-[#64748B] font-mono text-[9.5px] font-medium"
                >
                  SCHED
                </text>
              </g>
            ) : (
              /* Price Panel Gridlines & Clean Dollar Y-Axis */
              yTicks.map((t, idx) => (
                <g key={idx}>
                  <line
                    x1={margin.left}
                    x2={margin.left + innerW}
                    y1={t.y}
                    y2={t.y}
                    stroke="#EEF2F6"
                    strokeWidth={1}
                  />
                  <text
                    x={margin.left - 10}
                    y={t.y + 3.5}
                    textAnchor="end"
                    className="fill-[#64748B] font-mono text-[10.5px] tabular-nums"
                  >
                    {t.label}
                  </text>
                </g>
              ))
            )}

            {/* Continuous Real Coinbase BTC Curve */}
            {btcAreaPath && <path d={btcAreaPath} fill="url(#btcInstitutionalWash)" />}
            {btcPath && (
              <path
                d={btcPath}
                fill="none"
                stroke="#2546A6"
                strokeWidth={1.9}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Active Causal Sequence Arcs (only for selected/hovered chain) */}
            {activeChain &&
              edges
                .filter((ed) => activeChain.chainEdgeIds.has(ed.id))
                .map((ed) => {
                  const s = plottedById.get(ed.source);
                  const t = plottedById.get(ed.target);
                  if (!s || !t) return null;
                  const midX = (s.x + t.x) / 2;
                  const ctrlY = Math.max(margin.top + 8, Math.min(s.py, t.py) - 32);
                  return (
                    <path
                      key={ed.id}
                      d={`M ${s.x.toFixed(1)} ${s.py.toFixed(1)} Q ${midX.toFixed(1)} ${ctrlY.toFixed(1)} ${t.x.toFixed(1)} ${t.py.toFixed(1)}`}
                      fill="none"
                      stroke={
                        ed.type === 'mitigated'
                          ? '#0F766E'
                          : ed.type === 'in_response_to' ||
                              ed.type === 'in_anticipation_of' ||
                              ed.type === 'friend_of' ||
                              ed.type === 'motivated_by' ||
                              ed.type === 'other'
                            ? '#475569'
                            : '#BE123C'
                      }
                      strokeWidth={1.45}
                      strokeOpacity={0.85}
                      strokeDasharray={ed.type === 'preceded' ? '3 3' : undefined}
                      pointerEvents="none"
                    />
                  );
                })}

            {/* Clean Architectural Tick Pins (Zero Noisy Circle Clutter!) */}
            {plottedEvents.map(({ event, x, py }) => {
              const isSelected = selectedEventId === event.id;
              const isHovered = hoveredEventId === event.id || scrubInfo?.nearest?.event.id === event.id;
              const isCompared = compareEventIds.includes(event.id);
              const inChain = activeChain ? activeChain.chainNodeIds.has(event.id) : false;
              const cat = categoryMeta(event.category);
              const highlight = isSelected || isHovered || isCompared || inChain;

              if (!showCurveMarkers && !highlight) return null;

              if (event.status !== 'occurred') {
                const diamondY = isFutureOnlyWindow
                  ? margin.top + pricePanelH * 0.56
                  : margin.top + pricePanelH - 9;
                const dSize = isFutureOnlyWindow ? 8 : 6;
                return (
                  <g
                    key={event.id}
                    className="cursor-pointer"
                    onMouseEnter={() => onHoverEvent(event.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectEvent(event.id);
                    }}
                  >
                    <line
                      x1={x}
                      x2={x}
                      y1={margin.top + 8}
                      y2={margin.top + pricePanelH}
                      stroke={highlight ? cat.color : '#94A3B8'}
                      strokeWidth={highlight ? 1.6 : 0.9}
                      strokeDasharray="2 3"
                    />
                    <rect
                      x={x - dSize / 2}
                      y={diamondY - dSize / 2}
                      width={dSize}
                      height={dSize}
                      transform={`rotate(45 ${x} ${diamondY})`}
                      fill={highlight ? cat.color : '#FFFFFF'}
                      stroke={cat.color}
                      strokeWidth={1.6}
                    />
                  </g>
                );
              }

              // Render sleek subtle vertical tick on the BTC curve instead of a noisy dot swarm
              return (
                <g
                  key={event.id}
                  className="cursor-pointer"
                  onMouseEnter={() => onHoverEvent(event.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.shiftKey) onToggleCompare(event.id);
                    else onSelectEvent(event.id);
                  }}
                >
                  {/* Subtle hairline drop to histogram for focused or high-severity catalysts */}
                  {(highlight || severityRank(event.severity) >= 5) && (
                    <line
                      x1={x}
                      x2={x}
                      y1={py}
                      y2={margin.top + pricePanelH}
                      stroke={highlight ? cat.color : '#CBD5E1'}
                      strokeWidth={highlight ? 1.2 : 0.7}
                      strokeOpacity={highlight ? 0.75 : 0.55}
                      strokeDasharray={highlight ? undefined : '2 2'}
                    />
                  )}
                  {highlight ? (
                    <>
                      <circle
                        cx={x}
                        cy={py}
                        r={6.5}
                        fill="none"
                        stroke={isCompared ? '#0F766E' : cat.color}
                        strokeWidth={1.6}
                      />
                      <circle
                        cx={x}
                        cy={py}
                        r={3.5}
                        fill={cat.color}
                        stroke="#FFFFFF"
                        strokeWidth={1.3}
                      />
                    </>
                  ) : (
                    <rect
                      x={x - 1.5}
                      y={py - 4}
                      width={3}
                      height={8}
                      rx={1}
                      fill={cat.color}
                      opacity={0.78}
                    />
                  )}
                </g>
              );
            })}

            {/* Zero-Overlap Numbered Key Catalyst Pins (1..6, mapped to full sentences below chart!) */}
            {cleanCallouts.map(({ event, x, py }, idx) => {
              const isSelected = event.id === selectedEventId;
              const cat = categoryMeta(event.category);
              const badgeY = margin.top - 15;
              return (
                <g
                  key={`pin-${event.id}`}
                  className="cursor-pointer"
                  onMouseEnter={() => onHoverEvent(event.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEvent(event.id);
                  }}
                >
                  <title>{fullEventTitle(event)}</title>
                  <line
                    x1={x}
                    x2={x}
                    y1={badgeY + 9}
                    y2={py - 6}
                    stroke={isSelected ? cat.color : '#CBD5E1'}
                    strokeWidth={isSelected ? 1.25 : 0.9}
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={x}
                    cy={badgeY}
                    r={9}
                    fill={isSelected ? cat.color : '#FFFFFF'}
                    stroke={cat.color}
                    strokeWidth={1.5}
                  />
                  <text
                    x={x}
                    y={badgeY + 3.5}
                    textAnchor="middle"
                    className={`font-mono text-[10px] font-bold ${
                      isSelected ? 'fill-white' : 'fill-[#142130]'
                    }`}
                  >
                    {idx + 1}
                  </text>
                </g>
              );
            })}

            {/* Lower Synchronized 1h / 24h Impact Magnitude Histogram */}
            <line
              x1={margin.left}
              x2={margin.left + innerW}
              y1={margin.top + pricePanelH}
              y2={margin.top + pricePanelH}
              stroke="#CBD5E1"
              strokeWidth={1}
            />
            <text
              x={margin.left - 10}
              y={histTop + 10}
              textAnchor="end"
              className="fill-[#0F766E] font-mono text-[9.5px] tabular-nums"
            >
              +{Math.round(maxAbsMove)}%
            </text>
            <text
              x={margin.left - 10}
              y={histZeroY + 3}
              textAnchor="end"
              className="fill-[#64748B] font-mono text-[9.5px] tabular-nums"
            >
              {moveHorizon} 0%
            </text>
            <text
              x={margin.left - 10}
              y={histTop + histPanelH - 2}
              textAnchor="end"
              className="fill-[#BE123C] font-mono text-[9.5px] tabular-nums"
            >
              -{Math.round(maxAbsMove)}%
            </text>
            <line
              x1={margin.left}
              x2={margin.left + innerW}
              y1={histZeroY}
              y2={histZeroY}
              stroke="#E2E8F0"
              strokeWidth={1}
            />

            {/* Impact Bars per Filtered Event */}
            {plottedEvents.map(({ event, x, movePct }) => {
              const isSelected = selectedEventId === event.id;
              const isHovered = hoveredEventId === event.id || scrubInfo?.nearest?.event.id === event.id;
              const barW = Math.max(3, Math.min(8, innerW / Math.max(24, plottedEvents.length * 1.5)));

              if (movePct === null) {
                return (
                  <rect
                    key={`bar-${event.id}`}
                    x={x - barW / 2}
                    y={histZeroY - 3}
                    width={barW}
                    height={6}
                    rx={1}
                    fill={isSelected || isHovered ? '#142130' : '#94A3B8'}
                    opacity={0.7}
                    className="cursor-pointer"
                    onMouseEnter={() => onHoverEvent(event.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectEvent(event.id);
                    }}
                  />
                );
              }

              const clamped = Math.max(-maxAbsMove, Math.min(maxAbsMove, movePct));
              const h = Math.max(2, (Math.abs(clamped) / maxAbsMove) * (histPanelH / 2 - 4));
              const y = clamped >= 0 ? histZeroY - h : histZeroY;
              const fill =
                clamped >= 0
                  ? isSelected || isHovered
                    ? '#0F766E'
                    : '#0F766E'
                  : isSelected || isHovered
                    ? '#9F1239'
                    : '#E11D48';

              return (
                <rect
                  key={`bar-${event.id}`}
                  x={x - barW / 2}
                  y={y}
                  width={barW}
                  height={h}
                  rx={1}
                  fill={fill}
                  opacity={isSelected || isHovered ? 1 : 0.78}
                  className="cursor-pointer"
                  onMouseEnter={() => onHoverEvent(event.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEvent(event.id);
                  }}
                />
              );
            })}

            {/* Bottom Date Axis */}
            <line
              x1={margin.left}
              x2={margin.left + innerW}
              y1={histTop + histPanelH}
              y2={histTop + histPanelH}
              stroke="#CBD5E1"
              strokeWidth={1}
            />
            {xTicks.map((t, idx) => (
              <g key={idx}>
                <line
                  x1={t.x}
                  x2={t.x}
                  y1={histTop + histPanelH}
                  y2={histTop + histPanelH + 5}
                  stroke="#CBD5E1"
                />
                <text
                  x={t.x}
                  y={histTop + histPanelH + 19}
                  textAnchor={
                    idx === 0 ? 'start' : idx === xTicks.length - 1 ? 'end' : 'middle'
                  }
                  className="fill-[#64748B] font-mono text-[10.5px] tabular-nums"
                  data-testid="chart-axis-tick"
                  data-ms={t.ms}
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* Precision Vertical Crosshair */}
            {scrubInfo && (
              <g pointerEvents="none">
                <line
                  x1={scrubInfo.x}
                  x2={scrubInfo.x}
                  y1={margin.top}
                  y2={histTop + histPanelH}
                  stroke="#64748B"
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                {scrubInfo.btc !== null && (
                  <circle
                    cx={scrubInfo.x}
                    cy={yPrice(scrubInfo.btc)}
                    r={3.5}
                    fill="#142130"
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                  />
                )}
              </g>
            )}
          </svg>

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
                <span>Key Catalysts Marked on Chart (Full Sentences)</span>
                <span>Tap any row to highlight</span>
              </div>
              <div className="divide-y divide-[#EDF1F5]">
                {cleanCallouts.map(({ event }, idx) => {
                  const isSelected = event.id === selectedEventId;
                  const cat = categoryMeta(event.category);
                  return (
                    <button
                      key={`legend-${event.id}`}
                      type="button"
                      onClick={() => onSelectEvent(event.id)}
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
                        <p className="text-xs text-[#142130] leading-relaxed">
                          {event.summary}
                        </p>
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
                  return (
                    <div
                      key={ev.id}
                      onClick={() => onSelectEvent(ev.id)}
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
                      <p className="text-xs font-medium text-[#142130] leading-relaxed">
                        {ev.summary}
                      </p>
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
                                title={eventTitleTooltip(src.shortLabel, src)}
                              >
                                ← {RELATION_LABELS[ed.type]} by {src.shortLabel}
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
                                title={eventTitleTooltip(tgt.shortLabel, tgt)}
                              >
                                {RELATION_LABELS[ed.type]} {tgt.shortLabel} →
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
