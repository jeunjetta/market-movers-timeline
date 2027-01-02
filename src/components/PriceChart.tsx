import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MarketEventNode, PricePoint } from '../types/market-graph';
import type { MarketPricesResponse } from '../types/price-series';
import {
  barsFromColumnar,
  barsFromPricePoints,
  barsThroughNow,
  futureCarryForward,
  selectChartBars,
  type ChartBar,
} from '../lib/chart-bars';
import {
  plottedIndicatorPoints,
  rebaseSeriesToPercentChange,
  shouldIndexOverlay,
} from '../lib/chart-index';
import {
  eventChartAriaLabel,
  eventChartLabel,
  mapEventsToChartGraphics,
  snapMarkerTimeMs,
} from '../lib/chart-markers';
import { clusterChartMarkers } from '../lib/chart-marker-cluster';
import {
  placeStoryCallouts,
  placeStoryFlags,
  storyLegend,
  type StoryFlag,
} from '../lib/chart-story-flags';
import { chartLineCaption, storyFlagPhrase, type StoryPanelReading } from '../lib/story-reading';
import { ET_ZONE, zoneLabelForRange } from '../lib/et-ticks';
import {
  loadLightweightCharts,
  type LightweightChartApi,
  type LightweightMarkersApi,
  type LightweightSeriesApi,
} from '../lib/lightweight-charts-loader';
import { CHROME_PALETTE } from '../lib/chrome-palette';
import { pushEscapeLayer } from '../lib/escape-layers';
import {
  DEFAULT_CHART_TICKER,
  canonicalTickerSymbol,
  chartAriaLabel,
  chartSeriesTitle,
  tickersWithPriceSource,
} from '../lib/chart-ticker';
import { simpleMovingAverage, SMA_200_PERIOD, SMA_50_PERIOD } from '../lib/chart-sma';
import {
  EMA_20_PERIOD,
  exponentialMovingAverage,
  volumeHistogram,
  volumeToggleAvailable,
} from '../lib/chart-indicators';
import { MARKER_HIT_PX, clampMarkerY, markerHitBox, markerHitBoxes, markerIsOnPlot, markerTapPoint, nearestMarkerId } from '../lib/chart-marker-hit';
import { formatEasternClock } from '../lib/time-format';
import { ExpectedBadge } from './ExpectedBadge';
import { chartPriceLoadState } from '../lib/chart-price-load';
import {
  chartScaleMode,
  closeAtOrBefore,
  eventWindowPrices,
  groupTickerColour,
} from '../lib/chart-group-tickers';
import { marketPricesPath, tickersAfterPriceSkip } from '../lib/chart-price-request';
import { isDefaultLandingWindow, landingHourlyPricesPath } from '../lib/landing-price-request';
import type { LightweightPriceLineApi } from '../lib/lightweight-charts-loader';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_HOURLY_SPAN_MS = 180 * DAY_MS;
const TEAL = '#2DD4BF';
const LINE = '#60A5FA';
const SMA_LINE = '#9BB4F0';
const SMA_50_LINE = '#C4B5FD';
const EMA_LINE = '#F3F6FA';
const VOLUME_UP = '#7A8BA0';
const VOLUME_DOWN = '#5C6B7C';
const SMA_LOOKBACK_MS = 420 * DAY_MS;
const MARKER = '#5EEAD4';
const CAUSE_MARKER = '#93C5FD';
const FUTURE_MARKER = '#93C5FD';
const BAND_FILL = 'rgba(45, 212, 191, 0.18)';
const CARRY_LINE = '#93C5FD';

function formatTapValue(
  price: number | null,
  indexed: boolean,
  bars: readonly { tsMs: number; close: number }[],
  windowMinMs: number
): string {
  if (price === null) return '—';
  if (!indexed) {
    const digits = Math.abs(price) >= 1000 ? 0 : 2;
    return `$${price.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })}`;
  }
  const start = closeAtOrBefore(bars, windowMinMs) ?? bars[0]?.close ?? null;
  if (start === null || start === 0) return '—';
  const pct = (price / start - 1) * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function chartPriceFormatter(indexed: boolean): (price: number) => string {
  return (price: number) => {
    if (indexed) return `${price > 0 ? '+' : ''}${price.toFixed(1)}%`;
    // Whole dollars hide a tight stock range such as HUBG near $22.
    const digits = Math.abs(price) >= 1000 ? 0 : 2;
    return `$${price.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })}`;
  };
}

export interface OverlaySeries {
  ticker: string;
  label: string;
  bars: readonly ChartBar[];
}

export interface PriceChartProps {
  events: readonly MarketEventNode[];
  /** Dataset quotes used when the price API has no bars. */
  fallbackPrices: readonly PricePoint[];
  selectedEventId: string | null;
  onSelectEvent: (id: string) => void;
  /** UTC bounds of the page window (today ±7 days ET, or that span centred on a deep-linked event). */
  windowMinMs: number;
  windowMaxMs: number;
  /** Present when a `?event=` deep link should scroll the chart into view. */
  focusTimestampMs?: number | null;
  /**
   * Extra series plotted with the main ticker. Two or more series are rebased
   * to percent change from the window start. A single series keeps its own price.
   */
  overlays?: readonly OverlaySeries[];
  /** Fetch BTC-USD and plot it with the main series as percent change. */
  overlayBtc?: boolean;
  /** Price-feed ticker for the main series. Defaults to BTC-USD. */
  ticker?: string;
  /** Draw a 200-day SMA from the loaded daily bars when enough closes exist. */
  showSma200?: boolean;
  /** Draw a 50-day SMA from the loaded daily bars when enough closes exist. */
  showSma50?: boolean;
  /** Draw a 20-day EMA from the loaded daily bars when enough closes exist. */
  showEma20?: boolean;
  /** Draw a volume histogram in a pane below price when bars include volume. */
  showVolume?: boolean;
  /** Daily bars loaded for the SMA, including history before the visible window. */
  onDailyBarCount?: (count: number) => void;
  /** True when the plotted bars include real upstream volume. */
  onVolumeAvailable?: (available: boolean) => void;
  /** Fired when a completed fetch leaves a non-BTC ticker with no bars. */
  onEmptyTicker?: (ticker: string) => void;
  /** Earlier causes of the selected event, drawn in a distinct data colour. */
  linkedCauseIds?: ReadonlySet<string>;
  /** Page-load clock. Future markers and the today line stay on this instant. */
  nowMs?: number;
  /** Incrementing signal that resets manual pan/zoom back to the landing window. */
  resetSignal?: number;
  /**
   * Tickers for the selected event group, primary first. Two tickers keep
   * separate price axes; three or more share a percent axis. Empty on landing.
   */
  groupTickers?: readonly string[];
  /** Selected event window. Start and end closes draw as price lines. */
  eventWindow?: { startMs: number; endMs?: number | null } | null;
  /** Numbered story flags for the selected price event. Empty hides the flags and legend. */
  storyFlags?: readonly StoryFlag[];
  /** Plain-language reading for each story flag, keyed by event id. */
  storyReadings?: Readonly<Record<string, StoryPanelReading>>;
  /** Event whose dot and flag flash after a list click. */
  flashEventId?: string | null;
  /** Double-click or double-tap on the plot returns to the landing window. */
  onResetView?: () => void;
  /** Flag tap selects the event and asks the list to reveal that row. */
  onStoryFlagSelect?: (id: string) => void;
}

const NO_STORY_FLAGS: readonly StoryFlag[] = [];

const NO_STORY_READINGS: Readonly<Record<string, StoryPanelReading>> = {};

const NO_GROUP_TICKERS: readonly string[] = [];

/** Stable default so an omitted overlays prop does not rebuild the BTC overlay every render. */
const NO_OVERLAYS: readonly OverlaySeries[] = [];

interface PlacedMarker {
  eventId: string;
  label: string;
  ariaLabel: string;
  x: number;
  y: number;
  future: boolean;
  expected: boolean;
  timeMs: number;
}

interface PlacedBand {
  eventId: string;
  label: string;
  left: number;
  width: number;
}

function formatEtDay(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: ET_ZONE,
    month: 'short',
    day: 'numeric',
  }).format(new Date(ms));
}

function formatTick(ms: number, spanMs: number): string {
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: ET_ZONE,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))) {
    parts[part.type] = part.value;
  }
  const dayNum = parts.day ?? '';
  const month = parts.month ?? '';
  // Compact ET ticks so the first and last labels stay fully visible at the plot edges.
  if (spanMs <= 3 * DAY_MS) {
    const hour = String(Number(parts.hour ?? '0') % 24).padStart(2, '0');
    return `${hour}:${parts.minute ?? '00'}`;
  }
  if (dayNum === '1') return `${month} ${dayNum}`.trim();
  return dayNum;
}

function toUnix(ms: number): number {
  return Math.floor(ms / 1000);
}

async function fetchTickersBars(
  tickers: readonly string[],
  interval: '1h' | '1d',
  fromMs: number,
  toMs: number
): Promise<{ bars: Record<string, ChartBar[]>; skipped: string[] }> {
  const empty: Record<string, ChartBar[]> = {};
  for (const ticker of tickers) empty[ticker] = [];
  const requested = tickersWithPriceSource(tickers);
  const unsourced = tickers.filter((ticker) => !requested.includes(ticker));
  if (requested.length === 0 || !(toMs > fromMs)) return { bars: empty, skipped: unsourced };
  const res = await fetch(marketPricesPath(requested, interval, fromMs, toMs));
  if (!res.ok) return { bars: empty, skipped: unsourced };
  if (res.headers.get('cache-control')?.includes('no-store')) {
    return { bars: empty, skipped: unsourced };
  }
  const body = (await res.json()) as MarketPricesResponse;
  const out = { ...empty };
  for (const series of body.series) {
    const match = requested.find(
      (ticker) => canonicalTickerSymbol(ticker) === canonicalTickerSymbol(series.ticker)
    );
    if (!match) continue;
    out[match] = barsFromColumnar(series.t, series.c, series.v);
  }
  return { bars: out, skipped: [...unsourced, ...(body.skipped ?? [])] };
}

async function fetchTickerBars(
  ticker: string,
  interval: '1h' | '1d',
  fromMs: number,
  toMs: number
): Promise<ChartBar[]> {
  const fetched = await fetchTickersBars([ticker], interval, fromMs, toMs);
  return fetched.bars[ticker] ?? [];
}

async function fetchPricesPath(path: string, ticker: string): Promise<ChartBar[]> {
  const res = await fetch(path);
  if (!res.ok) return [];
  if (res.headers.get('cache-control')?.includes('no-store')) return [];
  const body = (await res.json()) as MarketPricesResponse;
  const series = body.series.find((item) => item.ticker === ticker);
  if (!series) return [];
  return barsFromColumnar(series.t, series.c, series.v);
}

