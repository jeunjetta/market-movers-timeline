export interface EventTitleSource {
  title: string;
  shortLabel: string;
  summary: string;
}

/** Stem of a title that was stored already cut off, or null when it was not. */
function clippedStem(text: string): string | null {
  if (text.endsWith('…')) {
    const stem = text.slice(0, -1).trimEnd();
    return stem || null;
  }
  if (text.endsWith('...')) {
    const stem = text.slice(0, -3).trimEnd();
    return stem || null;
  }
  return null;
}

/**
 * The title to show. A stored ellipsis expands to the summary only when that
 * summary continues the same sentence. A separate description stays a description.
 */
export function fullEventTitle(event: EventTitleSource): string {
  const title = event.title.trim();
  const label = event.shortLabel.trim();
  const summary = event.summary.trim();
  const named = title || label;
  const stem = clippedStem(named);
  if (stem && summary.startsWith(stem) && summary.length > named.length) return summary;
  return named || summary;
}

/** Native tooltip when the on-screen string is shorter than the full title. */
export function eventTitleTooltip(
  visible: string,
  event: EventTitleSource
): string | undefined {
  const full = fullEventTitle(event);
  const shown = visible.trim();
  if (!full || full === shown) return undefined;
  return full;
}
