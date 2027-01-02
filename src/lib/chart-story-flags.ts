/**
 * Plain-language story flags for the price chart (#196).
 * Flag text is the mover short text, verbatim. Classification comes from the
 * latest public verification check, or from whether the start is still ahead.
 */

import { moverShortText } from './mover-text.js';
import { showsExpectedBadge } from './v3-dataset-map.js';
import type { EventStatus } from '../types/market-graph.js';

export type StoryClassKey =
  | 'confirmed'
  | 'refuted'
  | 'inconclusive'
  | 'pending'
  | 'unverified'
  | 'ahead';

export interface StoryFlagSource {
  id: string;
  title: string;
  shortLabel?: string;
  summary?: string;
  timestampMs: number;
  status: EventStatus;
  isForecast?: boolean;
}

export interface StoryFlag {
  eventId: string;
  number: number;
  label: string;
  classKey: StoryClassKey;
  classLabel: string;
  colour: string;
  timeMs: number;
  expected: boolean;
}

export interface StoryLegendItem {
  classKey: StoryClassKey;
  classLabel: string;
  colour: string;
}

export interface StoryCallout {
  eventId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Chart colours that read on the dark plot. Green, teal, orange, and yellow stay unused. */
export const STORY_CLASS_COLOURS: Readonly<Record<StoryClassKey, string>> = Object.freeze({
  confirmed: '#60A5FA',
  refuted: '#BE123C',
  inconclusive: '#A78BFA',
  pending: '#94A3B8',
  unverified: '#CBD5E1',
  ahead: '#818CF8',
});

const STORY_CLASS_LABELS: Readonly<Record<StoryClassKey, string>> = Object.freeze({
  confirmed: 'Checked and confirmed',
  refuted: 'Checked and not supported',
  inconclusive: 'Checked, still unclear',
  pending: 'Check still open',
  unverified: 'Not checked yet',
  ahead: 'Still ahead',
});

export const STORY_CALLOUT_WIDTH = 148;
export const STORY_CALLOUT_HEIGHT = 44;
/** Plot width below which callouts stay off. The desktop chart sits beside the list, so this is the plot, not the window. */
export const STORY_NARROW_PX = 500;
export const STORY_FLAG_CAP = 12;
/** Tap target for a numbered flag or a merged flag chip. */
export const STORY_FLAG_HIT_PX = 44;

export interface StoryFlagPoint {
  eventId: string;
  x: number;
}

export interface StoryOccupiedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StoryFlagBox {
  kind: 'flag' | 'cluster';
  id: string;
  eventIds: string[];
  left: number;
  top: number;
  width: number;
  height: number;
}

export function storyClassLabel(classKey: StoryClassKey): string {
  return STORY_CLASS_LABELS[classKey];
}

export function storyClassColour(classKey: StoryClassKey): string {
  return STORY_CLASS_COLOURS[classKey];
}

/** Latest check, or Still ahead when an unchecked start has not happened yet. */
export function storyClassOf(status: EventStatus, timestampMs: number, nowMs: number): StoryClassKey {
  if (status === 'confirmed') return 'confirmed';
  if (status === 'refuted') return 'refuted';
  if (status === 'inconclusive') return 'inconclusive';
  if (status === 'pending') return 'pending';
  if (Number.isFinite(timestampMs) && Number.isFinite(nowMs) && timestampMs > nowMs) return 'ahead';
  return 'unverified';
}

function flagFrom(event: StoryFlagSource, number: number, nowMs: number): StoryFlag | null {
  const label = moverShortText({
    title: event.title,
    shortLabel: event.shortLabel ?? '',
    summary: event.summary ?? '',
  });
  if (!label || !Number.isFinite(event.timestampMs)) return null;
  const classKey = storyClassOf(event.status, event.timestampMs, nowMs);
  return {
    eventId: event.id,
    number,
    label,
    classKey,
    classLabel: storyClassLabel(classKey),
    colour: storyClassColour(classKey),
    timeMs: event.timestampMs,
    expected: showsExpectedBadge(event.isForecast, event.timestampMs, nowMs),
  };
}

/**
 * Movers that tell the selected price story.
 * A group with two or more members uses those members. Otherwise the selection
 * and the events that led up to it.
 */
export function storyFlagEvents(input: {
  selectedEventId: string | null;
  events: readonly StoryFlagSource[];
  groupMemberIds: readonly string[];
  ledUpToIds: readonly string[];
  plotEventIds?: readonly string[];
}): StoryFlagSource[] {
  if (!input.selectedEventId) {
    const plotIds = input.plotEventIds ?? [];
    if (plotIds.length === 0) return [];
    const byId = new Map(input.events.map((event) => [event.id, event]));
    const picked = plotIds
      .map((id) => byId.get(id))
      .filter((event): event is StoryFlagSource => event != null)
      .sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id));
    return picked.slice(0, STORY_FLAG_CAP);
  }
  const byId = new Map(input.events.map((event) => [event.id, event]));
  const selected = byId.get(input.selectedEventId);
  if (!selected) return [];
  const groupIds = [...new Set(input.groupMemberIds)].filter((id) => byId.has(id));
  const ids =
    groupIds.length >= 2 && groupIds.includes(input.selectedEventId)
      ? groupIds
      : [input.selectedEventId, ...input.ledUpToIds];
  const seen = new Set<string>();
  const picked: StoryFlagSource[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const event = byId.get(id);
    if (!event) continue;
    seen.add(id);
    picked.push(event);
  }
  const sorted = picked.sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id));
  return keepSelectedStoryEvents(sorted, input.selectedEventId);
}