export const PriceChart: React.FC<PriceChartProps> = ({
  events,
  fallbackPrices,
  selectedEventId,
  onSelectEvent,
  windowMinMs,
  windowMaxMs,
  focusTimestampMs = null,
  overlays = NO_OVERLAYS,
  overlayBtc = false,
  ticker = DEFAULT_CHART_TICKER,
  showSma200 = false,
  showSma50 = false,
  showEma20 = false,
  showVolume = false,
  onDailyBarCount,
  onVolumeAvailable,
  onEmptyTicker,
  linkedCauseIds,
  nowMs = Date.now(),
  resetSignal = 0,
  groupTickers = NO_GROUP_TICKERS,
  eventWindow = null,
  storyFlags = NO_STORY_FLAGS,
  storyReadings = NO_STORY_READINGS,
  flashEventId = null,
  onResetView,
  onStoryFlagSelect,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<LightweightChartApi | null>(null);
  const seriesRef = useRef<LightweightSeriesApi | null>(null);
  const smaSeriesRef = useRef<LightweightSeriesApi | null>(null);
  const sma50SeriesRef = useRef<LightweightSeriesApi | null>(null);
  const emaSeriesRef = useRef<LightweightSeriesApi | null>(null);
  const volumeSeriesRef = useRef<LightweightSeriesApi | null>(null);
  const carrySeriesRef = useRef<LightweightSeriesApi | null>(null);
  const overlaySeriesRef = useRef<LightweightSeriesApi[]>([]);
  const seriesKeyRef = useRef('');
  const priceLinesRef = useRef<LightweightPriceLineApi[]>([]);
  const markersRef = useRef<LightweightMarkersApi | null>(null);
  const markerPayloadRef = useRef<readonly Record<string, unknown>[]>([]);
  const userAdjustedRef = useRef(false);
  const fittingWindowRef = useRef(false);
  const tapPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastPlotTapRef = useRef(0);
  const spanRef = useRef(Math.max(HOUR_MS, windowMaxMs - windowMinMs));
  const windowRef = useRef({ minMs: windowMinMs, maxMs: windowMaxMs });
  windowRef.current = { minMs: windowMinMs, maxMs: windowMaxMs };
  const onSelectRef = useRef(onSelectEvent);
  onSelectRef.current = onSelectEvent;
  const onDailyCountRef = useRef(onDailyBarCount);
  onDailyCountRef.current = onDailyBarCount;
  const onVolumeAvailableRef = useRef(onVolumeAvailable);
  onVolumeAvailableRef.current = onVolumeAvailable;
  const onEmptyTickerRef = useRef(onEmptyTicker);
  onEmptyTickerRef.current = onEmptyTicker;
  const labelId = useId();

  const [hourly, setHourly] = useState<ChartBar[] | null>(null);
  const [daily, setDaily] = useState<ChartBar[] | null>(null);
  const [btcHourly, setBtcHourly] = useState<ChartBar[] | null>(null);
  const [btcDaily, setBtcDaily] = useState<ChartBar[] | null>(null);
  const [groupHourly, setGroupHourly] = useState<Record<string, ChartBar[] | null>>({});
  const [groupDaily, setGroupDaily] = useState<Record<string, ChartBar[] | null>>({});
  const [skippedTickers, setSkippedTickers] = useState<string[]>([]);
  const [hiddenTickers, setHiddenTickers] = useState<ReadonlySet<string>>(new Set());
  const [tapReadout, setTapReadout] = useState<{
    time: string;
    rows: { ticker: string; label: string; colour: string }[];
  } | null>(null);
  const [ready, setReady] = useState(false);
  // Bumps on every chart create so data effects rebind even when `ready` stays true.
  const [chartEpoch, setChartEpoch] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const indexedRef = useRef(false);
  const [tooltip, setTooltip] = useState<{ label: string; time: string; x: number; expected: boolean } | null>(
    null
  );
  const [placed, setPlaced] = useState<{ markers: PlacedMarker[]; bands: PlacedBand[] }>({
    markers: [],
    bands: [],
  });
  const [todayX, setTodayX] = useState<number | null>(null);
  const [windowMarks, setWindowMarks] = useState<{ startX: number | null; endX: number | null }>({
    startX: null,
    endX: null,
  });
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);
  const [openStoryId, setOpenStoryId] = useState<string | null>(null);
  const [openStoryClusterId, setOpenStoryClusterId] = useState<string | null>(null);
  const [plotSize, setPlotSize] = useState({ width: 0, height: 280 });
  const openedStoryRef = useRef<StoryFlag | null>(null);
  const storyReturnRef = useRef<{ eventId: string; clusterId: string | null } | null>(null);
  const chipReturnIdRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<'story' | 'chip' | null>(null);
  const rememberStoryReturn = (eventId: string, clusterId: string | null) => {
    storyReturnRef.current = { eventId, clusterId };
  };
  const closeOpenStory = () => {
    openedStoryRef.current = null;
    pendingFocusRef.current = 'story';
    setOpenStoryId(null);
  };
  useEffect(() => {
    if (!openClusterId && !openStoryClusterId && !openStoryId) return;
    return pushEscapeLayer('chart-overlay', () => {
      if (openStoryId) {
        closeOpenStory();
        setOpenStoryClusterId(null);
        setOpenClusterId(null);
        return;
      }
      if (openStoryClusterId) {
        chipReturnIdRef.current = openStoryClusterId;
        pendingFocusRef.current = 'chip';
        setOpenStoryClusterId(null);
        setOpenClusterId(null);
        return;
      }
      setOpenClusterId(null);
    });
  }, [openClusterId, openStoryClusterId, openStoryId]);
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (pending === 'story' && openStoryId) return;
    if (pending === 'chip' && openStoryClusterId) return;
    pendingFocusRef.current = null;
    if (pending === 'chip') {
      const clusterId = chipReturnIdRef.current;
      if (!clusterId) return;
      document
        .querySelector<HTMLElement>(
          `[data-testid="price-chart-story-flag-cluster"][data-story-cluster-id="${clusterId}"]`
        )
        ?.focus();
      return;
    }
    const ret = storyReturnRef.current;
    if (!ret) return;
    const flag = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="price-chart-story-flag"]')).find(
      (node) =>
        node.getAttribute('data-event-id') === ret.eventId &&
        !node.closest('[data-testid="price-chart-story-flag-list"]')
    );
    if (flag) {
      flag.focus();
      return;
    }
    const chip = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="price-chart-story-flag-cluster"]')
    ).find((node) => {
      if (ret.clusterId && node.getAttribute('data-story-cluster-id') === ret.clusterId) return true;
      return (node.getAttribute('data-story-event-ids') ?? '').split(' ').includes(ret.eventId);
    });
    chip?.focus();
  }, [openStoryId, openStoryClusterId]);
  const [visible, setVisible] = useState({ minMs: windowMinMs, maxMs: windowMaxMs });
  spanRef.current = Math.max(HOUR_MS, visible.maxMs - visible.minMs);

  const rememberVisible = (minMs: number, maxMs: number) => {
    setVisible((prev) => (prev.minMs === minMs && prev.maxMs === maxMs ? prev : { minMs, maxMs }));
  };

  useEffect(() => {
    userAdjustedRef.current = false;
    rememberVisible(windowMinMs, windowMaxMs);
  }, [windowMinMs, windowMaxMs]);

  useEffect(() => {
    if (focusTimestampMs == null) return;
    hostRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusTimestampMs]);

  const seriesKey = `${ticker}|${groupTickers.join('|')}`;
  seriesKeyRef.current = seriesKey;

  useEffect(() => {
    let cancelled = false;
    setHourly(null);
    setDaily(null);
    const toMs = Math.max(windowMaxMs, windowMinMs + HOUR_MS);
    const hourlyFrom = Math.max(windowMinMs, toMs - MAX_HOURLY_SPAN_MS);
    const dailyFrom = Math.min(windowMinMs - DAY_MS, toMs - SMA_LOOKBACK_MS);
    const landingHourly =
      ticker === DEFAULT_CHART_TICKER && isDefaultLandingWindow(windowMinMs, windowMaxMs, nowMs);
    // Daily and hourly land independently so SMA / EMA / Volume can recompute
    // as soon as the slower series arrives, including prod hourly-then-daily.
    const hourlyRequest = landingHourly
      ? fetchPricesPath(landingHourlyPricesPath(nowMs), ticker)
      : fetchTickerBars(ticker, '1h', hourlyFrom, toMs);
    void hourlyRequest
      .then((bars) => {
        if (!cancelled) setHourly(bars);
      })
      .catch(() => {
        if (!cancelled) setHourly([]);
      });
    void fetchTickerBars(ticker, '1d', dailyFrom, toMs)
      .then((bars) => {
        if (!cancelled) setDaily(bars);
      })
      .catch(() => {
        if (!cancelled) setDaily([]);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker, windowMinMs, windowMaxMs, nowMs]);

  const plottedGroupTickers = useMemo(
    () => tickersAfterPriceSkip(tickersWithPriceSource(groupTickers), skippedTickers),
    [groupTickers, skippedTickers]
  );
  const groupMode = plottedGroupTickers.length >= 2;
  const extraGroupTickers = useMemo(
    () => plottedGroupTickers.filter((item) => item !== ticker),
    [plottedGroupTickers, ticker]
  );
  useEffect(() => {
    setSkippedTickers([]);
    setGroupHourly({});
    setGroupDaily({});
  }, [ticker, groupTickers.join('|')]);
  const overlayWanted = !groupMode && overlayBtc && ticker !== DEFAULT_CHART_TICKER;
  useEffect(() => {
    if (!overlayWanted) {
      setBtcHourly(null);
      setBtcDaily(null);
      return;
    }
    let cancelled = false;
    setBtcHourly(null);
    setBtcDaily(null);
    const toMs = Math.max(windowMaxMs, windowMinMs + HOUR_MS);
    const hourlyFrom = Math.max(windowMinMs, toMs - MAX_HOURLY_SPAN_MS);
    const dailyFrom = Math.min(windowMinMs - DAY_MS, toMs - SMA_LOOKBACK_MS);
    void fetchTickerBars(DEFAULT_CHART_TICKER, '1h', hourlyFrom, toMs)
      .then((bars) => {
        if (!cancelled) setBtcHourly(bars);
      })
      .catch(() => {
        if (!cancelled) setBtcHourly([]);
      });
    void fetchTickerBars(DEFAULT_CHART_TICKER, '1d', dailyFrom, toMs)
      .then((bars) => {
        if (!cancelled) setBtcDaily(bars);
      })
      .catch(() => {
        if (!cancelled) setBtcDaily([]);
      });
    return () => {
      cancelled = true;
    };
  }, [overlayWanted, windowMinMs, windowMaxMs]);

  useEffect(() => {
    setHiddenTickers(new Set());
    setTapReadout(null);
  }, [ticker, groupTickers.join('|')]);

  const allowBtcFallback = ticker === DEFAULT_CHART_TICKER;
  const fetchedSelected = useMemo(() => {
    const fetched = selectChartBars(hourly ?? [], daily ?? [], windowMinMs, windowMaxMs);
    if (fetched.bars.length > 0) return fetched;
    if (!allowBtcFallback) return fetched;
    const fallback = selectChartBars(barsFromPricePoints(fallbackPrices), [], windowMinMs, windowMaxMs);
    if (fallback.bars.length > 0) return fallback;
    return selectChartBars([], barsFromPricePoints(fallbackPrices), windowMinMs, windowMaxMs);
  }, [hourly, daily, fallbackPrices, windowMinMs, windowMaxMs, allowBtcFallback]);
  const selected = useMemo(
    () => ({ ...fetchedSelected, bars: barsThroughNow(fetchedSelected.bars, nowMs) }),
    [fetchedSelected, nowMs]
  );
  const loadState = chartPriceLoadState(hourly, daily, fetchedSelected.bars.length);
  useEffect(() => {
    if (loadState !== 'empty' || ticker === DEFAULT_CHART_TICKER) return;
    onEmptyTickerRef.current?.(ticker);
  }, [loadState, ticker]);

  useEffect(() => {
    if (extraGroupTickers.length === 0) {
      setGroupHourly({});
      setGroupDaily({});
      return;
    }
    // Primary hourly and daily finish before any extra ticker is requested.
    if (hourly === null || daily === null) return;
    let cancelled = false;
    const requestKey = seriesKey;
    const stillCurrent = () => !cancelled && seriesKeyRef.current === requestKey;
    const pendingHourly: Record<string, ChartBar[] | null> = {};
    const pendingDaily: Record<string, ChartBar[] | null> = {};
    for (const item of extraGroupTickers) {
      pendingHourly[item] = null;
      pendingDaily[item] = null;
    }
    setGroupHourly(pendingHourly);
    setGroupDaily(pendingDaily);
    const toMs = Math.max(windowMaxMs, windowMinMs + HOUR_MS);
    const hourlyFrom = Math.max(windowMinMs, toMs - MAX_HOURLY_SPAN_MS);
    const dailyFrom = Math.min(windowMinMs - DAY_MS, toMs - SMA_LOOKBACK_MS);
    void fetchTickersBars(extraGroupTickers, '1h', hourlyFrom, toMs)
      .then(async (groupFetch) => {
        if (!stillCurrent()) return;
        if (groupFetch.skipped.length > 0) {
          setSkippedTickers((previous) => [...new Set([...previous, ...groupFetch.skipped])]);
        }
        const groupBars = groupFetch.bars;
        setGroupHourly(groupBars);
        const missing = tickersAfterPriceSkip(
          extraGroupTickers.filter((item) => (groupBars[item] ?? []).length === 0),
          groupFetch.skipped
        );
        if (missing.length === 0) {
          const settled: Record<string, ChartBar[]> = {};
          for (const item of extraGroupTickers) settled[item] = [];
          setGroupDaily(settled);
          return;
        }
        const dailyFetch = await fetchTickersBars(missing, '1d', dailyFrom, toMs);
        if (!stillCurrent()) return;
        if (dailyFetch.skipped.length > 0) {
          setSkippedTickers((previous) => [...new Set([...previous, ...dailyFetch.skipped])]);
        }
        const dailyBars = dailyFetch.bars;
        const settled: Record<string, ChartBar[]> = {};
        for (const item of extraGroupTickers) settled[item] = dailyBars[item] ?? [];
        setGroupDaily(settled);
      })
      .catch(() => {
        if (!stillCurrent()) return;
        const empty: Record<string, ChartBar[]> = {};
        for (const item of extraGroupTickers) empty[item] = [];
        setGroupHourly(empty);
        setGroupDaily(empty);
      });
    return () => {
      cancelled = true;
    };
  }, [extraGroupTickers.join('|'), seriesKey, windowMinMs, windowMaxMs, hourly, daily]);
  const showLoading = loadState === 'loading';
  const showEmpty = loadState === 'empty';
  const btcOverlayBars = useMemo(() => {
    if (!overlayWanted || (btcHourly === null && btcDaily === null)) return [];
    const fetched = selectChartBars(btcHourly ?? [], btcDaily ?? [], windowMinMs, windowMaxMs);
    if (fetched.bars.length > 0) return fetched.bars;
    return selectChartBars(barsFromPricePoints(fallbackPrices), [], windowMinMs, windowMaxMs).bars;
  }, [overlayWanted, btcHourly, btcDaily, fallbackPrices, windowMinMs, windowMaxMs]);
  const plottedOverlays = useMemo(() => {
    const extra = [...overlays];
    if (groupMode) {
      for (const item of extraGroupTickers) {
        const hourly = groupHourly[item];
        const daily = groupDaily[item];
        if (hourly === undefined && daily === undefined) continue;
        if (hourly === null && daily === null) continue;
        const fetched = selectChartBars(hourly ?? [], daily ?? [], windowMinMs, windowMaxMs);
        const bars = barsThroughNow(fetched.bars, nowMs);
        if (bars.length === 0) continue;
        extra.push({ ticker: item, label: item === DEFAULT_CHART_TICKER ? 'BTC' : item, bars });
      }
      return extra;
    }
    if (overlayWanted && btcOverlayBars.length > 0) {
      extra.unshift({ ticker: DEFAULT_CHART_TICKER, label: 'BTC', bars: btcOverlayBars });
    }
    return extra;
  }, [
    overlays,
    groupMode,
    extraGroupTickers,
    groupHourly,
    groupDaily,
    overlayWanted,
    btcOverlayBars,
    windowMinMs,
    windowMaxMs,
    nowMs,
  ]);
  const visibleOverlays = useMemo(
    () => plottedOverlays.filter((overlay) => !hiddenTickers.has(overlay.ticker)),
    [plottedOverlays, hiddenTickers]
  );
  const smaPoints = useMemo(() => {
    if (!showSma200 || !daily) return [];
    return simpleMovingAverage(daily, SMA_200_PERIOD);
  }, [showSma200, daily]);
  const sma50Points = useMemo(() => {
    if (!showSma50 || !daily) return [];
    return simpleMovingAverage(daily, SMA_50_PERIOD);
  }, [showSma50, daily]);
  const emaPoints = useMemo(() => {
    if (!showEma20 || !daily) return [];
    return exponentialMovingAverage(daily, EMA_20_PERIOD);
  }, [showEma20, daily]);
  const volumePoints = useMemo(() => {
    if (!showVolume) return [];
    return volumeHistogram(selected.bars);
  }, [showVolume, selected.bars]);

  useEffect(() => {
    onDailyCountRef.current?.(daily?.length ?? 0);
  }, [daily]);

  useEffect(() => {
    onVolumeAvailableRef.current?.(volumeToggleAvailable(hourly, daily, selected.bars));
  }, [hourly, daily, selected.bars]);

  const seriesCount = 1 + plottedOverlays.length;
  const scaleMode = chartScaleMode(seriesCount, groupMode);
  const indexed = scaleMode === 'percent' || (!groupMode && shouldIndexOverlay(seriesCount));
  const seriesColour = (itemTicker: string) => groupTickerColour(itemTicker, groupTickers);
  const overlayColour = (overlayTicker: string) => seriesColour(overlayTicker);
  const extraTickerSettled = (itemTicker: string) => {
    const hourlyBars = groupHourly[itemTicker];
    if (hourlyBars == null) return false;
    if (hourlyBars.length > 0) return true;
    return groupDaily[itemTicker] != null;
  };
  const groupTickerPending = (itemTicker: string) =>
    itemTicker === ticker ? loadState === 'loading' : !extraTickerSettled(itemTicker);
  const groupTickerEmpty = (itemTicker: string) => {
    if (groupTickerPending(itemTicker)) return false;
    if (itemTicker === ticker) return selected.bars.length === 0;
    return !plottedOverlays.some((overlay) => overlay.ticker === itemTicker);
  };
  const showGroupTapReadout = (timeMs: number) => {
    if (!groupMode) return;
    const rows = [
      ...(hiddenTickers.has(ticker)
        ? []
        : [
            {
              ticker,
              colour: seriesColour(ticker),
              label: formatTapValue(closeAtOrBefore(selected.bars, timeMs), indexed, selected.bars, windowMinMs),
            },
          ]),
      ...visibleOverlays.map((overlay) => ({
        ticker: overlay.ticker,
        colour: overlayColour(overlay.ticker),
        label: formatTapValue(closeAtOrBefore(overlay.bars, timeMs), indexed, overlay.bars, windowMinMs),
      })),
    ];
    setTapReadout({ time: formatEasternClock(timeMs), rows });
  };
  const dualAxis = scaleMode === 'dual';
  indexedRef.current = indexed;
  const mainPercent = useMemo(() => {
    if (!indexed) return [];
    return rebaseSeriesToPercentChange(
      { t: selected.bars.map((bar) => bar.tsMs), c: selected.bars.map((bar) => bar.close) },
      windowMinMs,
      windowMaxMs
    ).points;
  }, [indexed, selected.bars, windowMinMs, windowMaxMs]);
  const overlayPercent = useMemo(() => {
    const first = plottedOverlays[0];
    if (!indexed || !first) return [];
    return rebaseSeriesToPercentChange(
      { t: first.bars.map((bar) => bar.tsMs), c: first.bars.map((bar) => bar.close) },
      windowMinMs,
      windowMaxMs
    ).points;
  }, [indexed, plottedOverlays, windowMinMs, windowMaxMs]);
  const plottedSmaPoints = useMemo(
    () =>
      plottedIndicatorPoints(smaPoints, {
        indexed,
        primaryBars: selected.bars,
        dailyBars: daily ?? [],
        windowMinMs,
        windowMaxMs,
      }),
    [indexed, smaPoints, selected.bars, daily, windowMinMs, windowMaxMs]
  );
  const plottedSma50Points = useMemo(
    () =>
      plottedIndicatorPoints(sma50Points, {
        indexed,
        primaryBars: selected.bars,
        dailyBars: daily ?? [],
        windowMinMs,
        windowMaxMs,
      }),
    [indexed, sma50Points, selected.bars, daily, windowMinMs, windowMaxMs]
  );
  const plottedEmaPoints = useMemo(
    () =>
      plottedIndicatorPoints(emaPoints, {
        indexed,
        primaryBars: selected.bars,
        dailyBars: daily ?? [],
        windowMinMs,
        windowMaxMs,
      }),
    [indexed, emaPoints, selected.bars, daily, windowMinMs, windowMaxMs]
  );
  const carryPoints = useMemo(() => {
    const last = selected.bars[selected.bars.length - 1];
    return futureCarryForward(last, nowMs, windowMaxMs);
  }, [selected.bars, nowMs, windowMaxMs]);
  const mainPoints = useMemo(() => {
    const priced = indexed
      ? mainPercent.map((point) => ({ time: toUnix(point.tsMs), value: point.value }))
      : selected.bars.map((bar) => ({ time: toUnix(bar.tsMs), value: bar.close }));
    // Whitespace keeps the ±7 day window on the scale when later bars do not exist yet.
    const byTime = new Map<number, { time: number; value?: number }>();
    for (const point of priced) byTime.set(point.time, point);
    const addGap = (ms: number) => {
      const time = toUnix(ms);
      if (!byTime.has(time)) byTime.set(time, { time });
    };
    addGap(windowMinMs);
    addGap(windowMaxMs);
    for (const point of carryPoints) addGap(point.tsMs);
    for (let ms = windowMinMs; ms <= windowMaxMs; ms += HOUR_MS) addGap(ms);
    for (const event of events) {
      if (event.timestampMs >= windowMinMs && event.timestampMs <= windowMaxMs) addGap(event.timestampMs);
      if (
        event.endTimestampMs &&
        event.endTimestampMs >= windowMinMs &&
        event.endTimestampMs <= windowMaxMs
      ) {
        addGap(event.endTimestampMs);
      }
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }, [indexed, mainPercent, selected.bars, windowMinMs, windowMaxMs, events, carryPoints]);

  const graphics = useMemo(
    () => mapEventsToChartGraphics(events, windowMinMs, windowMaxMs, nowMs),
    [events, windowMinMs, windowMaxMs, nowMs]
  );

  const barTimes = useMemo(() => {
    const times = selected.bars.map((bar) => bar.tsMs);
    for (const point of carryPoints) times.push(point.tsMs);
    for (const event of events) {
      if (event.timestampMs >= windowMinMs && event.timestampMs <= windowMaxMs) {
        times.push(event.timestampMs);
      }
    }
    return times;
  }, [selected.bars, carryPoints, events, windowMinMs, windowMaxMs]);

  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return;
    let cancelled = false;
    let chart: LightweightChartApi | null = null;

    void loadLightweightCharts()
      .then((lib) => {
        if (cancelled || !canvasRef.current) return;
        chart = lib.createChart(canvasRef.current, {
          autoSize: true,
          layout: {
            background: { type: lib.ColorType.Solid, color: CHROME_PALETTE.inset },
            textColor: CHROME_PALETTE.muted,
            fontFamily: 'JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 11,
            attributionLogo: true,
          },
          grid: {
            vertLines: { color: CHROME_PALETTE.line },
            horzLines: { color: CHROME_PALETTE.line },
          },
          rightPriceScale: { borderColor: CHROME_PALETTE.line },
          leftPriceScale: { visible: false, borderColor: CHROME_PALETTE.line },
          timeScale: {
            borderColor: CHROME_PALETTE.line,
            timeVisible: true,
            secondsVisible: false,
            // Leave room so the last ET day label is not covered by the price scale.
            rightOffset: 6,
            // Hourly bars across a deep-linked month must still fit a 390px plot.
            minBarSpacing: 0.05,
            tickMarkFormatter: (time: number) => {
              const label = formatTick(Number(time) * 1000, spanRef.current);
              const x = chartRef.current?.timeScale().timeToCoordinate(Number(time));
              // timeToCoordinate is relative to the plot pane, not the price scale.
              const plotWidth =
                canvasRef.current?.querySelector('canvas')?.clientWidth ??
                canvasRef.current?.clientWidth ??
                0;
              if (x == null || plotWidth <= 0) return label;
              // Drop a tick rather than paint a clipped fragment such as "2" for "29".
              const half = Math.max(10, label.length * 3.6);
              if (x - half < 2 || x + half > plotWidth - 2) return '';
              return label;
            },
          },
          localization: {
            timeFormatter: (time: number) => formatEasternClock(Number(time) * 1000),
            priceFormatter: chartPriceFormatter(indexedRef.current),
          },
          crosshair: {
            mode: lib.CrosshairMode.Normal,
            vertLine: { color: CHROME_PALETTE.line, width: 1, labelBackgroundColor: CHROME_PALETTE.raised },
            horzLine: { color: CHROME_PALETTE.line, width: 1, labelBackgroundColor: CHROME_PALETTE.brand },
          },
          handleScroll: {
            mouseWheel: true,
            pressedMouseMove: true,
            horzTouchDrag: true,
            vertTouchDrag: false,
          },
          handleScale: {
            axisPressedMouseMove: { time: true, price: false },
            mouseWheel: true,
            pinch: true,
          },
        });
        const series = chart.addSeries(lib.LineSeries, {
          color: LINE,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: true,
          crosshairMarkerRadius: 4,
          title: chartSeriesTitle(ticker, indexedRef.current),
        });
        chartRef.current = chart;
        seriesRef.current = series;
        markersRef.current = lib.createSeriesMarkers(series, []);
        userAdjustedRef.current = false;
        setChartEpoch((epoch) => epoch + 1);
        setReady(true);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Chart failed to load.');
      });

    return () => {
      cancelled = true;
      markersRef.current?.detach();
      markersRef.current = null;
      seriesRef.current = null;
      smaSeriesRef.current = null;
      sma50SeriesRef.current = null;
      emaSeriesRef.current = null;
      volumeSeriesRef.current = null;
      carrySeriesRef.current = null;
      overlaySeriesRef.current = [];
      priceLinesRef.current = [];
      chart?.remove();
      chartRef.current = null;
      setReady(false);
    };
  }, [ticker]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !ready) return;
    try {
      chart.applyOptions({
        localization: {
          timeFormatter: (time: number) => formatEasternClock(Number(time) * 1000),
          priceFormatter: chartPriceFormatter(indexed),
        },
      });
      series.applyOptions({
        title: chartSeriesTitle(ticker, indexed),
        color: groupMode ? seriesColour(ticker) : LINE,
      });
      chart.applyOptions({
        leftPriceScale: { visible: dualAxis, borderColor: CHROME_PALETTE.line },
      });
      series.applyOptions({ visible: !hiddenTickers.has(ticker) });
    } catch {
      // A ticker switch remounts the chart while this update is in flight.
    }
  }, [ready, chartEpoch, indexed, ticker, groupMode, dualAxis, hiddenTickers, groupTickers.join('|')]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !ready) return;
    if (chartRef.current !== chart || seriesRef.current !== series) return;
    try {
      series.setData(mainPoints);
      if (carrySeriesRef.current) {
        try {
          chart.removeSeries(carrySeriesRef.current);
        } catch {
          // Remount can drop the series first.
        }
        carrySeriesRef.current = null;
      }
      if (carryPoints.length > 1 && !indexed) {
        void loadLightweightCharts().then((lib) => {
          if (chartRef.current !== chart || seriesRef.current !== series) return;
          const carry = chart.addSeries(lib.LineSeries, {
            color: CARRY_LINE,
            lineWidth: 1,
            lineStyle: lib.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            title: '',
          });
          carry.setData(carryPoints.map((point) => ({ time: toUnix(point.tsMs), value: point.close })));
          carrySeriesRef.current = carry;
          applySeriesMarkers();
          // Adding the carry series can snap the scale to the last hour bar.
          if (!userAdjustedRef.current && chartRef.current === chart) {
            chart.timeScale().setVisibleRange({
              from: toUnix(windowMinMs),
              to: toUnix(windowMaxMs),
            });
          }
        });
      }
      // Re-fit after bars arrive. Lightweight Charts clamps an early range to
      // whatever points existed then, which hid a deep-linked December window.
      if (!userAdjustedRef.current) {
        chart.timeScale().setVisibleRange({
          from: toUnix(windowMinMs),
          to: toUnix(windowMaxMs),
        });
      }
    } catch {
      // A ticker switch remounts the chart while this update is in flight.
    }
  }, [ready, chartEpoch, mainPoints, windowMinMs, windowMaxMs, carryPoints, indexed]);

  useEffect(() => {
    const node = canvasRef.current;
    if (!node || !ready) return;
    const fit = () => {
      if (userAdjustedRef.current) return;
      const chart = chartRef.current;
      if (!chart) return;
      const bounds = windowRef.current;
      try {
        chart.timeScale().setVisibleRange({
          from: toUnix(bounds.minMs),
          to: toUnix(bounds.maxMs),
        });
      } catch {
        // A remount can remove the chart before a queued resize callback runs.
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ready, chartEpoch]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;
    let cancelled = false;
    const clearOverlaySeries = () => {
      if (chartRef.current !== chart) {
        overlaySeriesRef.current = [];
        return;
      }
      for (const line of overlaySeriesRef.current) {
        try {
          chart.removeSeries(line);
        } catch {
          // The chart may already have dropped the series during a remount.
        }
      }
      overlaySeriesRef.current = [];
    };
    void loadLightweightCharts().then((lib) => {
      if (cancelled || chartRef.current !== chart) return;
      try {
        clearOverlaySeries();
        if (!indexed && !dualAxis) {
          applySeriesMarkers();
          return;
        }
        visibleOverlays.forEach((overlay, index) => {
          if (cancelled || chartRef.current !== chart) return;
          const colour = groupMode ? overlayColour(overlay.ticker) : index === 0 ? TEAL : CHROME_PALETTE.muted;
          const line = chart.addSeries(lib.LineSeries, {
            color: colour,
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: dualAxis,
            title: overlay.label,
            priceScaleId: dualAxis ? 'left' : 'right',
          });
          if (indexed) {
            const rebased = rebaseSeriesToPercentChange(
              { t: overlay.bars.map((bar) => bar.tsMs), c: overlay.bars.map((bar) => bar.close) },
              windowMinMs,
              windowMaxMs
            );
            line.setData(rebased.points.map((point) => ({ time: toUnix(point.tsMs), value: point.value })));
          } else {
            line.setData(overlay.bars.map((bar) => ({ time: toUnix(bar.tsMs), value: bar.close })));
          }
          overlaySeriesRef.current.push(line);
        });
        // Adding the BTC overlay drops the catalyst dots and can clamp the
        // visible window, which also leaves the main percent line off the scale.
        if (!cancelled && chartRef.current === chart) {
          const series = seriesRef.current;
          if (series) series.setData(mainPoints);
          applySeriesMarkers();
          if (!userAdjustedRef.current) {
            try {
              chart.timeScale().setVisibleRange({
                from: toUnix(windowMinMs),
                to: toUnix(windowMaxMs),
              });
            } catch {
              // Overlay data can land while the chart is remounting.
            }
          }
        }
      } catch {
        // The chart can be removed between the ticker switch and this callback.
      }
    });
    return () => {
      cancelled = true;
      clearOverlaySeries();
    };
  }, [
    ready,
    chartEpoch,
    indexed,
    dualAxis,
    groupMode,
    visibleOverlays,
    mainPoints,
    windowMinMs,
    windowMaxMs,
  ]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !ready) return;
    const dropLines = () => {
      for (const line of priceLinesRef.current) {
        try {
          series.removePriceLine?.(line);
        } catch {
          // Remount can drop the series first.
        }
      }
      priceLinesRef.current = [];
    };
    dropLines();
    if (!eventWindow || !Number.isFinite(eventWindow.startMs)) return dropLines;
    const prices = eventWindowPrices(selected.bars, eventWindow.startMs, eventWindow.endMs);
    const toPlotted = (price: number | null): number | null => {
      if (price === null) return null;
      if (!indexed) return price;
      const start = closeAtOrBefore(selected.bars, windowMinMs) ?? selected.bars[0]?.close ?? null;
      if (start === null || start === 0) return null;
      return (price / start - 1) * 100;
    };
    const addLine = (price: number | null, title: string, colour: string) => {
      const plotted = toPlotted(price);
      if (plotted === null || !series.createPriceLine) return;
      priceLinesRef.current.push(
        series.createPriceLine({
          price: plotted,
          color: colour,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title,
        })
      );
    };
    addLine(prices.startPrice, 'Start', '#93C5FD');
    addLine(prices.endPrice, 'End', '#F3F6FA');
    return dropLines;
  }, [ready, chartEpoch, eventWindow, selected.bars, indexed, windowMinMs]);

  const applySeriesMarkers = () => {
    const markersApi = markersRef.current;
    if (!markersApi) return;
    try {
      markersApi.setMarkers(markerPayloadRef.current);
    } catch {
      return;
    }
    const canvas = canvasRef.current?.parentElement;
    if (canvas) canvas.dataset.seriesMarkers = String(markerPayloadRef.current.length);
  };

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;
    let cancelled = false;
    const drop = (ref: { current: LightweightSeriesApi | null }) => {
      if (!ref.current) return;
      try {
        chart.removeSeries(ref.current);
      } catch {
        // The chart may already have dropped the series during a remount.
      }
      ref.current = null;
    };
    void loadLightweightCharts().then((lib) => {
      if (cancelled || chartRef.current !== chart) return;
      drop(smaSeriesRef);
      drop(sma50SeriesRef);
      drop(emaSeriesRef);
      const addLine = (
        points: readonly { tsMs: number; value: number }[],
        color: string,
        title: string,
        ref: { current: LightweightSeriesApi | null }
      ) => {
        if (points.length === 0) return;
        const line = chart.addSeries(lib.LineSeries, {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          title,
        });
        line.setData(points.map((point) => ({ time: toUnix(point.tsMs), value: point.value })));
        ref.current = line;
      };
      addLine(plottedSma50Points, SMA_50_LINE, 'SMA 50', sma50SeriesRef);
      addLine(plottedEmaPoints, EMA_LINE, 'EMA 20', emaSeriesRef);
      addLine(plottedSmaPoints, SMA_LINE, 'SMA 200', smaSeriesRef);
      // Adding or removing an indicator series drops the catalyst dots unless they are set again.
      applySeriesMarkers();
    });
    return () => {
      cancelled = true;
    };
  }, [ready, chartEpoch, plottedSmaPoints, plottedSma50Points, plottedEmaPoints]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;
    let cancelled = false;
    void loadLightweightCharts().then((lib) => {
      if (cancelled || chartRef.current !== chart) return;
      if (volumeSeriesRef.current) {
        try {
          chart.removeSeries(volumeSeriesRef.current);
        } catch {
          // Remount can drop the histogram first.
        }
        volumeSeriesRef.current = null;
      }
      if (volumePoints.length === 0) {
        applySeriesMarkers();
        return;
      }
      const histogram = chart.addSeries(
        lib.HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          priceScaleId: 'volume',
          lastValueVisible: false,
          priceLineVisible: false,
          title: 'Volume',
        },
        1
      );
      const closes = new Map(selected.bars.map((bar) => [bar.tsMs, bar.close]));
      histogram.setData(
        volumePoints.map((point, index) => {
          const prev = index > 0 ? closes.get(volumePoints[index - 1]!.tsMs) : undefined;
          const close = closes.get(point.tsMs);
          const up = prev === undefined || close === undefined || close >= prev;
          return {
            time: toUnix(point.tsMs),
            value: point.value,
            color: up ? VOLUME_UP : VOLUME_DOWN,
          };
        })
      );
      volumeSeriesRef.current = histogram;
      try {
        chart.panes?.()?.[1]?.setHeight?.(72);
      } catch {
        // Older chart builds still show the pane at the default stretch.
      }
      applySeriesMarkers();
    });
    return () => {
      cancelled = true;
    };
  }, [ready, chartEpoch, volumePoints, selected.bars]);

  useEffect(() => {
    if (!ready) return;
    markerPayloadRef.current = graphics.markers.map((marker) => {
      const snapped = snapMarkerTimeMs(marker.timeMs, barTimes);
      const timeMs =
        snapped !== null && Math.abs(snapped - marker.timeMs) <= 2 * HOUR_MS
          ? snapped
          : marker.timeMs;
      return {
        id: marker.eventId,
        time: toUnix(timeMs),
        position: 'aboveBar',
        shape: 'circle',
        color:
          marker.future
            ? 'rgba(0,0,0,0)'
            : marker.eventId === selectedEventId
              ? CHROME_PALETTE.ink
              : linkedCauseIds?.has(marker.eventId)
                ? CAUSE_MARKER
                : MARKER,
        // Short text only, and only on the selected marker, so labels cannot overlap.
        // The selected short label is drawn in HTML so it can stay inside a narrow plot.
        text: '',
      };
    });
    applySeriesMarkers();
  }, [ready, chartEpoch, graphics.markers, barTimes, selectedEventId, linkedCauseIds]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !ready) return;

    const place = () => {
      const scale = chart.timeScale();
      const series = seriesRef.current;
      const width = canvasRef.current?.clientWidth ?? 0;
      const height = canvasRef.current?.clientHeight ?? 280;
      const markers: PlacedMarker[] = [];
      for (const marker of graphics.markers) {
        const snapped = snapMarkerTimeMs(marker.timeMs, barTimes);
        const timeMs =
          snapped !== null && Math.abs(snapped - marker.timeMs) <= 2 * HOUR_MS
            ? snapped
            : marker.timeMs;
        const x = scale.timeToCoordinate(toUnix(timeMs));
        if (x === null || !markerIsOnPlot(x, width)) continue;
        const bar = selected.bars.find((item) => item.tsMs === timeMs);
        const lastBar = selected.bars[selected.bars.length - 1];
        const price =
          bar?.close ??
          (lastBar && marker.timeMs > lastBar.tsMs ? lastBar.close : undefined);
        const y = price !== undefined && series ? (series.priceToCoordinate(price) ?? 28) : 28;
        const event = events.find((item) => item.id === marker.eventId);
        markers.push({
          eventId: marker.eventId,
          label: marker.label,
          ariaLabel: event ? eventChartAriaLabel(event, nowMs) : marker.label,
          x,
          y: clampMarkerY(y - 14, height),
          future: marker.future,
          expected: marker.expected,
          timeMs: marker.timeMs,
        });
      }
      const todayCoord = scale.timeToCoordinate(toUnix(nowMs));
      setTodayX(todayCoord !== null && markerIsOnPlot(todayCoord, width) ? todayCoord : null);
      const startCoord =
        eventWindow && Number.isFinite(eventWindow.startMs)
          ? scale.timeToCoordinate(toUnix(eventWindow.startMs))
          : null;
      const endCoord =
        eventWindow?.endMs != null && Number.isFinite(eventWindow.endMs)
          ? scale.timeToCoordinate(toUnix(eventWindow.endMs))
          : null;
      setWindowMarks({
        startX: startCoord !== null && markerIsOnPlot(startCoord, width) ? startCoord : null,
        endX: endCoord !== null && markerIsOnPlot(endCoord, width) ? endCoord : null,
      });
      const bands: PlacedBand[] = [];
      for (const band of graphics.bands) {
        const left = scale.timeToCoordinate(toUnix(band.startMs));
        const right = scale.timeToCoordinate(toUnix(band.endMs));
        if (left === null || right === null) continue;
        const x0 = Math.max(0, Math.min(left, right));
        const x1 = Math.min(width, Math.max(left, right));
        if (x1 - x0 < 2) continue;
        bands.push({ eventId: band.eventId, label: band.label, left: x0, width: x1 - x0 });
      }
      setPlaced({ markers, bands });
      setPlotSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };

    const onRange = () => {
      const range = chart.timeScale().getVisibleRange();
      const bounds = windowRef.current;
      const windowSpan = Math.max(HOUR_MS, bounds.maxMs - bounds.minMs);
      const rangeSpan = range ? (Number(range.to) - Number(range.from)) * 1000 : 0;
      // A remount, overlay, or carry-forward series can snap the range to the last hour.
      const rangeFromMs = range ? Number(range.from) * 1000 : bounds.minMs;
      const rangeToMs = range ? Number(range.to) * 1000 : bounds.maxMs;
      const drifted =
        Math.abs(rangeFromMs - bounds.minMs) > 5_000 || Math.abs(rangeToMs - bounds.maxMs) > 5_000;
      if (!userAdjustedRef.current) {
        if ((!range || rangeSpan < windowSpan * 0.5 || drifted) && !fittingWindowRef.current) {
          fittingWindowRef.current = true;
          try {
            chart.timeScale().setVisibleRange({
              from: toUnix(bounds.minMs),
              to: toUnix(bounds.maxMs),
            });
          } catch {
            // The chart can be removed while the range callback is running.
          } finally {
            fittingWindowRef.current = false;
          }
        }
        rememberVisible(bounds.minMs, bounds.maxMs);
        place();
        return;
      }
      if (range) {
        rememberVisible(Number(range.from) * 1000, Number(range.to) * 1000);
      } else {
        rememberVisible(bounds.minMs, bounds.maxMs);
      }
      place();
    };
    const onClick = (param: { hoveredObjectId?: string | number; time?: number; point?: { x: number } }) => {
      const objectId = param.hoveredObjectId;
      if (groupMode) {
        // A marker under the pointer still has to read the series. Selecting
        // that event would leave the group and drop the readout on a phone.
        if (typeof param.time === 'number') {
          showGroupTapReadout(param.time * 1000);
          return;
        }
        if (typeof objectId === 'string') {
          const marked = events.find((event) => event.id === objectId);
          if (marked) showGroupTapReadout(marked.timestampMs);
        }
        return;
      }
      if (typeof objectId === 'string' && events.some((event) => event.id === objectId)) {
        onSelectRef.current(objectId);
        return;
      }
      if (typeof param.time !== 'number') return;
      const timeMs = param.time * 1000;
      let nearest: { id: string; gap: number } | null = null;
      for (const marker of graphics.markers) {
        const gap = Math.abs(marker.timeMs - timeMs);
        if (!nearest || gap < nearest.gap) nearest = { id: marker.eventId, gap };
      }
      if (nearest && nearest.gap <= 12 * HOUR_MS) onSelectRef.current(nearest.id);
    };
    const onMove = (param: { time?: number; point?: { x: number } }) => {
      if (typeof param.time !== 'number' || !param.point) {
        setTooltip(null);
        return;
      }
      const timeMs = param.time * 1000;
      let nearest: { label: string; gap: number; expected: boolean } | null = null;
      for (const marker of graphics.markers) {
        const gap = Math.abs(marker.timeMs - timeMs);
        if (!nearest || gap < nearest.gap) {
          nearest = { label: marker.label, gap, expected: marker.expected };
        }
      }
      if (!nearest || nearest.gap > 6 * HOUR_MS) {
        setTooltip(null);
        return;
      }
      setTooltip({
        label: nearest.label,
        time: formatEasternClock(timeMs),
        x: param.point.x,
        expected: nearest.expected,
      });
    };

    chart.subscribeClick(onClick);
    chart.subscribeCrosshairMove(onMove);
    chart.timeScale().subscribeVisibleTimeRangeChange(onRange);
    place();
    return () => {
      chart.unsubscribeClick(onClick);
      chart.unsubscribeCrosshairMove(onMove);
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onRange);
    };
  }, [
    ready,
    chartEpoch,
    graphics,
    barTimes,
    events,
    selected.bars,
    nowMs,
    eventWindow,
    groupMode,
    visibleOverlays,
    indexed,
    ticker,
    windowMinMs,
  ]);

  const shiftRange = (fraction: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    userAdjustedRef.current = true;
    const span = Math.max(HOUR_MS, visible.maxMs - visible.minMs);
    const next = {
      from: toUnix(visible.minMs + span * fraction),
      to: toUnix(visible.maxMs + span * fraction),
    };
    chart.timeScale().setVisibleRange(next);
  };

  const zoomRange = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    userAdjustedRef.current = true;
    const span = Math.max(HOUR_MS, visible.maxMs - visible.minMs);
    const centre = (visible.minMs + visible.maxMs) / 2;
    const half = (span * factor) / 2;
    chart.timeScale().setVisibleRange({ from: toUnix(centre - half), to: toUnix(centre + half) });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      shiftRange(-0.2);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      shiftRange(0.2);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomRange(0.7);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomRange(1.4);
    } else if (event.key === 'Home') {
      event.preventDefault();
      userAdjustedRef.current = false;
      chartRef.current?.timeScale().setVisibleRange({
        from: toUnix(windowMinMs),
        to: toUnix(windowMaxMs),
      });
    }
  };

  const lastResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === lastResetSignalRef.current) return;
    lastResetSignalRef.current = resetSignal;
    userAdjustedRef.current = false;
    setVisible({ minMs: windowMinMs, maxMs: windowMaxMs });
    try {
      chartRef.current?.timeScale().setVisibleRange({
        from: toUnix(windowMinMs),
        to: toUnix(windowMaxMs),
      });
    } catch {
      // Chart may not be mounted yet.
    }
  }, [resetSignal, windowMinMs, windowMaxMs]);

  const zone = zoneLabelForRange(visible.minMs, visible.maxMs);
  const rangeLabel = `${formatEtDay(visible.minMs)} – ${formatEtDay(visible.maxMs)} ${zone}`;
  const ariaLabel = chartAriaLabel(ticker, rangeLabel, indexed);

  return (
    <div ref={hostRef} id="price-chart" className="bg-surface" data-testid="price-chart">
      <div className="flex items-center justify-between gap-3 px-4 pt-2 text-[11px] text-muted">
        <p id={labelId} className="font-mono tabular-nums">
          <span data-testid="price-chart-range">{rangeLabel}</span>
          <span className="mx-1.5 text-muted" aria-hidden="true">
            ·
          </span>
          <span data-testid="price-chart-interval">{selected.interval}</span>
          <span className="mx-1.5 text-muted" aria-hidden="true">
            ·
          </span>
          <span className="tabular-nums" data-testid="price-chart-bar-count">
            {showLoading ? 'Loading…' : `${selected.bars.length} bars`}
          </span>
          <span className="mx-1.5 text-muted" aria-hidden="true">
            ·
          </span>
          <span className="tabular-nums" data-testid="price-chart-ticker">
            {ticker}
          </span>
          {indexed ? <span> · % change from window start</span> : null}
          {dualAxis ? <span> · left and right price axes</span> : null}
        </p>
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 font-medium text-link underline-offset-2 hover:underline"
        >
          Charting by TradingView
        </a>
      </div>

      <div
        className={`relative mx-2 mt-1 ${
          volumePoints.length > 0
            ? 'h-[40vh] min-h-[340px] sm:h-[390px] lg:h-[430px]'
            : 'h-[40vh] min-h-[280px] sm:h-[320px] lg:h-[360px]'
        }`}
        data-min-ms={Math.round(visible.minMs)}
        data-max-ms={Math.round(visible.maxMs)}
        data-interval={selected.interval}
        data-bar-count={selected.bars.length}
        data-load-state={loadState}
        data-indexed={indexed ? 'true' : 'false'}
        data-index-mode={indexed ? 'percent' : dualAxis ? 'dual' : 'price'}
        data-scale-mode={scaleMode}
        data-series-count={String(seriesCount)}
        data-group-tickers={groupMode ? plottedGroupTickers.join(',') : ''}
        data-series-colours={
          groupMode
            ? [
                ...(hiddenTickers.has(ticker) ? [] : [`${ticker}:${seriesColour(ticker)}`]),
                ...visibleOverlays.map((overlay) => `${overlay.ticker}:${overlayColour(overlay.ticker)}`),
              ].join(',')
            : ''
        }
        data-overlay={plottedOverlays[0]?.ticker ?? ''}
        data-main-pct={mainPercent.length > 0 ? String(mainPercent[mainPercent.length - 1]!.value) : ''}
        data-overlay-pct={overlayPercent.length > 0 ? String(overlayPercent[overlayPercent.length - 1]!.value) : ''}
        data-main-pct-open={mainPercent.length > 0 ? String(mainPercent[0]!.value) : ''}
        data-overlay-pct-open={overlayPercent.length > 0 ? String(overlayPercent[0]!.value) : ''}
        data-main-span={
          mainPercent.length > 1
            ? String(Math.max(...mainPercent.map((point) => point.value)) - Math.min(...mainPercent.map((point) => point.value)))
            : ''
        }
        data-overlay-span={
          overlayPercent.length > 1
            ? String(
                Math.max(...overlayPercent.map((point) => point.value)) -
                  Math.min(...overlayPercent.map((point) => point.value))
              )
            : ''
        }
        data-ticker={ticker}
        data-sma={plottedSmaPoints.length > 0 ? '200' : 'off'}
        data-sma50={plottedSma50Points.length > 0 ? '50' : 'off'}
        data-ema20={plottedEmaPoints.length > 0 ? '20' : 'off'}
        data-volume={volumePoints.length > 0 ? 'on' : 'off'}
        data-series-markers={graphics.markers.length}
        data-daily-bars={daily?.length ?? 0}
        data-testid="price-chart-canvas"
        onPointerDown={() => {
          tapPointRef.current = null;
        }}
        onPointerUp={(event) => {
          tapPointRef.current = { x: event.clientX, y: event.clientY };
        }}
      >
        <div
          ref={canvasRef}
          tabIndex={0}
          role="application"
          aria-labelledby={labelId}
          aria-label={ariaLabel}
          onKeyDown={onKeyDown}
          onDoubleClick={() => onResetView?.()}
          onPointerUp={(event) => {
            if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
            const now = Date.now();
            if (now - lastPlotTapRef.current < 320) {
              lastPlotTapRef.current = 0;
              onResetView?.();
              return;
            }
            lastPlotTapRef.current = now;
          }}
          onPointerMove={(event) => {
            if (event.buttons !== 0) userAdjustedRef.current = true;
          }}
          onWheel={() => {
            userAdjustedRef.current = true;
          }}
          onTouchMove={() => {
            userAdjustedRef.current = true;
          }}
          className="h-full w-full touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
        />
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {eventWindow?.endMs != null &&
          windowMarks.startX !== null &&
          windowMarks.endX !== null &&
          Math.abs(windowMarks.endX - windowMarks.startX) >= 2 ? (
            <div
              data-testid="price-chart-event-window"
              className="absolute top-0 bottom-8"
              style={{
                left: Math.min(windowMarks.startX, windowMarks.endX),
                width: Math.abs(windowMarks.endX - windowMarks.startX),
                backgroundColor: 'rgba(147, 197, 253, 0.12)',
              }}
            />
          ) : null}
          {windowMarks.startX !== null ? (
            <div
              data-testid="price-chart-window-start"
              className="absolute top-0 bottom-8 w-px bg-link"
              style={{ left: windowMarks.startX }}
            />
          ) : null}
          {windowMarks.endX !== null ? (
            <div
              data-testid="price-chart-window-end"
              className="absolute top-0 bottom-8 w-px bg-ink"
              style={{ left: windowMarks.endX }}
            />
          ) : null}
          {placed.bands.map((band) => (
            <div
              key={band.eventId}
              data-testid="price-chart-band"
              data-event-id={band.eventId}
              title={band.label}
              className="absolute top-0 bottom-8"
              style={{ left: band.left, width: band.width, backgroundColor: BAND_FILL }}
            />
          ))}
          {todayX !== null ? (
            <div
              data-testid="price-chart-today-line"
              className="absolute top-0 bottom-8 w-px bg-muted"
              style={{ left: todayX }}
            >
              <span className="absolute left-1 top-1 text-[10px] font-medium text-muted">Today</span>
            </div>
          ) : null}
          {placed.markers.map((marker) => {
            const selected = marker.eventId === selectedEventId;
            const cause = linkedCauseIds?.has(marker.eventId) === true;
            const colour = selected ? CHROME_PALETTE.ink : cause ? CAUSE_MARKER : marker.future ? FUTURE_MARKER : MARKER;
            return (
              <span
                key={`dot-${marker.eventId}`}
                data-testid={marker.future ? 'price-chart-future-dot' : 'price-chart-dot'}
                data-event-id={marker.eventId}
                data-expected={marker.expected ? 'true' : 'false'}
                className={`absolute rounded-full ${flashEventId === marker.eventId ? 'story-flash' : ''}`}
                style={{
                  left: marker.x - 5,
                  top: marker.y - 5,
                  width: 10,
                  height: 10,
                  backgroundColor: marker.future ? 'transparent' : colour,
                  border: marker.future ? `2px ${marker.expected ? 'dashed' : 'solid'} ${colour}` : 'none',
                }}
              />
            );
          })}
        </div>
        {(() => {
          const plotWidth = canvasRef.current?.clientWidth ?? 320;
          const plotHeight = canvasRef.current?.clientHeight ?? 280;
          const clusters = clusterChartMarkers(
            placed.markers.map((marker) => ({ ...marker, id: marker.eventId })),
            plotWidth,
            plotHeight
          );
          const singles = clusters.filter((cluster) => cluster.members.length === 1);
          const groups = clusters.filter((cluster) => cluster.members.length > 1);
          const singleHits = markerHitBoxes(
            singles.map((cluster) => cluster.members[0]!),
            plotWidth,
            plotHeight
          );
          const markerTimeMs = (id: string): number | null => {
            const single = placed.markers.find((marker) => marker.eventId === id);
            if (single) return single.timeMs;
            const cluster = groups.find((item) => item.id === id);
            return cluster?.members[0]?.timeMs ?? null;
          };
          const resolveTap = (
            event: React.MouseEvent<HTMLButtonElement>,
            fallbackId: string,
            openCluster: string | null
          ) => {
            if (event.detail === 0) {
              const timeMs = markerTimeMs(openCluster ?? fallbackId);
              if (timeMs != null) showGroupTapReadout(timeMs);
              if (!openCluster && storyFlags.some((flag) => flag.eventId === fallbackId)) {
                rememberStoryReturn(fallbackId, null);
                setOpenStoryId(fallbackId);
              }
              if (groupMode) return;
              if (openCluster) setOpenClusterId(openCluster);
              else onSelectEvent(fallbackId);
              return;
            }
            // Marker x/y are plot coordinates. Always measure against the chart
            // host, not a cluster wrapper whose box can collapse around absolute children.
            const host =
              event.currentTarget.closest('[data-testid="price-chart-canvas"]') ??
              canvasRef.current?.parentElement ??
              null;
            if (!host) {
              if (groupMode) {
                const timeMs = markerTimeMs(openCluster ?? fallbackId);
                if (timeMs != null) showGroupTapReadout(timeMs);
                return;
              }
              if (openCluster) setOpenClusterId(openCluster);
              else onSelectEvent(fallbackId);
              return;
            }
            const rect = host.getBoundingClientRect();
            const tap = markerTapPoint(
              tapPointRef.current?.x ?? null,
              tapPointRef.current?.y ?? null,
              event.clientX,
              event.clientY
            );
            tapPointRef.current = null;
            const targets = [
              ...singles.map((cluster) => ({
                id: cluster.members[0]!.eventId,
                x: cluster.members[0]!.x,
                y: cluster.members[0]!.y,
              })),
              ...groups.map((cluster) => ({ id: cluster.id, x: cluster.x, y: cluster.y })),
            ];
            const nearest = nearestMarkerId(tap.x - rect.left, tap.y - rect.top, targets);
            const tappedId = nearest ?? fallbackId;
            const timeMs = markerTimeMs(tappedId);
            // Marker hit boxes sit on the plotted line. A phone tap there still
            // has to read each series, including when the tap opens a cluster.
            if (timeMs != null) showGroupTapReadout(timeMs);
            const storyId = nearest && !groups.some((cluster) => cluster.id === nearest) ? nearest : fallbackId;
            if (storyFlags.some((flag) => flag.eventId === storyId)) {
              rememberStoryReturn(storyId, null);
              setOpenStoryId(storyId);
            }
            if (groupMode) return;
            if (nearest && groups.some((cluster) => cluster.id === nearest)) {
              setOpenClusterId(nearest);
              return;
            }
            setOpenClusterId(null);
            onSelectEvent(nearest ?? fallbackId);
          };
          return (
            <>
              {singleHits.map((hit, index) => {
                const marker = singles[index]!.members[0]!;
                return (
                  <button
                    key={marker.eventId}
                    type="button"
                    data-testid="price-chart-marker"
                    data-event-id={marker.eventId}
                    data-marker-x={marker.x}
                    data-marker-y={marker.y}
                    data-future={marker.future ? 'true' : 'false'}
                    data-expected={marker.expected ? 'true' : 'false'}
                    aria-label={marker.ariaLabel}
                    aria-pressed={marker.eventId === selectedEventId}
                    onClick={(event) => resolveTap(event, marker.eventId, null)}
                    className="absolute z-10 scroll-mt-36 rounded-full"
                    style={{ left: hit.left, top: hit.top, width: hit.size, height: hit.size }}
                  >
                    <span className="sr-only">{marker.ariaLabel}</span>
                  </button>
                );
              })}
              {groups.map((cluster) => {
                const hit = markerHitBox(cluster.x, cluster.y, plotWidth, plotHeight, MARKER_HIT_PX);
                const open = openClusterId === cluster.id;
                const listWidth = Math.min(220, Math.max(140, plotWidth - 16));
                const listLeft = Math.max(8, Math.min(cluster.x - listWidth / 2, plotWidth - listWidth - 8));
                const listTop = cluster.y > plotHeight / 2 ? Math.max(8, cluster.y - 12 - cluster.members.length * 44) : cluster.y + 18;
                return (
                  <React.Fragment key={cluster.id}>
                    <button
                      type="button"
                      data-testid="price-chart-cluster"
                      data-cluster-id={cluster.id}
                      data-cluster-count={cluster.members.length}
                      data-marker-x={cluster.x}
                      data-marker-y={cluster.y}
                      aria-label={`${cluster.members.length} events`}
                      aria-expanded={open}
                      aria-haspopup="dialog"
                      onClick={(event) => resolveTap(event, cluster.members[0]!.eventId, cluster.id)}
                      className="absolute z-40 flex items-center justify-center rounded-full border border-brand-border bg-raised text-[10px] font-semibold tabular-nums text-ink"
                      style={{
                        left: cluster.x - 11,
                        top: cluster.y - 11,
                        width: 22,
                        height: 22,
                      }}
                    >
                      {cluster.members.length}
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-hidden="true"
                      className="absolute z-10"
                      style={{ left: hit.left, top: hit.top, width: hit.size, height: hit.size }}
                      onClick={(event) => resolveTap(event, cluster.members[0]!.eventId, cluster.id)}
                    />
                    {open ? (
                      <div
                        role="dialog"
                        aria-label="Events at this time"
                        data-testid="price-chart-cluster-list"
                        className="absolute z-30 max-h-52 overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-sm"
                        style={{ left: listLeft, top: listTop, width: listWidth }}
                      >
                        {cluster.members.map((member) => (
                          <button
                            key={member.eventId}
                            type="button"
                            data-testid="price-chart-cluster-option"
                            data-event-id={member.eventId}
                            className="flex min-h-11 w-full flex-col items-start rounded px-2 py-1 text-left text-[11px] text-ink hover:bg-raised"
                            onClick={() => {
                              setOpenClusterId(null);
                              if (groupMode) {
                                showGroupTapReadout(member.timeMs);
                                return;
                              }
                              onSelectEvent(member.eventId);
                            }}
                          >
                            <span className="font-mono tabular-nums text-muted">
                              {formatEasternClock(member.timeMs)}
                            </span>
                            <span className="leading-snug">
                              {member.label}
                              {member.expected ? ' · Expected' : ''}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </React.Fragment>
                );
              })}
            </>
          );
        })()}
        {storyFlags.length > 0
          ? (() => {
              const plotWidth = canvasRef.current?.clientWidth || plotSize.width || 320;
              const plotHeight = canvasRef.current?.clientHeight || plotSize.height || 280;
              const flagMarkers = placed.markers.flatMap((marker) => {
                const flag = storyFlags.find((item) => item.eventId === marker.eventId);
                return flag ? [{ flag, marker }] : [];
              });
              const markerClusters = clusterChartMarkers(
                placed.markers.map((marker) => ({ ...marker, id: marker.eventId })),
                plotWidth,
                plotHeight
              );
              const occupied = markerClusters.flatMap((cluster) => {
                const hit = markerHitBox(cluster.x, cluster.y, plotWidth, plotHeight, MARKER_HIT_PX);
                const boxes = [{ left: hit.left, top: hit.top, width: hit.size, height: hit.size }];
                if (cluster.members.length > 1) {
                  boxes.push({
                    left: Math.max(0, cluster.x - 11),
                    top: Math.max(0, cluster.y - 11),
                    width: 22,
                    height: 22,
                  });
                }
                return boxes;
              });
              const flagBoxes = placeStoryFlags({
                flags: flagMarkers.map(({ flag, marker }) => ({ eventId: flag.eventId, x: marker.x })),
                occupied,
                width: plotWidth,
                height: plotHeight,
              });
              const openStoryFlag = (eventId: string, timeMs: number) => {
                const flag = storyFlags.find((item) => item.eventId === eventId) ?? null;
                openedStoryRef.current = flag;
                rememberStoryReturn(eventId, openStoryClusterId);
                setOpenStoryClusterId(null);
                setOpenStoryId(eventId);
                (onStoryFlagSelect ?? onSelectEvent)(eventId);
                if (groupMode) showGroupTapReadout(timeMs);
              };
              return (
                <>
                  {flagMarkers.map(({ flag, marker }) => (
                    <span
                      key={`story-line-${flag.eventId}`}
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-0 bottom-8 z-10 border-l border-dashed ${
                        flashEventId === flag.eventId ? 'story-flash' : ''
                      }`}
                      style={{ left: marker.x, borderColor: flag.colour }}
                    />
                  ))}
                  {flagBoxes.map((box) => {
                    if (box.kind === 'flag') {
                      const item = flagMarkers.find(({ flag }) => flag.eventId === box.eventIds[0]);
                      if (!item) return null;
                      const { flag, marker } = item;
                      return (
                        <button
                          key={`story-flag-${flag.eventId}`}
                          type="button"
                          data-testid="price-chart-story-flag"
                          data-event-id={flag.eventId}
                          data-story-number={flag.number}
                          data-story-class={flag.classKey}
                          aria-label={`${flag.number}. ${storyFlagPhrase(flag.label)}${flag.expected ? ', Expected' : ''}. ${flag.classLabel}`}
                          onClick={() => openStoryFlag(flag.eventId, marker.timeMs)}
                          className={`pointer-events-auto absolute z-30 flex h-11 w-11 items-start justify-center ${
                            flashEventId === flag.eventId ? 'story-flash' : ''
                          }`}
                          style={{ left: box.left, top: box.top }}
                        >
                          <span
                            className="rounded px-1 text-[10px] font-semibold tabular-nums"
                            style={{ color: flag.colour }}
                          >
                            {flag.number}
                          </span>
                        </button>
                      );
                    }
                    const members = box.eventIds.flatMap((eventId) => {
                      const item = flagMarkers.find(({ flag }) => flag.eventId === eventId);
                      return item ? [item] : [];
                    });
                    const open = openStoryClusterId === box.id;
                    const listWidth = Math.min(220, Math.max(140, plotWidth - 16));
                    const listLeft = Math.max(8, Math.min(box.left, plotWidth - listWidth - 8));
                    const listTop = Math.min(box.top + box.height + 4, Math.max(8, plotHeight - 52));
                    return (
                      <React.Fragment key={box.id}>
                        <button
                          type="button"
                          data-testid="price-chart-story-flag-cluster"
                          data-flag-count={members.length}
                          data-story-cluster-id={box.id}
                          data-story-event-ids={box.eventIds.join(' ')}
                          aria-label={`${members.length} story flags`}
                          aria-expanded={open}
                          aria-haspopup="dialog"
                          onClick={() => {
                            chipReturnIdRef.current = box.id;
                            setOpenStoryClusterId(open ? null : box.id);
                          }}
                          className="pointer-events-auto absolute z-30 flex h-11 w-11 items-center justify-center rounded-md border border-brand-border bg-raised text-[11px] font-semibold tabular-nums text-ink"
                          style={{ left: box.left, top: box.top }}
                        >
                          +{members.length}
                        </button>
                        {open ? (
                          <div
                            role="dialog"
                            aria-label="Story flags at this time"
                            data-testid="price-chart-story-flag-list"
                            className="absolute z-40 max-h-52 overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-sm"
                            style={{ left: listLeft, top: listTop, width: listWidth }}
                          >
                            {members.map(({ flag, marker }) => (
                              <button
                                key={flag.eventId}
                                type="button"
                                data-testid="price-chart-story-flag"
                                data-event-id={flag.eventId}
                                data-story-number={flag.number}
                                data-story-class={flag.classKey}
                                aria-label={`${flag.number}. ${storyFlagPhrase(flag.label)}${flag.expected ? ', Expected' : ''}. ${flag.classLabel}`}
                                className="flex min-h-11 w-full items-start rounded px-2 py-1 text-left text-[11px] text-ink"
                                onClick={() => openStoryFlag(flag.eventId, marker.timeMs)}
                              >
                                <span className="mr-1 font-semibold tabular-nums" style={{ color: flag.colour }}>
                                  {flag.number}
                                </span>
                                {storyFlagPhrase(flag.label)}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </React.Fragment>
                    );
                  })}
                </>
              );
            })()
          : null}
        {storyFlags.length > 0
          ? placeStoryCallouts({
              flags: placed.markers.flatMap((marker) => {
                const flag = storyFlags.find((item) => item.eventId === marker.eventId);
                return flag ? [{ eventId: flag.eventId, x: marker.x, y: marker.y }] : [];
              }),
              width: plotSize.width,
              height: plotSize.height,
            }).map((callout) => {
              const flag = storyFlags.find((item) => item.eventId === callout.eventId);
              if (!flag) return null;
              return (
                <button
                  key={`story-callout-${flag.eventId}`}
                  type="button"
                  data-testid="price-chart-story-callout"
                  data-event-id={flag.eventId}
                  onClick={() => {
                    openedStoryRef.current = flag;
                    rememberStoryReturn(flag.eventId, null);
                    setOpenStoryId(flag.eventId);
                    onSelectEvent(flag.eventId);
                    if (groupMode) {
                      const marker = placed.markers.find((item) => item.eventId === flag.eventId);
                      if (marker) showGroupTapReadout(marker.timeMs);
                    }
                  }}
                  className={`pointer-events-none absolute z-20 rounded-md border border-line bg-surface/95 px-1.5 py-1 text-left text-[10px] leading-tight text-ink ${
                    flashEventId === flag.eventId ? 'story-flash' : ''
                  }`}
                  style={{
                    left: callout.left,
                    top: callout.top,
                    width: callout.width,
                    height: callout.height,
                  }}
                >
                  <span className="font-semibold tabular-nums" style={{ color: flag.colour }}>
                    {flag.number}
                  </span>{' '}
                  {storyFlagPhrase(flag.label)}
                </button>
              );
            })
          : null}
        {storyFlags.length === 0
          ? placed.markers
          .filter((marker) => marker.eventId === selectedEventId)
          .map((marker) => {
            const width = canvasRef.current?.clientWidth ?? 320;
            const labelWidth = Math.min(200, Math.max(96, width - 16));
            const left = Math.max(8, Math.min(marker.x - labelWidth / 2, width - labelWidth - 8));
            const top = marker.y > 36 ? marker.y - 34 : marker.y + 16;
            return (
              <div
                key={`label-${marker.eventId}`}
                data-testid="price-chart-marker-label"
                className="pointer-events-none absolute z-10 rounded bg-surface/90 px-1 text-center text-[10px] leading-tight text-ink"
                style={{ left, top, width: labelWidth }}
              >
                {marker.expected ? (
                  <span className="mb-0.5 flex justify-center">
                    <ExpectedBadge />
                  </span>
                ) : null}
                {marker.label}
              </div>
            );
          })
          : null}
        {showLoading ? (
          <div
            role="status"
            data-testid="price-chart-loading"
            className="absolute inset-0 z-20 flex items-center justify-center bg-surface/90 px-4 text-center text-sm text-muted"
          >
            Loading {ticker} prices…
          </div>
        ) : null}
        {showEmpty ? (
          <div
            role="status"
            data-testid="price-chart-empty"
            className="absolute inset-0 z-20 flex items-center justify-center bg-surface/90 px-4 text-center text-sm text-muted"
          >
            No price data for {ticker} in this window.
          </div>
        ) : null}
        {tooltip ? (
          <div
            role="status"
            data-testid="price-chart-tooltip"
            className="pointer-events-none absolute top-2 z-20 max-w-[220px] rounded-md border border-line bg-raised px-2 py-1 text-[11px] text-ink shadow-sm"
            style={{ left: Math.max(8, Math.min(tooltip.x, (canvasRef.current?.clientWidth ?? 240) - 180)) }}
          >
            {tooltip.expected ? (
              <p className="mb-0.5">
                <ExpectedBadge />
              </p>
            ) : null}
            <p className="font-medium leading-snug">{tooltip.label}</p>
            <p className="font-mono tabular-nums text-muted">{tooltip.time}</p>
          </div>
        ) : null}
      </div>

      {groupMode ? (
        <div
          className="flex flex-wrap gap-2 px-4 pt-2"
          data-testid="price-chart-legend"
          role="group"
          aria-label="Chart series"
        >
          {plottedGroupTickers.map((itemTicker) => {
            const hidden = hiddenTickers.has(itemTicker);
            const pending = groupTickerPending(itemTicker);
            const empty = groupTickerEmpty(itemTicker);
            const colour = seriesColour(itemTicker);
            const label = itemTicker === DEFAULT_CHART_TICKER ? 'BTC' : itemTicker;
            return (
              <button
                key={itemTicker}
                type="button"
                aria-pressed={!hidden}
                data-testid={`price-chart-legend-${itemTicker}`}
                data-colour={colour}
                data-loading={pending ? 'true' : 'false'}
                data-empty={empty ? 'true' : 'false'}
                onClick={() => {
                  setHiddenTickers((prev) => {
                    const next = new Set(prev);
                    if (next.has(itemTicker)) next.delete(itemTicker);
                    else next.add(itemTicker);
                    return next;
                  });
                }}
                className={`inline-flex min-h-11 items-center gap-2 rounded-md border px-2 text-[11px] font-medium tabular-nums ${
                  hidden ? 'border-line bg-surface text-muted' : 'border-line bg-raised text-ink'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: colour }}
                />
                {pending ? `${label} · Loading` : empty ? `${label} · no data` : label}
              </button>
            );
          })}
        </div>
      ) : null}

      {storyFlags.length > 0 ? (
        <div
          className="flex flex-wrap gap-2 px-4 pt-2"
          data-testid="price-chart-story-legend"
          role="group"
          aria-label="Story flags"
        >
          {storyLegend(storyFlags).map((item) => (
            <button
              key={item.classKey}
              type="button"
              data-testid={`price-chart-story-class-${item.classKey}`}
              data-colour={item.colour}
              onClick={() => {
                const flag = storyFlags.find((entry) => entry.classKey === item.classKey);
                if (flag) {
                  openedStoryRef.current = flag;
                  rememberStoryReturn(flag.eventId, null);
                  setOpenStoryId(flag.eventId);
                }
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line bg-raised px-2 text-[11px] font-medium text-ink"
            >
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: item.colour }}
              />
              {item.classLabel}
            </button>
          ))}
        </div>
      ) : null}

      {(() => {
        const openStory =
          storyFlags.find((flag) => flag.eventId === openStoryId) ??
          (openedStoryRef.current?.eventId === openStoryId ? openedStoryRef.current : null);
        if (!openStory) return null;
        const reading = storyReadings[openStory.eventId];
        return (
          <div
            role="dialog"
            aria-label="Story flag"
            data-testid="price-chart-story"
            className="mx-4 mt-2 rounded-md border border-line bg-surface px-3 py-2 text-[12px] text-ink"
          >
            <p className="font-medium leading-snug">
              <span className="tabular-nums" style={{ color: openStory.colour }}>
                {openStory.number}
              </span>{' '}
              {storyFlagPhrase(openStory.label)}
            </p>
            <p className="mt-2 text-[11px] font-semibold text-ink">What happened</p>
            <p className="mt-0.5 leading-snug">{reading?.happened || openStory.label}</p>
            {reading?.why ? (
              <>
                <p className="mt-2 text-[11px] font-semibold text-ink">Why the price moved</p>
                <p className="mt-0.5 whitespace-pre-line leading-snug">{reading.why}</p>
              </>
            ) : null}
            {reading?.takeaway ? (
              <>
                <p className="mt-2 text-[11px] font-semibold text-ink">What it means</p>
                <p className="mt-0.5 leading-snug">{reading.takeaway}</p>
              </>
            ) : null}
            <details className="mt-2">
              <summary className="min-h-11 cursor-pointer text-[11px] font-medium text-ink">Details</summary>
              {openStory.expected ? (
                <p className="mt-1">
                  <ExpectedBadge />
                </p>
              ) : null}
              <p className="mt-1 text-muted">{openStory.classLabel}</p>
              <p className="mt-1 font-mono tabular-nums text-muted">{formatEasternClock(openStory.timeMs)}</p>
              <p className="mt-1 font-mono text-muted">{openStory.eventId}</p>
              {reading?.createdByName ? (
                <p className="mt-1 text-muted">Created by {reading.createdByName}</p>
              ) : null}
              {reading?.verifierName ? (
                <p className="mt-1 text-muted">
                  Checked by {reading.verifierName}
                  {reading.verifiedAtEt ? (
                    <>
                      {' · '}
                      <span className="tabular-nums">{reading.verifiedAtEt}</span>
                    </>
                  ) : null}
                </p>
              ) : null}
            </details>
            <button
              type="button"
              className="mt-2 min-h-11 rounded-md border border-line bg-raised px-3 text-[11px] text-ink"
              onClick={() => {
                closeOpenStory();
              }}
            >
              Close
            </button>
          </div>
        );
      })()}

      {tapReadout ? (
        <p
          className="px-4 pt-2 text-[11px] text-ink tabular-nums"
          data-testid="price-chart-tap-readout"
        >
          <span className="text-muted">{tapReadout.time}</span>
          {tapReadout.rows.map((row) => (
            <span key={row.ticker} className="ml-2">
              <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: row.colour }} />
              {row.ticker} {row.label}
            </span>
          ))}
        </p>
      ) : groupMode ? (
        <p className="px-4 pt-2 text-[11px] text-muted" data-testid="price-chart-tap-hint">
          Tap the chart to read each series at that time.
        </p>
      ) : null}

      {chartLineCaption({
        flags: storyFlags.length > 0,
        windowLines: Boolean(eventWindow && Number.isFinite(eventWindow.startMs)),
      }) ? (
        <p className="px-4 pt-2 text-[11px] text-muted" data-testid="price-chart-line-caption">
          {chartLineCaption({
            flags: storyFlags.length > 0,
            windowLines: Boolean(eventWindow && Number.isFinite(eventWindow.startMs)),
          })}
        </p>
      ) : null}

      {loadError ? (
        <p role="alert" className="px-4 py-2 text-xs text-muted">
          {loadError}
        </p>
      ) : null}

      <ul className="sr-only" data-testid="price-chart-fallback" aria-label="Events in the visible window">
        {graphics.markers.map((marker) => {
          const event = events.find((item) => item.id === marker.eventId);
          return (
            <li key={marker.eventId}>
              <button type="button" onClick={() => onSelectEvent(marker.eventId)}>
                {event
                  ? eventChartAriaLabel(event, nowMs)
                  : eventChartLabel({ id: marker.eventId, title: marker.label, timestampMs: marker.timeMs })}
                {event ? `, ${formatEasternClock(event.timestampMs)}` : ''}
              </button>
            </li>
          );
        })}
        {graphics.markers.length === 0 ? <li>No events in this window.</li> : null}
      </ul>
    </div>
  );
};
