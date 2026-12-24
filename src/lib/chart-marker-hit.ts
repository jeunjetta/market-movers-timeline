/**
 * Touch targets for landing-chart event dots.
 * The left-most marker sits on the plot edge, so a centred 24px button is
 * clipped by overflow and cannot be tapped. Keep a 44px target fully inside
 * the canvas.
 */

export const MARKER_HIT_PX = 44;

export interface MarkerHitBox {
  left: number;
  top: number;
  size: number;
}

/** Place a square hit target around (x, y), clamped inside the plot. */
export function markerHitBox(
  x: number,
  y: number,
  plotWidth: number,
  plotHeight: number,
  hitPx: number = MARKER_HIT_PX
): MarkerHitBox {
  const size = Math.max(1, hitPx);
  const width = Math.max(size, plotWidth);
  const height = Math.max(size, plotHeight);
  const left = Math.max(0, Math.min(x - size / 2, width - size));
  const top = Math.max(0, Math.min(y - size / 2, height - size));
  return { left, top, size };
}

/** True when the marker centre is close enough to the plot to keep a target. */
export function markerIsOnPlot(x: number, plotWidth: number, slackPx: number = MARKER_HIT_PX / 2): boolean {
  return Number.isFinite(x) && x >= -slackPx && x <= plotWidth + slackPx;
}

/**
 * Keep a marker centre inside the plot. A close at the edge of the price
 * scale can land a few pixels past the canvas, so a tap hits the chart
 * instead of the dot.
 */
export function clampMarkerY(y: number, plotHeight: number, insetPx: number = 8): number {
  if (!Number.isFinite(y)) return insetPx;
  if (!Number.isFinite(plotHeight) || plotHeight <= 0) return Math.max(insetPx, y);
  const inset = Math.min(Math.max(0, insetPx), plotHeight / 2);
  return Math.min(Math.max(inset, y), plotHeight - inset);
}

export interface MarkerPoint {
  x: number;
  y: number;
}

export interface MarkerTarget extends MarkerPoint {
  id: string;
}

/**
 * Hit boxes for every plotted marker. Isolated dots keep a 44px target.
 * Nearby dots shrink so one target does not cover another marker's centre.
 * The left-most dot keeps a 44px target so the plot edge stays tappable;
 * a tap still resolves to the nearest dot centre.
 */
export function markerHitBoxes(
  markers: readonly MarkerPoint[],
  plotWidth: number,
  plotHeight: number,
  hitPx: number = MARKER_HIT_PX
): MarkerHitBox[] {
  let leftmost = 0;
  for (let index = 1; index < markers.length; index += 1) {
    if (markers[index]!.x < markers[leftmost]!.x) leftmost = index;
  }
  return markers.map((marker, index) => {
    let size = hitPx;
    if (index !== leftmost) {
      for (let other = 0; other < markers.length; other += 1) {
        if (other === index) continue;
        const neighbour = markers[other]!;
        const dist = Math.hypot(marker.x - neighbour.x, marker.y - neighbour.y);
        if (dist > 0) size = Math.min(size, Math.max(1, Math.floor(dist)));
      }
    }
    return markerHitBox(marker.x, marker.y, plotWidth, plotHeight, size);
  });
}

/**
 * Touch clicks can be retargeted a few pixels toward a neighbour.
 * The pointer-up point is where the finger actually lifted.
 */
export function markerTapPoint(
  pointerUpX: number | null,
  pointerUpY: number | null,
  clickX: number,
  clickY: number
): { x: number; y: number } {
  if (
    pointerUpX !== null &&
    pointerUpY !== null &&
    Number.isFinite(pointerUpX) &&
    Number.isFinite(pointerUpY)
  ) {
    return { x: pointerUpX, y: pointerUpY };
  }
  return { x: clickX, y: clickY };
}

/**
 * Resolve a tap to the marker whose centre is nearest, when that centre is
 * within `radiusPx`. Enlarged hit boxes never win over a closer dot.
 */
export function nearestMarkerId(
  x: number,
  y: number,
  markers: readonly MarkerTarget[],
  radiusPx: number = MARKER_HIT_PX
): string | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radiusPx) || radiusPx < 0) {
    return null;
  }
  let bestId: string | null = null;
  let bestDist = radiusPx;
  for (const marker of markers) {
    const dist = Math.hypot(x - marker.x, y - marker.y);
    if (dist > radiusPx) continue;
    if (bestId === null || dist < bestDist) {
      bestDist = dist;
      bestId = marker.id;
    }
  }
  return bestId;
}
