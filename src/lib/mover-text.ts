/** Compact mover copy for cards, lists, charts, and the network graph. */

export interface MoverTextSource {
  id?: string;
  title: string;
  shortLabel: string;
  summary: string;
}

/** Fallback length when `short_text` is missing. Matches the movers headline cap. */
export const MISSING_SHORT_TEXT_MAX = 80;

/**
 * Truncate at a word boundary and append an ellipsis.
 * A single token longer than `maxChars` is cut at the limit.
 */
export function truncateMoverText(text: string, maxChars = MISSING_SHORT_TEXT_MAX): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  const slice = trimmed.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  const stem = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trimEnd();
  return `${stem}…`;
}

/**
 * Short label shown on cards, the event feed, chart markers, and graph nodes.
 * Uses `title` (`movers.short_text`) verbatim. When that is missing, truncates
 * the full text at a word boundary. Does not rewrite either string.
 */
export function moverShortText(event: MoverTextSource): string {
  const title = event.title.trim();
  if (title) return title;
  const label = event.shortLabel.trim();
  if (label) return label;
  return truncateMoverText(event.summary);
}

/** Full mover text (`long_text`), verbatim. Falls back to the short label. */
export function moverLongText(event: MoverTextSource): string {
  const summary = event.summary.trim();
  if (summary) return summary;
  return moverShortText(event);
}

/** True when expanding would reveal text that is not already on screen. */
export function moverTextCanExpand(event: MoverTextSource): boolean {
  const short = moverShortText(event);
  const long = moverLongText(event);
  return Boolean(long) && long !== short;
}

/** Chart and graph tooltips stay on the short label. */
export function moverShortTooltip(event: MoverTextSource): string | undefined {
  const short = moverShortText(event);
  return short || undefined;
}
