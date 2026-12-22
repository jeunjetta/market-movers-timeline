/**
 * Apache ECharts 6 timeline spike (#39), opt-in with `?chart=v2`.
 *
 * Lazy-loaded from App.tsx so the default page never downloads ECharts. Only the
 * pieces used here are registered (tree-shaken `echarts/core` imports).
 *
 * - x axis plots ET wall-clock ms on a UTC time axis, so ticks land on New York
 *   midnights for every reader (see src/lib/et-ticks.ts)
 * - touch pinch / drag zoom via inside dataZoom, plus a slider and zoom buttons
 * - Group lanes (category groups) with span bars, labels that hide on overlap,
 *   progressive marker density as the window narrows
 * - selected-day markArea and a dashed "Today" markLine
 * - a visually-hidden DOM mirror of the visible markers for assistive tech and
 *   deterministic Playwright checks, and an inline docked detail card under the axis
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import * as echarts from 'echarts/core';
import { CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECElementEvent, EChartsCoreOption } from 'echarts/core';
import type {
  CustomSeriesRenderItemAPI,
  CustomSeriesRenderItemParams,
  CustomSeriesRenderItemReturn,
} from 'echarts';
import { severityRank, type MarketEventNode, type PricePoint } from '../types/market-graph';
import { formatBtcPrice, formatPct } from '../lib/graph-analytics';
import { moverLongText, moverShortText, moverTextCanExpand } from '../lib/mover-text';
import { showsExpectedBadge } from '../lib/v3-dataset-map';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpectedBadge } from './ExpectedBadge';
import {
  addEasternDays,
  easternDayStart,
  formatEtWallDate,
  formatEtWallFull,
  formatEtWallTick,
  toEtWallMs,
  zoneLabelForRange,
  fromEtWallMs,
} from '../lib/et-ticks';
import {
  CHART_V2_LANES,
  CHART_V2_PALETTE,
  buildGroupSpans,
  chartV2Renderer,
  clampWindow,
  defaultWindow,
  escapeHtml,
  laneForEvent,
  laneIndex,
  markerSize,
  markerSymbol,
  nearestMarkerId,
  pickVisibleMarkers,
  zoomWindow,
  type TimeWindow,
} from '../lib/chart-v2';

echarts.use([
  LineChart,
  ScatterChart,
  CustomChart,
  GridComponent,
  DataZoomComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
  LabelLayout,
  CanvasRenderer,
]);

// The SVG renderer is only for the renderer benchmark (&renderer=svg), so it loads on demand.
let svgReady: Promise<void> | null = null;
function ensureSvgRenderer(): Promise<void> {
  svgReady ??= import('./chart-v2-svg-renderer').then(() => undefined);
  return svgReady;
}

const SLATE_TEXT = '#C5D0DC';
const SLATE_LINE = '#8B9AAB';
const INK = '#F3F6FA';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface MarketTimelineV2SpikeProps {
  events: MarketEventNode[];
  prices: PricePoint[];
  selectedEventId: string | null;
  onSelectEvent: (id: string) => void;
}

interface MarkerPixel {
  x: number;
  y: number;
}

function laneOf(ev: MarketEventNode) {
  return CHART_V2_LANES[laneIndex(laneForEvent(ev))]!;
}

function isUpcoming(ev: MarketEventNode, nowMs: number): boolean {
  return ev.status !== 'occurred' || ev.timestampMs > nowMs;
}

function safeUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const MarketTimelineV2Spike: React.FC<MarketTimelineV2SpikeProps> = ({
  events,
  prices,
  selectedEventId,
  onSelectEvent,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const windowRef = useRef<TimeWindow | null>(null);
  const rafRef = useRef<number | null>(null);
  const renderStartRef = useRef<number>(0);
  const optionReadyRef = useRef<boolean>(false);
  const cardBodyId = useId();

  const renderer = useMemo(
    () => chartV2Renderer(typeof window === 'undefined' ? '' : window.location.search),
    []
  );
  const nowMs = useMemo(() => Date.now(), []);
  const todayWall = useMemo(() => toEtWallMs(nowMs), [nowMs]);

  const [widthPx, setWidthPx] = useState<number>(640);
  const [win, setWin] = useState<TimeWindow | null>(null);
  const [cardEventId, setCardEventId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [pixels, setPixels] = useState<Record<string, MarkerPixel>>({});
  const pixelsRef = useRef(pixels);
  pixelsRef.current = pixels;
  const [renderMs, setRenderMs] = useState<number | null>(null);
  const [chartEpoch, setChartEpoch] = useState<number>(0);

  const sortedEvents = useMemo(
    () =>
      events
        .filter((e) => Number.isFinite(e.timestampMs))
        .sort((a, b) => a.timestampMs - b.timestampMs),
    [events]
  );
  const eventById = useMemo(() => new Map(sortedEvents.map((e) => [e.id, e])), [sortedEvents]);

  const priceSeries = useMemo(
    () =>
      prices
        .filter((p) => Number.isFinite(p.timestampMs) && Number.isFinite(p.btc) && p.btc > 0)
        .map((p) => [toEtWallMs(p.timestampMs), p.btc] as [number, number]),
    [prices]
  );

  // Full x range (ET wall ms): prices, events and today, padded by half a day
  const bounds = useMemo<TimeWindow>(() => {
    const xs = [
      todayWall,
      ...priceSeries.map((p) => p[0]),
      ...sortedEvents.map((e) => toEtWallMs(e.timestampMs)),
    ];
    return { startMs: Math.min(...xs) - DAY_MS / 2, endMs: Math.max(...xs) + DAY_MS / 2 };
  }, [priceSeries, sortedEvents, todayWall]);

  const lastPriceWall = priceSeries.length ? priceSeries[priceSeries.length - 1]![0] : todayWall;
  const activeWin = win ?? defaultWindow(bounds, Math.max(lastPriceWall, todayWall), 30);
  windowRef.current = activeWin;
  const spanRef = useRef<number>(activeWin.endMs - activeWin.startMs);
  spanRef.current = activeWin.endMs - activeWin.startMs;

  const spans = useMemo(() => buildGroupSpans(sortedEvents), [sortedEvents]);

  const visible = useMemo(
    () =>
      pickVisibleMarkers(
        sortedEvents,
        activeWin.startMs,
        activeWin.endMs,
        widthPx,
        selectedEventId
      ),
    [sortedEvents, activeWin.startMs, activeWin.endMs, widthPx, selectedEventId]
  );

  // Time-span highlight: the selected event's New York day, else the busiest Group span
  const highlight = useMemo(() => {
    const selected = selectedEventId ? eventById.get(selectedEventId) : undefined;
    if (selected) {
      const start = easternDayStart(selected.timestampMs);
      return {
        label: 'Selected day (ET)',
        startWall: toEtWallMs(start),
        endWall: toEtWallMs(addEasternDays(start, 1)),
      };
    }
    const busiest = spans.slice().sort((a, b) => b.eventIds.length - a.eventIds.length)[0];
    if (!busiest) return null;
    return {
      label: 'Group span',
      startWall: toEtWallMs(busiest.startMs),
      endWall: toEtWallMs(busiest.endMs) + HOUR_MS,
    };
  }, [eventById, selectedEventId, spans]);

  const markerSeriesData = useMemo(
    () =>
      visible.markers.map((ev) => {
        const lane = laneOf(ev);
        const upcoming = isUpcoming(ev, nowMs);
        const isSelected = ev.id === selectedEventId;
        return {
          id: ev.id,
          name: moverShortText(ev),
          value: [toEtWallMs(ev.timestampMs), laneIndex(lane.key)],
          symbol: markerSymbol(ev.impactDirection),
          symbolSize: markerSize(severityRank(ev.severity)) + (isSelected ? 6 : 0),
          itemStyle: {
            color: upcoming ? '#1A2028' : lane.color,
            borderColor: isSelected ? INK : lane.color,
            borderWidth: isSelected ? 2.5 : upcoming ? 2 : 1,
            borderType: upcoming ? ('dashed' as const) : ('solid' as const),
          },
          label: {
            show: visible.labelledIds.has(ev.id),
            formatter: moverShortText(ev),
            silent: true,
          },
        };
      }),
    [visible, selectedEventId, nowMs]
  );

  const markerSeriesPatch = useMemo(
    () => ({
      id: 'events',
      data: markerSeriesData,
      markArea: highlight
        ? {
            silent: true,
            itemStyle: {
              color: 'rgba(37, 70, 166, 0.08)',
              borderColor: '#60A5FA',
              borderType: 'dashed' as const,
              borderWidth: 1,
            },
            label: { show: false },
            data: [[{ xAxis: highlight.startWall }, { xAxis: highlight.endWall }]],
          }
        : { data: [] },
    }),
    [markerSeriesData, highlight]
  );

  const priceMarkArea = useMemo(
    () =>
      highlight
        ? {
            silent: true,
            itemStyle: { color: 'rgba(37, 70, 166, 0.08)' },
            label: {
              show: true,
              position: 'insideTop' as const,
              color: '#60A5FA',
              fontSize: 10,
              formatter: highlight.label,
            },
            data: [[{ xAxis: highlight.startWall }, { xAxis: highlight.endWall }]],
          }
        : { data: [] },
    [highlight]
  );

  // Base option: rebuilt when data changes; keeps the current zoom window
  const baseOption = useMemo<EChartsCoreOption>(() => {
    const narrow = widthPx < 480;
    const left = narrow ? 56 : 64;
    const zone = zoneLabelForRange(fromEtWallMs(bounds.startMs), fromEtWallMs(bounds.endMs));
    const current =
      windowRef.current ?? defaultWindow(bounds, Math.max(lastPriceWall, todayWall), 30);
    return {
      animation: false,
      color: [...CHART_V2_PALETTE],
      textStyle: { fontFamily: 'DM Sans, system-ui, sans-serif', color: SLATE_TEXT },
      useUTC: true,
      grid: [
        { id: 'price', left, right: 14, top: 22, height: 150 },
        { id: 'lanes', left, right: 14, top: 192, height: 120 },
      ],
      xAxis: [0, 1].map((gridIndex) => ({
        type: 'time',
        gridIndex,
        min: bounds.startMs,
        max: bounds.endMs,
        axisLine: { lineStyle: { color: SLATE_LINE } },
        axisTick: { show: gridIndex === 1 },
        splitLine: { show: true, lineStyle: { color: '#8B9AAB' } },
        splitNumber: narrow ? 4 : 7,
        axisLabel: {
          show: gridIndex === 1,
          hideOverlap: true,
          color: SLATE_TEXT,
          fontSize: 10,
          formatter: (value: number) => formatEtWallTick(value, spanRef.current),
        },
        name: gridIndex === 1 ? 'New York time (' + zone + ')' : undefined,
        nameLocation: 'end',
        nameGap: 4,
        nameTextStyle: {
          fontSize: 9,
          color: '#C5D0DC',
          align: 'right',
          verticalAlign: 'top',
          padding: [22, 0, 0, 0],
        },
      })),
      yAxis: [
        {
          type: 'value',
          gridIndex: 0,
          scale: true,
          splitNumber: 3,
          axisLabel: {
            color: SLATE_TEXT,
            fontSize: 10,
            formatter: (v: number) => '$' + Math.round(v / 1000) + 'k',
          },
          splitLine: { lineStyle: { color: '#8B9AAB' } },
        },
        {
          type: 'category',
          gridIndex: 1,
          inverse: true,
          data: CHART_V2_LANES.map((l) => l.shortLabel),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: SLATE_LINE } },
          axisLabel: { color: SLATE_TEXT, fontSize: 10, width: left - 8, overflow: 'truncate' },
          splitLine: { show: true, lineStyle: { color: '#8B9AAB', type: 'dashed' } },
        },
      ],
      dataZoom: [
        {
          id: 'inside',
          type: 'inside',
          xAxisIndex: [0, 1],
          filterMode: 'none',
          startValue: current.startMs,
          endValue: current.endMs,
          minValueSpan: 6 * HOUR_MS,
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
        },
        {
          id: 'slider',
          type: 'slider',
          xAxisIndex: [0, 1],
          filterMode: 'none',
          startValue: current.startMs,
          endValue: current.endMs,
          minValueSpan: 6 * HOUR_MS,
          bottom: 6,
          height: 22,
          left,
          right: 14,
          borderColor: SLATE_LINE,
          backgroundColor: '#1A2028',
          fillerColor: 'rgba(45, 212, 191, 0.16)',
          handleStyle: { color: '#2DD4BF', borderColor: '#2DD4BF' },
          moveHandleStyle: { color: '#C5D0DC' },
          textStyle: { color: SLATE_TEXT, fontSize: 9 },
          labelFormatter: (value: number) => formatEtWallDate(value),
          dataBackground: { lineStyle: { color: '#C5D0DC' }, areaStyle: { color: '#2A313B' } },
          selectedDataBackground: {
            lineStyle: { color: '#2DD4BF' },
            areaStyle: { color: 'rgba(45, 212, 191, 0.18)' },
          },
        },
      ],
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: '#252C36',
        borderColor: SLATE_LINE,
        textStyle: { color: INK, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as {
            seriesId?: string;
            data?: { id?: string };
            value?: [number, number];
          };
          if (p.seriesId === 'events' && p.data?.id) {
            const ev = eventById.get(p.data.id);
            if (!ev) return '';
            return (
              '<strong>' +
              escapeHtml(moverShortText(ev)) +
              '</strong><br/>' +
              escapeHtml(formatEtWallFull(toEtWallMs(ev.timestampMs))) +
              ' · ' +
              escapeHtml(laneOf(ev).label)
            );
          }
          if (p.seriesId === 'btc' && Array.isArray(p.value)) {
            return escapeHtml(formatEtWallFull(p.value[0]) + ' · ' + formatBtcPrice(p.value[1]));
          }
          return '';
        },
      },
      series: [
        {
          id: 'btc',
          name: 'BTC/USD',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: priceSeries,
          showSymbol: false,
          sampling: 'lttb',
          lineStyle: { color: '#60A5FA', width: 1.6 },
          areaStyle: { color: 'rgba(96, 165, 250, 0.12)' },
          markArea: priceMarkArea,
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#C5D0DC', type: [4, 4], width: 1 },
            label: { formatter: 'Today', color: '#C5D0DC', fontSize: 10, position: 'insideEndTop' },
            data: [{ xAxis: todayWall }],
          },
        },
        {
          id: 'spans',
          name: 'Group spans',
          type: 'custom',
          xAxisIndex: 1,
          yAxisIndex: 1,
          silent: true,
          z: 1,
          data: spans.map((s) => [
            toEtWallMs(s.startMs),
            toEtWallMs(s.endMs),
            laneIndex(s.lane),
            s.eventIds.length,
          ]),
          encode: { x: [0, 1], y: 2 },
          renderItem: (
            params: CustomSeriesRenderItemParams,
            api: CustomSeriesRenderItemAPI
          ): CustomSeriesRenderItemReturn => {
            const lane = CHART_V2_LANES[Number(api.value(2))] ?? CHART_V2_LANES[0]!;
            const start = api.coord([api.value(0), api.value(2)]);
            const end = api.coord([api.value(1), api.value(2)]);
            const size = api.size?.([0, 1]) as number[] | undefined;
            const bandHeight = Math.max(6, (size?.[1] ?? 24) * 0.42);
            const coordSys = params.coordSys as unknown as {
              x: number;
              y: number;
              width: number;
              height: number;
            };
            const x1 = Math.max(start[0]!, coordSys.x);
            const x2 = Math.min(Math.max(end[0]!, start[0]! + 4), coordSys.x + coordSys.width);
            if (x2 <= x1) return null;
            return {
              type: 'rect',
              shape: {
                x: x1,
                y: start[1]! - bandHeight / 2,
                width: x2 - x1,
                height: bandHeight,
                r: bandHeight / 2,
              },
              style: {
                fill: lane.color,
                opacity: 0.14,
                stroke: lane.color,
                lineWidth: 1,
                lineDash:
                  lane.dash === 'solid' ? undefined : lane.dash === 'dashed' ? [5, 3] : [2, 3],
              },
            };
          },
        },
        {
          id: 'events',
          name: 'Events',
          type: 'scatter',
          xAxisIndex: 1,
          yAxisIndex: 1,
          z: 3,
          cursor: 'pointer',
          data: [],
          label: {
            show: false,
            silent: true,
            width: narrow ? 96 : 140,
            overflow: 'truncate',
            position: 'top',
            distance: 4,
            color: INK,
            fontSize: 10,
            fontWeight: 500,
          },
          labelLayout: { hideOverlap: true, moveOverlap: 'shiftX' },
          emphasis: { scale: 1.25, label: { show: true, silent: true } },
        },
      ],
    };
  }, [bounds, priceSeries, spans, todayWall, lastPriceWall, eventById, widthPx < 480]);

  const measurePixels = useCallback(() => {
    const chart = chartRef.current;
    // 'finished' can fire before the first setOption or after dispose; there is nothing to measure then
    if (!chart || chart.isDisposed() || !optionReadyRef.current) return;
    const next: Record<string, MarkerPixel> = {};
    for (const item of markerSeriesData) {
      let pt: number[] | undefined;
      try {
        pt = chart.convertToPixel({ seriesId: 'events' }, item.value as number[]) as
          | number[]
          | undefined;
      } catch {
        return;
      }
      if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
        next[item.id] = { x: Math.round(pt[0]!), y: Math.round(pt[1]!) };
    }
    setPixels((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [markerSeriesData]);
  const measureRef = useRef(measurePixels);
  measureRef.current = measurePixels;

  // Create / dispose the chart instance
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let teardown: (() => void) | null = null;
    const setup = (): (() => void) => {
      const chart = echarts.init(host, undefined, { renderer });
      chartRef.current = chart;

      const onZoom = () => {
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          if (chart.isDisposed()) return;
          const opt = chart.getOption() as {
            dataZoom?: { startValue?: number; endValue?: number }[];
          };
          const dz = opt.dataZoom?.[0];
          if (dz && Number.isFinite(dz.startValue) && Number.isFinite(dz.endValue)) {
            setWin({ startMs: Number(dz.startValue), endMs: Number(dz.endValue) });
          }
        });
      };
      const onClick = (params: ECElementEvent) => {
        if (params.seriesId !== 'events') return;
        const raw = params.event?.event as { offsetX?: number; offsetY?: number } | undefined;
        const fromPixel =
          raw && Number.isFinite(raw.offsetX) && Number.isFinite(raw.offsetY)
            ? nearestMarkerId(pixelsRef.current, Number(raw.offsetX), Number(raw.offsetY))
            : null;
        const id = fromPixel ?? (params.data as { id?: string } | undefined)?.id;
        if (!id) return;
        setCardEventId(id);
        setExpanded(false);
        onSelectRef.current(id);
      };
      const onFinished = () => {
        if (renderStartRef.current > 0) {
          setRenderMs(Math.round((performance.now() - renderStartRef.current) * 10) / 10);
          renderStartRef.current = 0;
        }
        measureRef.current();
      };
      chart.on('datazoom', onZoom);
      chart.on('click', onClick);
      chart.on('finished', onFinished);

      const ro = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect.width ?? 0);
        if (w > 0) setWidthPx((prev) => (Math.abs(prev - w) > 1 ? w : prev));
        if (optionReadyRef.current && !chart.isDisposed()) chart.resize();
      });
      ro.observe(host);

      return () => {
        ro.disconnect();
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        optionReadyRef.current = false;
        chart.dispose();
        chartRef.current = null;
      };
    };
    const start = () => {
      if (cancelled) return;
      teardown = setup();
      setChartEpoch((n) => n + 1);
    };
    if (renderer === 'svg') void ensureSvgRenderer().then(start);
    else start();
    return () => {
      cancelled = true;
      teardown?.();
    };
  }, [renderer]);

  const onSelectRef = useRef(onSelectEvent);
  onSelectRef.current = onSelectEvent;

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    renderStartRef.current = performance.now();
    chart.setOption(baseOption, { notMerge: true });
    chart.setOption({ series: [markerSeriesPatch] });
    optionReadyRef.current = true;
  }, [baseOption, chartEpoch]);

  // Progressive detail: only the marker series changes while zooming
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !optionReadyRef.current) return;
    chart.setOption({ series: [markerSeriesPatch, { id: 'btc', markArea: priceMarkArea }] });
  }, [markerSeriesPatch, priceMarkArea, chartEpoch]);

  // Keep the docked card in view on small screens once a marker is chosen
  useEffect(() => {
    if (cardEventId && cardRef.current) cardRef.current.scrollIntoView({ block: 'nearest' });
  }, [cardEventId]);

  const applyWindow = useCallback(
    (next: TimeWindow) => {
      const clamped = clampWindow(next, bounds);
      setWin(clamped);
      chartRef.current?.dispatchAction({
        type: 'dataZoom',
        startValue: clamped.startMs,
        endValue: clamped.endMs,
      });
    },
    [bounds]
  );

  const openFromMirror = (id: string) => {
    setCardEventId(id);
    setExpanded(false);
    onSelectEvent(id);
  };

  const cardEvent = cardEventId ? (eventById.get(cardEventId) ?? null) : null;
  const zone = zoneLabelForRange(fromEtWallMs(activeWin.startMs), fromEtWallMs(activeWin.endMs));
  const windowLabel =
    formatEtWallDate(activeWin.startMs) + ' – ' + formatEtWallDate(activeWin.endMs) + ' ' + zone;

  return (
    <section
      className="bg-surface border border-line rounded-xl p-3 sm:p-4"
      data-testid="chart-v2"
      data-renderer={renderer}
      aria-labelledby="chart-v2-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="min-w-0">
          <h2 id="chart-v2-heading" className="text-sm font-semibold text-ink">
            BTC/USD Timeline · ECharts 6 preview
          </h2>
          <p
            className="text-xs text-muted tabular-nums"
            data-testid="chart-v2-window"
            data-start={activeWin.startMs}
            data-end={activeWin.endMs}
            aria-live="polite"
          >
            {windowLabel} · {visible.markers.length} of {visible.inWindow} events shown
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Chart zoom">
          <button
            type="button"
            data-testid="chart-v2-zoom-in"
            onClick={() => applyWindow(zoomWindow(activeWin, 0.5, bounds))}
            className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-line text-ink hover:bg-raised"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="chart-v2-zoom-out"
            onClick={() => applyWindow(zoomWindow(activeWin, 2, bounds))}
            className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-line text-ink hover:bg-raised"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="chart-v2-reset"
            onClick={() =>
              applyWindow(defaultWindow(bounds, Math.max(lastPriceWall, todayWall), 30))
            }
            className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-line text-ink hover:bg-raised"
            aria-label="Reset zoom to the last 30 days"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="relative touch-pan-y" style={{ touchAction: 'pan-y' }}>
        <div
          ref={hostRef}
          data-testid="chart-v2-canvas-host"
          data-render-ms={renderMs ?? undefined}
          className="w-full touch-pan-y"
          style={{ height: 380, touchAction: 'pan-y' }}
          role="img"
          aria-label={
            'BTC/USD price with market events, ' +
            windowLabel +
            '. Pinch or drag to zoom; the event list follows.'
          }
        />
      </div>

      <ol
        className="sr-only"
        data-testid="chart-v2-a11y-mirror"
        aria-label={'Events in the visible window, ' + windowLabel}
      >
        {visible.markers.map((ev) => {
          const px = pixels[ev.id];
          return (
            <li key={ev.id}>
              <button
                type="button"
                data-testid="chart-v2-marker"
                data-event-id={ev.id}
                data-x={px?.x}
                data-y={px?.y}
                data-lane={laneForEvent(ev)}
                onClick={() => openFromMirror(ev.id)}
              >
                {formatEtWallFull(toEtWallMs(ev.timestampMs))}: {moverShortText(ev)} ({laneOf(ev).label}
                {isUpcoming(ev, nowMs) ? ', upcoming' : ''})
              </button>
            </li>
          );
        })}
      </ol>

      {cardEvent ? (
        <div
          ref={cardRef}
          data-testid="chart-v2-detail-card"
          data-event-id={cardEvent.id}
          className="mt-2 rounded-lg border border-line bg-inset p-3"
          role="region"
          aria-label="Selected event"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] text-muted tabular-nums">
                {formatEtWallFull(toEtWallMs(cardEvent.timestampMs))} · {laneOf(cardEvent).label}
                {cardEvent.btcMove24hPct !== null
                  ? ' · BTC 24h ' + formatPct(cardEvent.btcMove24hPct)
                  : ''}
              </p>
              <h3
                className="text-sm font-semibold text-ink leading-snug"
                data-testid="chart-v2-detail-title"
              >
                {moverShortText(cardEvent)}
              </h3>
              {cardEvent.isCommentary && (
                <div className="mt-1">
                  <CommentaryBadge />
                </div>
              )}
              {showsExpectedBadge(cardEvent.isForecast, cardEvent.timestampMs, nowMs) && (
                <div className="mt-1">
                  <ExpectedBadge />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCardEventId(null)}
              className="shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-md text-muted hover:bg-raised"
              aria-label="Close event details"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div id={cardBodyId} data-testid="chart-v2-detail-body">
            {expanded ? (
              <div
                className="mt-2 space-y-1 text-xs text-ink"
                data-testid="chart-v2-detail-full"
              >
                {moverTextCanExpand(cardEvent) ? (
                  <p className="text-ink leading-relaxed" data-testid="chart-v2-detail-long">
                    {moverLongText(cardEvent)}
                  </p>
                ) : null}
                {cardEvent.perceivedImpactPathway ? (
                  <p>
                    <span className="font-semibold">Pathway:</span> {cardEvent.perceivedImpactPathway}
                  </p>
                ) : null}
                {cardEvent.whoBenefits ? (
                  <p>
                    <span className="font-semibold">Who benefits:</span> {cardEvent.whoBenefits}
                  </p>
                ) : null}
                {(cardEvent.actorSkews?.length ?? 0) > 0 ? (
                  <p>{cardEvent.actorSkews.map((item) => `${item.name}: ${item.skew}`).join(' · ')}</p>
                ) : null}
                <p className="tabular-nums">
                  BTC at time {formatBtcPrice(cardEvent.btcPriceAtTime)}
                  {cardEvent.btcMove1hPct === null ? '' : ` · 1h ${formatPct(cardEvent.btcMove1hPct)}`}
                  {cardEvent.btcMove24hPct === null ? '' : ` · 24h ${formatPct(cardEvent.btcMove24hPct)}`}
                </p>
                {cardEvent.severity !== 'unknown' ? (
                  <p className="text-link">Impact {cardEvent.severity}</p>
                ) : null}
                {cardEvent.sources.length ? (
                  <ul className="list-disc pl-4">
                    {cardEvent.sources.slice(0, 4).map((s, i) => {
                      const href = safeUrl(s.url);
                      return (
                        <li key={i}>
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-link underline"
                            >
                              {s.title || href}
                            </a>
                          ) : (
                            s.title
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            data-testid="chart-v2-expand"
            aria-expanded={expanded}
            aria-controls={cardBodyId}
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-link hover:underline min-h-8"
          >
            {expanded ? 'Show less' : 'Show full details'}
            {expanded ? (
              <ChevronUp className="w-4 h-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted">
          Tap a marker to see the event here. Pinch or drag the chart to zoom.
        </p>
      )}
    </section>
  );
};

export default MarketTimelineV2Spike;