/**
 * A mover can belong to more than one group. Selecting it unions those members,
 * and a plain earliest-12 cap can drop the selected story. Keep that event and
 * the members nearest it in time.
 */
function keepSelectedStoryEvents(
  sorted: readonly StoryFlagSource[],
  selectedEventId: string
): StoryFlagSource[] {
  if (sorted.length <= STORY_FLAG_CAP) return [...sorted];
  const selected = sorted.find((event) => event.id === selectedEventId);
  const anchorMs = selected?.timestampMs ?? sorted[0]!.timestampMs;
  const nearest = sorted
    .slice()
    .sort((a, b) => {
      const delta = Math.abs(a.timestampMs - anchorMs) - Math.abs(b.timestampMs - anchorMs);
      return delta || a.timestampMs - b.timestampMs || a.id.localeCompare(b.id);
    })
    .slice(0, STORY_FLAG_CAP);
  const kept = new Set(nearest.map((event) => event.id));
  if (selected && !kept.has(selected.id)) {
    const farthest = nearest
      .filter((event) => event.id !== selected.id)
      .sort(
        (a, b) =>
          Math.abs(b.timestampMs - anchorMs) - Math.abs(a.timestampMs - anchorMs) ||
          b.id.localeCompare(a.id)
      )[0];
    if (farthest) kept.delete(farthest.id);
    kept.add(selected.id);
  }
  return sorted.filter((event) => kept.has(event.id));
}

export function storyFlags(input: {
  selectedEventId: string | null;
  events: readonly StoryFlagSource[];
  groupMemberIds: readonly string[];
  ledUpToIds: readonly string[];
  nowMs: number;
  plotEventIds?: readonly string[];
}): StoryFlag[] {
  return storyFlagEvents(input)
    .map((event, index) => flagFrom(event, index + 1, input.nowMs))
    .filter((flag): flag is StoryFlag => flag !== null);
}

export function storyLegend(flags: readonly StoryFlag[]): StoryLegendItem[] {
  const seen = new Set<StoryClassKey>();
  const items: StoryLegendItem[] = [];
  for (const flag of flags) {
    if (seen.has(flag.classKey)) continue;
    seen.add(flag.classKey);
    items.push({
      classKey: flag.classKey,
      classLabel: flag.classLabel,
      colour: flag.colour,
    });
  }
  return items;
}

function overlaps(
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number }
): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

