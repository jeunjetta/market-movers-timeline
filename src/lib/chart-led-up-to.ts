/**
 * Events that led up to a selected mover (#176).
 * Public dataset rows only: staged nodes and dangling edges are already gone.
 */

import type { EventGroupMembership, MarketGraphEdge } from '../types/market-graph';

export interface LedUpToEvent {
  id: string;
  timestampMs: number;
}

const CAUSE_EDGE_TYPES = new Set(['triggered_by', 'contributes_to']);

/**
 * Cause id when `selectedId` is the effect of a triggered_by or contributes_to edge.
 * Both stored directions are accepted: the later event is treated as the effect
 * when timestamps are known, otherwise contributes_to uses to=effect and
 * triggered_by uses from=effect.
 */
export function causeIdIfSelectedIsEffect(
  edge: Pick<MarketGraphEdge, 'source' | 'target' | 'type'>,
  selectedId: string,
  selectedMs: number,
  otherMs: number | null
): string | null {
  if (!CAUSE_EDGE_TYPES.has(edge.type)) return null;
  if (edge.source !== selectedId && edge.target !== selectedId) return null;
  const otherId = edge.source === selectedId ? edge.target : edge.source;
  if (otherMs !== null && Number.isFinite(otherMs) && Number.isFinite(selectedMs)) {
    return otherMs <= selectedMs ? otherId : null;
  }
  if (edge.type === 'contributes_to') {
    return edge.target === selectedId ? edge.source : null;
  }
  return edge.source === selectedId ? edge.target : null;
}

function isUmbrellaEvent(eventId: string, groups: readonly EventGroupMembership[]): boolean {
  if (eventId.includes('umbrella')) return true;
  return groups.some((group) => group.id === eventId);
}

/**
 * Linked earlier causes of `selectedId`, plus earlier members of any event
 * group the selection belongs to when the selection is an umbrella or major
 * event. The selected event itself is omitted. Order is time, then id.
 */
export function ledUpToEvents<T extends LedUpToEvent>(
  selectedId: string | null,
  events: readonly T[],
  edges: readonly MarketGraphEdge[],
  eventGroups: readonly EventGroupMembership[] = []
): T[] {
  if (!selectedId) return [];
  const byId = new Map(events.map((event) => [event.id, event]));
  const selected = byId.get(selectedId);
  if (!selected || !Number.isFinite(selected.timestampMs)) return [];

  const ids = new Set<string>();
  for (const edge of edges) {
    const otherId = edge.source === selectedId ? edge.target : edge.target === selectedId ? edge.source : null;
    if (!otherId) continue;
    const other = byId.get(otherId);
    const causeId = causeIdIfSelectedIsEffect(
      edge,
      selectedId,
      selected.timestampMs,
      other && Number.isFinite(other.timestampMs) ? other.timestampMs : null
    );
    if (causeId && byId.has(causeId) && causeId !== selectedId) ids.add(causeId);
  }

  const memberOfSelected = eventGroups.filter((group) => group.memberIds.includes(selectedId));
  const showMembers = isUmbrellaEvent(selectedId, eventGroups) || memberOfSelected.length > 0;
  if (showMembers) {
    for (const group of memberOfSelected) {
      for (const memberId of group.memberIds) {
        if (memberId === selectedId) continue;
        const member = byId.get(memberId);
        if (!member || !Number.isFinite(member.timestampMs)) continue;
        if (member.timestampMs <= selected.timestampMs) ids.add(memberId);
      }
    }
  }

  return [...ids]
    .map((id) => byId.get(id)!)
    .sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id));
}
