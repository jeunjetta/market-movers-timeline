/** Pan, pinch, and zoom limits for the knowledge-graph canvas. */

export const GRAPH_ZOOM_MIN = 0.55;
export const GRAPH_ZOOM_MAX = 1.6;
export const GRAPH_ZOOM_MAX_NARROW = 2.8;
export const GRAPH_ZOOM_STEP = 0.15;
export const GRAPH_PAN_CLICK_SLOP_PX = 6;

export function graphZoomMax(narrow: boolean): number {
  return narrow ? GRAPH_ZOOM_MAX_NARROW : GRAPH_ZOOM_MAX;
}

export function clampGraphZoom(zoom: number, narrow: boolean): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(graphZoomMax(narrow), Math.max(GRAPH_ZOOM_MIN, zoom));
}

export function stepGraphZoom(zoom: number, direction: 1 | -1, narrow: boolean): number {
  return clampGraphZoom(Number((zoom + direction * GRAPH_ZOOM_STEP).toFixed(2)), narrow);
}

export function pointerDistance(
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Scale zoom from a two-pointer pinch. A zero start distance leaves zoom unchanged. */
export function pinchGraphZoom(
  startZoom: number,
  startDistance: number,
  nextDistance: number,
  narrow: boolean
): number {
  if (!(startDistance > 0) || !Number.isFinite(nextDistance)) {
    return clampGraphZoom(startZoom, narrow);
  }
  return clampGraphZoom(startZoom * (nextDistance / startDistance), narrow);
}

export function graphPanMoved(
  startX: number,
  startY: number,
  nextX: number,
  nextY: number,
  slopPx = GRAPH_PAN_CLICK_SLOP_PX
): boolean {
  return Math.hypot(nextX - startX, nextY - startY) > slopPx;
}
