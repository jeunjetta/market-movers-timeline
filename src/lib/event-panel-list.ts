/**
 * Compact event-panel rows for the landing chart (#196).
 * Date headers, group headers, and child rows stay on one line.
 */

import { eventEasternDate } from './graph-analytics.js';
import { moverShortText } from './mover-text.js';
import type { EventGroupMembership, MarketEventNode } from '../types/market-graph.js';

export const EVENT_PANEL_ROW_PX = 34;

export interface EventPanelDaySection {
  day: string;
  eventCount: number;
  items: EventPanelListItem[];
}

export type EventPanelListItem =
  | { kind: 'event'; event: MarketEventNode }
  | {
      kind: 'group';
      groupId: string;
      label: string;
      memberIds: string[];
      triggerCount: number;
      children: MarketEventNode[];
    };

/** Signed percent for the compact row. Prefer the linked price move, then the 24h BTC move. */
export function eventPanelChangePct(
  event: Pick<MarketEventNode, 'priceMoves' | 'btcMove24hPct'>
): number | null {
  for (const move of event.priceMoves ?? []) {
    if (move.priceDeltaPct != null && Number.isFinite(move.priceDeltaPct)) return move.priceDeltaPct;
  }
  if (event.btcMove24hPct != null && Number.isFinite(event.btcMove24hPct)) return event.btcMove24hPct;
  return null;
}

function groupForEvent(
  eventId: string,
  groups: readonly EventGroupMembership[]
): EventGroupMembership | null {
  const matches = groups.filter((group) => group.memberIds.includes(eventId) && group.memberIds.length >= 2);
  if (matches.length === 0) return null;
  return [...matches].sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;
}

/**
 * Build date sections for the side list.
 * A group with two or more visible members becomes one header. Children stay
 * hidden until the reader opens the arrow. The header sits on the latest
 * member's Eastern day.
 */
export function buildEventPanelSections(
  events: readonly MarketEventNode[],
  groups: readonly EventGroupMembership[]
): EventPanelDaySection[] {
  const sorted = [...events].sort((a, b) => b.timestampMs - a.timestampMs);
  const byId = new Map(sorted.map((event) => [event.id, event]));
  const placed = new Set<string>();
  const sections = new Map<string, EventPanelListItem[]>();
  const counts = new Map<string, number>();

  const ensureDay = (day: string) => {
    if (!sections.has(day)) sections.set(day, []);
    return sections.get(day)!;
  };

  for (const event of sorted) {
    const day = eventEasternDate(event);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }

  for (const event of sorted) {
    if (placed.has(event.id)) continue;
    const group = groupForEvent(event.id, groups);
    const children = group
      ? group.memberIds
          .map((id) => byId.get(id))
          .filter((member): member is MarketEventNode => member != null)
          .sort((a, b) => b.timestampMs - a.timestampMs)
      : [];
    if (group && children.length >= 2) {
      for (const child of children) placed.add(child.id);
      const day = eventEasternDate(children[0]!);
      ensureDay(day).push({
        kind: 'group',
        groupId: group.id,
        label: group.shortText || moverShortText(children[0]!),
        memberIds: children.map((child) => child.id),
        triggerCount: children.length,
        children,
      });
      continue;
    }
    placed.add(event.id);
    ensureDay(eventEasternDate(event)).push({ kind: 'event', event });
  }

  return [...counts.keys()]
    .sort((a, b) => b.localeCompare(a))
    .map((day) => ({
      day,
      eventCount: counts.get(day) ?? 0,
      items: sections.get(day) ?? [],
    }))
    .filter((section) => section.items.length > 0);
}

/** Every event under a day: group members and standalone rows. */
export function dayPlotEventIds(section: EventPanelDaySection): string[] {
  const ids: string[] = [];
  for (const item of section.items) {
    if (item.kind === 'group') ids.push(...item.memberIds);
    else ids.push(item.event.id);
  }
  return ids;
}

/** Window that covers every listed event, with a small pad on each side. */
export function windowCoveringEvents(
  events: readonly Pick<MarketEventNode, 'timestampMs'>[],
  padMs = 6 * 60 * 60 * 1000
): { minMs: number; maxMs: number } | null {
  const times = events.map((event) => event.timestampMs).filter((value) => Number.isFinite(value));
  if (times.length === 0) return null;
  const minMs = Math.min(...times);
  const maxMs = Math.max(...times);
  return { minMs: minMs - padMs, maxMs: Math.max(maxMs + padMs, minMs + padMs) };
}
