/**
 * Events plotted on the landing chart.
 * A search plots the matching rows (plus linked earlier causes). An empty
 * query keeps the windowed chart set.
 */

export function plottedChartEvents<T extends { id: string }>(
  searchQuery: string,
  windowEvents: readonly T[],
  matchEvents: readonly T[],
  ledUpToEvents: readonly T[] = []
): T[] {
  const source = searchQuery.trim() ? matchEvents : windowEvents;
  const byId = new Map<string, T>();
  for (const event of source) byId.set(event.id, event);
  for (const cause of ledUpToEvents) byId.set(cause.id, cause);
  return [...byId.values()];
}
