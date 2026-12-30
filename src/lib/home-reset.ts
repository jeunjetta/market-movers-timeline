/**
 * Pure state and URL helpers for returning to the clean home view (#194).
 *
 * Clicking the top-left MarketMovers brand link clears the selected event,
 * resets all workspace/chart filters, and returns the browser URL to bare `/`.
 */

import { EMPTY_CHART_INDICATORS, type ChartIndicatorState } from './chart-url-state.js';

export const HOME_PATH = '/';

export interface HomeResetState {
  view: 'split';
  selectedEventId: null;
  deepLinkEventId: null;
  windowAnchorMs: null;
  chartFollowsSelection: false;
  heldEventTicker: null;
  restoredTicker: null;
  searchQuery: '';
  categoryGroup: 'all';
  statusFilter: 'all';
  assetFilter: 'BTC/USD';
  chartIndicators: ChartIndicatorState;
  overlayPref: null;
  selectedEntityName: null;
  selectedDate: null;
  hoveredEventId: null;
  compareEventIds: string[];
}

export function createHomeResetState(): HomeResetState {
  return {
    view: 'split',
    selectedEventId: null,
    deepLinkEventId: null,
    windowAnchorMs: null,
    chartFollowsSelection: false,
    heldEventTicker: null,
    restoredTicker: null,
    searchQuery: '',
    categoryGroup: 'all',
    statusFilter: 'all',
    assetFilter: 'BTC/USD',
    chartIndicators: { ...EMPTY_CHART_INDICATORS },
    overlayPref: null,
    selectedEntityName: null,
    selectedDate: null,
    hoveredEventId: null,
    compareEventIds: [],
  };
}

export interface DatasetSelectionResolutionInput {
  previousEventId: string | null;
  urlEventId: string | null;
  eventIds: ReadonlySet<string>;
  selectionClearedByUser: boolean;
  defaultEventId: string | null;
  /**
   * True while `/` is still showing the automatic landing row and the reader
   * has not picked an event. Fresh data then recomputes the latest past event.
   */
  landingSelectionPending?: boolean;
}

/**
 * Decide which event remains selected after a dataset fetch or SSE push.
 * A `?event=` deep link wins. Once the reader explicitly returns home / clears
 * selection with no URL event, live refreshes keep the selection empty instead
 * of re-picking a default row. While the plain `/` landing pick is still
 * pending, a newer latest past event replaces the cached landing row.
 */
export function resolveSelectedEventOnDatasetUpdate(
  input: DatasetSelectionResolutionInput
): string | null {
  const {
    previousEventId,
    urlEventId,
    eventIds,
    selectionClearedByUser,
    defaultEventId,
    landingSelectionPending = false,
  } = input;
  if (landingSelectionPending) {
    if (urlEventId && eventIds.has(urlEventId)) return urlEventId;
    if (selectionClearedByUser) return null;
    return defaultEventId;
  }
  if (previousEventId && eventIds.has(previousEventId)) return previousEventId;
  if (urlEventId && eventIds.has(urlEventId)) return urlEventId;
  if (selectionClearedByUser) return null;
  return defaultEventId;
}

export interface PrimaryClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** True only for an unmodified left click so Cmd/Ctrl/middle clicks still open a new tab. */
export function isPlainPrimaryClick(event: PrimaryClickLike): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export interface LocationLike {
  pathname: string;
  search: string;
  hash: string;
}

/** True when the current URL is not already bare `/` without query qualifiers or hash. */
export function needsHomeUrlNavigation(location: LocationLike): boolean {
  return location.pathname !== HOME_PATH || location.search !== '' || location.hash !== '';
}
