export interface EventTitleSource {
  title: string;
  shortLabel: string;
  summary: string;
}

/**
 * The complete event sentence. Spreadsheet titles are often stored already
 * cut off with an ellipsis; the summary holds the rest of that sentence.
 */
export function fullEventTitle(event: EventTitleSource): string {
  const title = event.title.trim();
  const label = event.shortLabel.trim();
  const summary = event.summary.trim();
  const named = title.length >= label.length ? title : label;
  if (summary.length > named.length) return summary;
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
