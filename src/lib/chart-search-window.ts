export interface ChartTimeWindow {
  minMs: number;
  maxMs: number;
}

export interface ChartSearchBounds {
  liveCutoffMs: number;
  upcomingStartMs: number;
  liveEndMs: number;
}

const DAY_MS = 86400 * 1000;

/**
 * Time window that frames the events matching the current search.
 * Upcoming-only matches stay after the live cutoff so the BTC curve is not a sliver.
 * Historical matches stay inside the live candle range.
 */
export function searchChartWindow(
  events: readonly { timestampMs: number }[],
  bounds: ChartSearchBounds
): ChartTimeWindow | null {
  if (events.length === 0) return null;

  let minT = events[0]!.timestampMs;
  let maxT = events[0]!.timestampMs;
  for (const event of events) {
    if (event.timestampMs < minT) minT = event.timestampMs;
    if (event.timestampMs > maxT) maxT = event.timestampMs;
  }

  const allUpcoming = minT > bounds.liveCutoffMs;
  const allOccurred = maxT <= bounds.liveCutoffMs;
  const minPadDays = allUpcoming ? 5 : 2;
  const pad = Math.max(minPadDays * DAY_MS, (maxT - minT) * 0.14);
  let nextMin = minT - pad;
  let nextMax = maxT + pad;

  if (allUpcoming) {
    nextMin = Math.max(bounds.upcomingStartMs, nextMin);
  } else if (allOccurred) {
    nextMax = Math.min(bounds.liveEndMs, nextMax);
  }

  return { minMs: nextMin, maxMs: nextMax };
}
