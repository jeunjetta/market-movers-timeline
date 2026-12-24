/**
 * Cluster landing-chart event dots that a finger cannot tell apart.
 * Dots closer than ~3px become one chip. Farther dots keep the #178
 * pointer-up nearest-centre hit-test, even when 44px targets overlap.
 */

import { MARKER_HIT_PX } from './chart-marker-hit.js';

/** Centre distance under which two dots read as one mark. */
export const CLUSTER_PX = 3;

export interface ClusterableMarker {
  id: string;
  x: number;
  y: number;
}

export interface MarkerCluster<T extends ClusterableMarker = ClusterableMarker> {
  id: string;
  members: T[];
  x: number;
  y: number;
}

/**
 * True when two dots are closer than ~3px. A finger on the 44px touch
 * target cannot tell those marks apart.
 */
export function markersShouldCluster(
  a: ClusterableMarker,
  b: ClusterableMarker,
  _plotWidth: number,
  _plotHeight: number,
  clusterPx: number = CLUSTER_PX,
  _hitPx: number = MARKER_HIT_PX
): boolean {
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  return Number.isFinite(dist) && dist <= clusterPx;
}

function clusterId(members: readonly ClusterableMarker[]): string {
  return `cluster:${members
    .map((member) => member.id)
    .slice()
    .sort()
    .join('|')}`;
}

/**
 * Group markers into clusters. A singleton stays its own group so the
 * pointer-up nearest-dot hit-test still applies.
 */
export function clusterChartMarkers<T extends ClusterableMarker>(
  markers: readonly T[],
  plotWidth: number,
  plotHeight: number,
  clusterPx: number = CLUSTER_PX,
  hitPx: number = MARKER_HIT_PX
): MarkerCluster<T>[] {
  const count = markers.length;
  if (count === 0) return [];
  const parent = Array.from({ length: count }, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let walk = index;
    while (parent[walk] !== root) {
      const next = parent[walk]!;
      parent[walk] = root;
      walk = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      if (markersShouldCluster(markers[i]!, markers[j]!, plotWidth, plotHeight, clusterPx, hitPx)) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, T[]>();
  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(markers[i]!);
    groups.set(root, list);
  }

  const clusters: MarkerCluster<T>[] = [];
  for (const members of groups.values()) {
    members.sort((a, b) => a.id.localeCompare(b.id));
    const x = members.reduce((sum, member) => sum + member.x, 0) / members.length;
    const y = members.reduce((sum, member) => sum + member.y, 0) / members.length;
    clusters.push({
      id: members.length === 1 ? members[0]!.id : clusterId(members),
      members,
      x,
      y,
    });
  }
  clusters.sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
  return clusters;
}
