/**
 * Page chrome tokens: backgrounds, surfaces, buttons, nav, borders, and text.
 * Chart series, markers, up/down moves, and edge types keep their own data palettes.
 */

export const CHROME_PALETTE = {
  bg: '#1E242C',
  surface: '#252C36',
  raised: '#2A313B',
  inset: '#1A2028',
  line: '#8B9AAB',
  ink: '#F3F6FA',
  muted: '#C5D0DC',
  brand: '#2546A6',
  brandHover: '#1B347C',
  brandSoft: '#3D5FBF',
  brandBorder: '#9BB4F0',
  link: '#B9CBF8',
  focus: '#C5D4FA',
  gain: '#B9CBF8',
  loss: '#BE123C',
  onBrand: '#FFFFFF',
} as const;

export type ChromeToken = keyof typeof CHROME_PALETTE;

export const CHROME_TEXT_TOKENS: readonly ChromeToken[] = ['ink', 'muted', 'link', 'gain', 'onBrand'];

export const CHROME_SURFACE_TOKENS: readonly ChromeToken[] = ['bg', 'surface', 'raised', 'inset'];

export const CHROME_FILL_TOKENS: readonly ChromeToken[] = ['brand', 'brandHover', 'brandSoft', 'loss'];

export interface ContrastPair {
  name: string;
  fg: string;
  bg: string;
  state: 'default' | 'hover' | 'selected' | 'active' | 'disabled';
}

/** Pick gunmetal or white text so a dynamic badge fill stays at WCAG AA. */
export function readableTextOn(background: string): string {
  const dark = CHROME_PALETTE.bg;
  const light = CHROME_PALETTE.onBrand;
  return contrastRatio(dark, background) >= contrastRatio(light, background) ? dark : light;
}

function pair(
  name: string,
  fg: string,
  bg: string,
  state: ContrastPair['state']
): ContrastPair {
  return { name, fg, bg, state };
}

/** Every chrome text/background pair the UI paints, including interaction states. */
export function chromeContrastPairs(categoryFills: readonly string[] = []): ContrastPair[] {
  const pairs: ContrastPair[] = [];
  for (const text of CHROME_TEXT_TOKENS) {
    for (const surface of CHROME_SURFACE_TOKENS) {
      pairs.push(pair(`${text} on ${surface}`, CHROME_PALETTE[text], CHROME_PALETTE[surface], 'default'));
    }
  }
  for (const fill of CHROME_FILL_TOKENS) {
    pairs.push(pair(`onBrand on ${fill}`, CHROME_PALETTE.onBrand, CHROME_PALETTE[fill], 'default'));
  }
  pairs.push(
    pair('hover ink on raised', CHROME_PALETTE.ink, CHROME_PALETTE.raised, 'hover'),
    pair('hover muted on raised', CHROME_PALETTE.muted, CHROME_PALETTE.raised, 'hover'),
    pair('hover link on raised', CHROME_PALETTE.link, CHROME_PALETTE.raised, 'hover'),
    pair('hover onBrand on brandHover', CHROME_PALETTE.onBrand, CHROME_PALETTE.brandHover, 'hover'),
    pair('hover onBrand on brand', CHROME_PALETTE.onBrand, CHROME_PALETTE.brand, 'hover'),
    pair('selected onBrand on brand', CHROME_PALETTE.onBrand, CHROME_PALETTE.brand, 'selected'),
    pair('selected ink on raised', CHROME_PALETTE.ink, CHROME_PALETTE.raised, 'selected'),
    pair('active onBrand on brand', CHROME_PALETTE.onBrand, CHROME_PALETTE.brand, 'active'),
    pair('active onBrand on brandHover', CHROME_PALETTE.onBrand, CHROME_PALETTE.brandHover, 'active'),
    pair('disabled muted on raised', CHROME_PALETTE.muted, CHROME_PALETTE.raised, 'disabled'),
    pair('disabled ink on surface', CHROME_PALETTE.ink, CHROME_PALETTE.surface, 'disabled'),
    pair('unselected badge ink on surface', CHROME_PALETTE.ink, CHROME_PALETTE.surface, 'default'),
    pair('placeholder muted on inset', CHROME_PALETTE.muted, CHROME_PALETTE.inset, 'default'),
    pair('placeholder muted on surface', CHROME_PALETTE.muted, CHROME_PALETTE.surface, 'default'),
    pair('focus ink on surface', CHROME_PALETTE.ink, CHROME_PALETTE.surface, 'active'),
    pair('network negative metric on surface', '#FDA4AF', CHROME_PALETTE.surface, 'default'),
    pair('network negative metric on raised', '#FDA4AF', CHROME_PALETTE.raised, 'default')
  );
  for (const fill of categoryFills) {
    pairs.push(
      pair(`selected badge on ${fill}`, readableTextOn(fill), fill, 'selected')
    );
  }
  return pairs;
}

function channel(hex: string, start: number): number {
  return parseInt(hex.slice(start, start + 2), 16);
}

function linearize(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const normalized = hex.trim().replace('#', '');
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : normalized;
  const r = linearize(channel(full, 0));
  const g = linearize(channel(full, 2));
  const b = linearize(channel(full, 4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function parseHex(hex: string): [number, number, number] | null {
  const normalized = hex.trim().replace('#', '');
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : normalized.slice(0, 6);
  if (!/^[0-9A-Fa-f]{6}$/.test(full)) return null;
  return [channel(full, 0), channel(full, 2), channel(full, 4)];
}

function hueDegrees(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 0;
  let hue = 0;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

/** True when a colour reads as green, teal, cyan, lime, or emerald. */
export function isGreenOrTeal(hex: string): boolean {
  const rgb = parseHex(hex);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 18) return false;
  // Green channel dominates, including teal/cyan where blue is also high.
  return g > r + 12 && g >= b - 8;
}

/** True when a colour reads as orange or yellow. */
export function isOrangeOrYellow(hex: string): boolean {
  const rgb = parseHex(hex);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 18) return false;
  const hue = hueDegrees(r, g, b);
  return hue >= 20 && hue <= 70;
}

export function chromeTokenEntries(): Array<[ChromeToken, string]> {
  return Object.entries(CHROME_PALETTE) as Array<[ChromeToken, string]>;
}