function clusterStoryFlagPoints(flags: readonly StoryFlagPoint[]): StoryFlagPoint[][] {
  const sorted = flags
    .filter((flag) => Number.isFinite(flag.x))
    .slice()
    .sort((a, b) => a.x - b.x || a.eventId.localeCompare(b.eventId));
  const groups: StoryFlagPoint[][] = [];
  for (const flag of sorted) {
    const last = groups[groups.length - 1];
    const previous = last?.[last.length - 1];
    if (last && previous && flag.x - previous.x < STORY_FLAG_HIT_PX) last.push(flag);
    else groups.push([flag]);
  }
  return groups;
}

function flagBoxAt(
  group: readonly StoryFlagPoint[],
  left: number,
  top: number
): StoryFlagBox {
  const eventIds = group.map((flag) => flag.eventId);
  const kind = eventIds.length > 1 ? 'cluster' : 'flag';
  return {
    kind,
    id: kind === 'cluster' ? `story-cluster-${eventIds.join('-')}` : eventIds[0]!,
    eventIds,
    left,
    top,
    width: STORY_FLAG_HIT_PX,
    height: STORY_FLAG_HIT_PX,
  };
}

/**
 * Place numbered flags so 44px tap targets do not cover each other or a marker.
 * Flags closer than 44px merge into one chip. A chip that would cover a marker
 * moves down to the next lane, then sideways. A flag with no free place is left off.
 */
export function placeStoryFlags(input: {
  flags: readonly StoryFlagPoint[];
  occupied: readonly StoryOccupiedBox[];
  width: number;
  height: number;
}): StoryFlagBox[] {
  if (input.width <= 0 || input.height <= 0) return [];
  const size = STORY_FLAG_HIT_PX;
  const maxLeft = Math.max(0, input.width - size);
  const maxTop = Math.max(0, input.height - size);
  const placed: StoryFlagBox[] = [];
  for (const group of clusterStoryFlagPoints(input.flags)) {
    const centre = group.reduce((sum, flag) => sum + flag.x, 0) / group.length;
    const left = Math.max(0, Math.min(centre - size / 2, maxLeft));
    const chosen = firstClearFlagBox(group, left, maxLeft, maxTop, size, [...input.occupied, ...placed]);
    if (chosen) placed.push(chosen);
  }
  return placed;
}

/** Prefer the event's own column, then the nearest free column. Never cover a marker. */
function firstClearFlagBox(
  group: readonly StoryFlagPoint[],
  preferredLeft: number,
  maxLeft: number,
  maxTop: number,
  size: number,
  occupied: readonly StoryOccupiedBox[]
): StoryFlagBox | null {
  const lefts = [preferredLeft];
  for (let shift = 8; shift <= maxLeft + 8; shift += 8) {
    lefts.push(preferredLeft + shift, preferredLeft - shift);
  }
  for (const rawLeft of lefts) {
    if (rawLeft < 0 || rawLeft > maxLeft) continue;
    for (let top = 2; top <= maxTop; top += size) {
      const box = flagBoxAt(group, rawLeft, top);
      if (!occupied.some((other) => overlaps(box, other))) return box;
    }
  }
  return null;
}

/**
 * Place short callouts beside flags. Narrow charts keep the numbered flags only,
 * so the story opens on tap instead of crowding the plot.
 */
export function placeStoryCallouts(input: {
  flags: readonly { eventId: string; x: number; y: number }[];
  width: number;
  height: number;
}): StoryCallout[] {
  if (input.width < STORY_NARROW_PX || input.width <= 0 || input.height <= 0) return [];
  const placed: StoryCallout[] = [];
  const width = Math.min(STORY_CALLOUT_WIDTH, Math.max(96, input.width - 16));
  const height = STORY_CALLOUT_HEIGHT;
  for (const flag of input.flags) {
    const left = Math.max(8, Math.min(flag.x - width / 2, input.width - width - 8));
    const above = flag.y - height - 18;
    const below = flag.y + 18;
    const candidates = flag.y > input.height * 0.45 ? [above, below] : [below, above];
    let chosen: StoryCallout | null = null;
    for (const top of candidates) {
      if (top < 4 || top + height > input.height - 4) continue;
      const box = { eventId: flag.eventId, left, top, width, height };
      if (placed.some((other) => overlaps(box, other))) continue;
      chosen = box;
      break;
    }
    if (chosen) placed.push(chosen);
  }
  return placed;
}
