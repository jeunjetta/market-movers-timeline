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
 * Wrap a card title onto at most `maxLines` lines. Truncate only when the text
 * still overflows the last line. The source string is not rewritten.
 */
export function wrapCardTitleLines(
  text: string,
  maxLineChars: number,
  maxLines = 2
): string[] {
  const limit = Math.max(1, maxLineChars);
  const lineCap = Math.max(1, maxLines);
  const trimmed = text.trim();
  if (!trimmed) return [''];

  const words = trimmed.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const candidate = current ? `${current} ${word}` : word;
    const lastLine = lines.length === lineCap - 1;
    if (candidate.length <= limit || !current) {
      current = candidate;
      if (lastLine && i < words.length - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        lines.push(truncateCardText(rest, limit));
        return lines;
      }
      continue;
    }
    lines.push(truncateCardText(current, limit));
    current = word;
    if (lines.length === lineCap) {
      const rest = [current, ...words.slice(i + 1)].join(' ');
      lines[lineCap - 1] = truncateCardText(`${lines[lineCap - 1]!.replace(/…$/, '')} ${rest}`, limit);
      return lines;
    }
  }
  if (current) lines.push(truncateCardText(current, limit));
  return lines.length > 0 ? lines : [''];
}

/**
 * Wrap a card title onto at most two lines. Truncate only when the text still
 * overflows the second line.
 */
export function wrapCardTitle(text: string, maxLineChars: number): [string, string | null] {
  const lines = wrapCardTitleLines(text, maxLineChars, 2);
  return [lines[0] ?? '', lines[1] ?? null];
}
