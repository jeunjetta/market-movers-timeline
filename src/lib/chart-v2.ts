/**
 * Pure data helpers for the ECharts 6 `?chart=v2` spike (#39): feature flag,
 * Group lanes and span clustering, progressive marker density on zoom, and
 * zoom-window maths. Kept free of ECharts and the DOM so they are unit-tested.
 */

import { CATEGORY_GROUPS, CATEGORY_META, type MarketEventNode } from '../types/market-graph.js';
import { toEtWallMs } from './et-ticks.js';

const DAY_MS = 86_400_000;

/**
 * Explicit series palette for the spike: cool slate, deep teal and steel indigo
 * tints only. No red, green, orange or yellow (AGENTS.md palette rule, #2).
 */
export const CHART_V2_PALETTE = [
  '#0F766E',
  '#2546A6',
  '#475569',
  '#0D9488',
  '#3B82F6',
  '#64748B',
] as const;

export type LaneKey = 'macro' | 'markets' | 'rails' | 'tech' | 'risk';

export interface LaneDef {
  key: LaneKey;
  label: string;
  /** Short axis label that fits a 390px phone. */
  shortLabel: string;
  color: string;
  /** Dash pattern so lanes stay distinguishable without relying on colour alone. */
  dash: 'solid' | 'dashed' | 'dotted';
}

const LANE_STYLE: Record<LaneKey, Pick<LaneDef, 'shortLabel' | 'color' | 'dash'>> = {
  macro: { shortLabel: 'Macro', color: CHART_V2_PALETTE[1], dash: 'solid' },
  markets: { shortLabel: 'Flows', color: CHART_V2_PALETTE[0], dash: 'solid' },
  risk: { shortLabel: 'Risk', color: CHART_V2_PALETTE[2], dash: 'dashed' },
  tech: { shortLabel: 'Equities', color: CHART_V2_PALETTE[4], dash: 'dotted' },
  rails: { shortLabel: 'Rails', color: CHART_V2_PALETTE[3], dash: 'dashed' },
};

/** Group lanes, top to bottom, labelled like the app's category-group filter. */
export const CHART_V2_LANES: LaneDef[] = CATEGORY_GROUPS.filter((g) => g.key !== 'all').map((g) => {
  const key = g.key as LaneKey;
  return { key, label: g.label, ...LANE_STYLE[key] };
});

export { isChartV2Search } from './chart-v2-flag.js';

/** Renderer requested for the spike benchmark (`&renderer=svg`); Canvas by default. */
export function chartV2Renderer(search: string | null | undefined): 'canvas' | 'svg' {
  if (!search) return 'canvas';
  return new URLSearchParams(search).get('renderer')?.toLowerCase() === 'svg' ? 'svg' : 'canvas';
}

export function laneForEvent(ev: Pick<MarketEventNode, 'category'>): LaneKey {
  const group = CATEGORY_META[ev.category]?.group;
  return (group ?? 'markets') as LaneKey;
}

export function laneIndex(key: LaneKey): number {
  return Math.max(
    0,
    CHART_V2_LANES.findIndex((l) => l.key === key)
  );
}

export interface GroupSpan {
  lane: LaneKey;
  startMs: number;
  endMs: number;
  eventIds: string[];
}

/**
 * Cluster each lane's events into spans: consecutive events no more than
 * `gapMs` apart join one span; spans need at least `minEvents` events.
 * Stand-in for the sheet's `Group` span column that lands with Schema v17 (#36).
 */
export function buildGroupSpans(
  events: Pick<MarketEventNode, 'id' | 'category' | 'timestampMs'>[],
  gapMs = 3 * DAY_MS,
  minEvents = 2
): GroupSpan[] {
  const byLane = new Map<LaneKey, typeof events>();
  for (const ev of events) {
    if (!Number.isFinite(ev.timestampMs)) continue;
    const lane = laneForEvent(ev);
    const list = byLane.get(lane) ?? [];
    list.push(ev);
    byLane.set(lane, list);
  }
  const spans: GroupSpan[] = [];
  for (const lane of CHART_V2_LANES.map((l) => l.key)) {
    const list = (byLane.get(lane) ?? []).slice().sort((a, b) => a.timestampMs - b.timestampMs);
    let current: GroupSpan | null = null;
    const flush = () => {
      if (current && current.eventIds.length >= minEvents) spans.push(current);
      current = null;
    };
    for (const ev of list) {
      if (current && ev.timestampMs - current.endMs <= gapMs) {
        current.endMs = ev.timestampMs;
        current.eventIds.push(ev.id);
      } else {
        flush();
        current = { lane, startMs: ev.timestampMs, endMs: ev.timestampMs, eventIds: [ev.id] };
      }
    }
    flush();
  }
  return spans;
}

/** Marker budget for a chart width: roughly one marker per 28px, never fewer than 6. */
export function markerBudget(widthPx: number): number {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return 6;
  return Math.max(6, Math.floor(widthPx / 28));
}

/** Label budget for a chart width: roughly one label per 110px, at least 2. */
export function labelBudget(widthPx: number): number {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return 2;
  return Math.max(2, Math.floor(widthPx / 110));
}

function importance(
  ev: Pick<MarketEventNode, 'severity' | 'btcMove24hPct' | 'btcMove1hPct'>
): number {
  const move = Math.max(Math.abs(ev.btcMove24hPct ?? 0), Math.abs(ev.btcMove1hPct ?? 0) * 2);
  return ev.severity * 10 + Math.min(move, 9.9);
}

