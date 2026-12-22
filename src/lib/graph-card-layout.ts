export interface GraphCardBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GraphViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_PAD = 36;

/** Tight SVG viewBox around the visible cards so the canvas is not mostly empty. */
export function fitGraphViewBox(
  cards: readonly GraphCardBox[],
  fallbackW = 960,
  fallbackH = 480,
  pad = 36
): GraphViewBox {
  if (cards.length === 0) return { x: 0, y: 0, w: fallbackW, h: fallbackH };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const card of cards) {
    minX = Math.min(minX, card.x - card.w / 2);
    minY = Math.min(minY, card.y - card.h / 2);
    maxX = Math.max(maxX, card.x + card.w / 2);
    maxY = Math.max(maxY, card.y + card.h / 2);
  }
  const inset = Number.isFinite(pad) && pad > 0 ? pad : DEFAULT_PAD;
  return {
    x: minX - inset,
    y: minY - inset,
    w: Math.max(160, maxX - minX + inset * 2),
    h: Math.max(120, maxY - minY + inset * 2),
  };
}

/** How many title characters fit on one card line at the given width. */
export function cardTitleLineChars(cardWidth: number, fontPx = 11.5): number {
  const inner = Math.max(40, cardWidth - 22);
  const glyph = Math.max(4, fontPx * 0.5);
  return Math.max(16, Math.floor(inner / glyph));
}

export function truncateCardText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Wrap a card title onto at most two lines. Truncate only when the text still
 * overflows the second line.
 */
export function wrapCardTitle(text: string, maxLineChars: number): [string, string | null] {
  const limit = Math.max(1, maxLineChars);
  if (text.length <= limit) return [text, null];
  const words = text.split(/\s+/).filter(Boolean);
  let line1 = '';
  let i = 0;
  while (i < words.length) {
    const candidate = line1 ? `${line1} ${words[i]}` : words[i]!;
    if (candidate.length <= limit || !line1) {
      line1 = candidate;
      i += 1;
    } else {
      break;
    }
  }
  const rest = words.slice(i).join(' ');
  if (!rest) return [truncateCardText(line1, limit), null];
  return [truncateCardText(line1, limit), truncateCardText(rest, limit)];
}