export interface VisibleMarkers<T> {
  /** Markers to draw, in time order. */
  markers: T[];
  /** Ids of the markers that also get a text label. */
  labelledIds: Set<string>;
  /** Events inside the window before density thinning. */
  inWindow: number;
}

/**
 * Progressive detail: keep the most important events inside the ET-wall window
 * `[startWall, endWall]`, up to the width's budget, always keeping the selected
 * event. Zooming in shrinks the window, so more of the quieter events appear.
 */
export function pickVisibleMarkers<
  T extends Pick<
    MarketEventNode,
    'id' | 'timestampMs' | 'severity' | 'btcMove24hPct' | 'btcMove1hPct'
  >,
>(
  events: T[],
  startWall: number,
  endWall: number,
  widthPx: number,
  selectedId?: string | null
): VisibleMarkers<T> {
  const lo = Math.min(startWall, endWall);
  const hi = Math.max(startWall, endWall);
  const inside = events.filter((ev) => {
    const wall = toEtWallMs(ev.timestampMs);
    return wall >= lo && wall <= hi;
  });
  const ranked = inside
    .slice()
    .sort((a, b) => importance(b) - importance(a) || a.timestampMs - b.timestampMs);
  const budget = markerBudget(widthPx);
  const kept = ranked.slice(0, budget);
  if (selectedId && !kept.some((e) => e.id === selectedId)) {
    const selected = inside.find((e) => e.id === selectedId);
    if (selected) kept.push(selected);
  }
  const labelledIds = new Set(kept.slice(0, labelBudget(widthPx)).map((e) => e.id));
  if (selectedId && kept.some((e) => e.id === selectedId)) labelledIds.add(selectedId);
  kept.sort((a, b) => a.timestampMs - b.timestampMs);
  return { markers: kept, labelledIds, inWindow: inside.length };
}

export interface TimeWindow {
  startMs: number;
  endMs: number;
}

/** Clamp a window into bounds, keeping a minimum width (default 6 hours). */
export function clampWindow(
  win: TimeWindow,
  bounds: TimeWindow,
  minSpanMs = 6 * 3_600_000
): TimeWindow {
  const boundSpan = Math.max(bounds.endMs - bounds.startMs, 0);
  let span = Math.min(Math.max(win.endMs - win.startMs, Math.min(minSpanMs, boundSpan)), boundSpan);
  if (!Number.isFinite(span)) span = boundSpan;
  let start = Math.max(bounds.startMs, Math.min(win.startMs, bounds.endMs - span));
  if (!Number.isFinite(start)) start = bounds.startMs;
  return { startMs: start, endMs: start + span };
}

/** Zoom a window around its centre: factor < 1 zooms in, > 1 zooms out. */
export function zoomWindow(win: TimeWindow, factor: number, bounds: TimeWindow): TimeWindow {
  const centre = (win.startMs + win.endMs) / 2;
  const half = ((win.endMs - win.startMs) * (factor > 0 ? factor : 1)) / 2;
  return clampWindow({ startMs: centre - half, endMs: centre + half }, bounds);
}

/** Map dataZoom start/end percentages onto a time window inside bounds. */
export function percentToWindow(startPct: number, endPct: number, bounds: TimeWindow): TimeWindow {
  const span = bounds.endMs - bounds.startMs;
  const pct = (v: number) => Math.min(100, Math.max(0, Number.isFinite(v) ? v : 0)) / 100;
  const a = bounds.startMs + span * pct(startPct);
  const b = bounds.startMs + span * pct(endPct);
  return { startMs: Math.min(a, b), endMs: Math.max(a, b) };
}

/** Initial window: the last `days` days up to the data's end (or all data if shorter). */
export function defaultWindow(bounds: TimeWindow, endAnchorMs: number, days = 30): TimeWindow {
  const end = Math.min(Math.max(endAnchorMs, bounds.startMs), bounds.endMs);
  return clampWindow({ startMs: end - days * DAY_MS, endMs: end }, bounds);
}

/** Symbol size for a severity 1-5 marker (touch-friendly, at least 12px). */
export function markerSize(severity: number): number {
  const s = Number.isFinite(severity) ? Math.min(5, Math.max(1, severity)) : 1;
  return 10 + s * 2;
}

/**
 * Hit radius for a tap on a marker centre. Covers the largest selected +
 * emphasis symbol (severity 5 → 20px, +6 selected, ×1.25 emphasis).
 */
export const MARKER_HIT_RADIUS_PX = 18;

/**
 * Id of the marker whose pixel centre is nearest to `(x, y)`, or null when
 * none lie within `maxDistancePx`. Ties keep the first id in object order.
 */
export function nearestMarkerId(
  pixels: Record<string, { x: number; y: number }>,
  x: number,
  y: number,
  maxDistancePx = MARKER_HIT_RADIUS_PX
): string | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(maxDistancePx)) return null;
  let bestId: string | null = null;
  let best = maxDistancePx;
  for (const [id, pt] of Object.entries(pixels)) {
    if (!id || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const d = Math.hypot(pt.x - x, pt.y - y);
    if (d < best || (d === best && bestId === null)) {
      best = d;
      bestId = id;
    }
  }
  return bestId;
}

/** Shape encodes impact direction so meaning never depends on colour alone. */
export function markerSymbol(
  direction: MarketEventNode['impactDirection']
): 'circle' | 'diamond' | 'triangle' {
  if (direction === 'negative') return 'diamond';
  if (direction === 'positive') return 'triangle';
  return 'circle';
}

/** Escape text for ECharts HTML tooltips. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
