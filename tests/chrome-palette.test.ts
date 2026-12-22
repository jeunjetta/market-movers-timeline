import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CHROME_PALETTE,
  CHROME_SURFACE_TOKENS,
  CHROME_TEXT_TOKENS,
  chromeContrastPairs,
  chromeTokenEntries,
  contrastRatio,
  isGreenOrTeal,
  isOrangeOrYellow,
  readableTextOn,
} from '../src/lib/chrome-palette.js';
import { CATEGORY_GROUPS, CATEGORY_META } from '../src/types/market-graph.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveBadgeColour(expression: string, fill: string): string {
  const value = expression.trim();
  if (value === 'cat.color') return fill;
  if (value === 'readableTextOn(cat.color)') return readableTextOn(fill);
  const hex = value.match(/^['"](#[0-9A-Fa-f]{3,8})['"]$/);
  if (hex) return hex[1]!;
  if (value === "'white'" || value === '"white"' || value.includes('chrome-on-brand')) {
    return CHROME_PALETTE.onBrand;
  }
  throw new Error(`Unrecognised selected badge colour: ${value}`);
}

describe('chrome palette', () => {
  it('defines every chrome colour as a hex token', () => {
    for (const [name, hex] of chromeTokenEntries()) {
      assert.match(hex, /^#[0-9A-Fa-f]{6}$/, name);
    }
    assert.equal(CHROME_PALETTE.brand, '#2546A6');
    assert.equal(CHROME_PALETTE.loss, '#BE123C');
    for (const [, hex] of chromeTokenEntries()) {
      assert.equal(['#FB7185', '#FDA4AF', '#FECDD3', '#2DD4BF', '#5EEAD4', '#4ADE80', '#6EE7B7'].includes(hex), false);
    }
  });

  it('keeps chrome tokens free of green and teal', () => {
    for (const [name, hex] of chromeTokenEntries()) {
      assert.equal(isGreenOrTeal(hex), false, `${name} ${hex} reads as green or teal`);
    }
    const css = fs.readFileSync(path.join(root, 'src', 'index.css'), 'utf8');
    const hexes = css.match(/#[0-9A-Fa-f]{3,8}/g) ?? [];
    for (const hex of hexes) {
      assert.equal(isGreenOrTeal(hex), false, `chrome css ${hex} reads as green or teal`);
    }
    assert.equal(/\b(?:bg|text|border|ring|from|to|via)-(?:green|teal|emerald|lime|cyan)-/.test(css), false);
  });

  it('keeps chrome tokens free of orange and yellow', () => {
    for (const [name, hex] of chromeTokenEntries()) {
      assert.equal(isOrangeOrYellow(hex), false, `${name} ${hex} reads as orange or yellow`);
    }
    const css = fs.readFileSync(path.join(root, 'src', 'index.css'), 'utf8');
    const hexes = css.match(/#[0-9A-Fa-f]{3,8}/g) ?? [];
    for (const hex of hexes) {
      assert.equal(isOrangeOrYellow(hex), false, `chrome css ${hex} reads as orange or yellow`);
    }
    assert.equal(/\b(?:bg|text|border|ring|from|to|via)-(?:orange|yellow|amber)-/.test(css), false);
  });

  it('meets WCAG AA contrast for chrome text and UI tokens', () => {
    for (const text of CHROME_TEXT_TOKENS) {
      if (text === 'onBrand') {
        assert.ok(contrastRatio(CHROME_PALETTE.onBrand, CHROME_PALETTE.brand) >= 4.5);
        assert.ok(contrastRatio(CHROME_PALETTE.onBrand, CHROME_PALETTE.loss) >= 4.5);
        continue;
      }
      for (const surface of CHROME_SURFACE_TOKENS) {
        const ratio = contrastRatio(CHROME_PALETTE[text], CHROME_PALETTE[surface]);
        assert.ok(ratio >= 4.5, `${text} on ${surface} is ${ratio.toFixed(2)}`);
      }
    }
    for (const surface of CHROME_SURFACE_TOKENS) {
      assert.ok(contrastRatio(CHROME_PALETTE.line, CHROME_PALETTE[surface]) >= 3);
      assert.ok(contrastRatio(CHROME_PALETTE.brandBorder, CHROME_PALETTE[surface]) >= 3);
      assert.ok(contrastRatio(CHROME_PALETTE.focus, CHROME_PALETTE[surface]) >= 3);
    }
  });

  it('keeps every text/background pair at 4.5:1 across default, hover, selected, active, and disabled states', () => {
    const categoryFills = [
      ...Object.values(CATEGORY_META).map((category) => category.color),
      ...CATEGORY_GROUPS.map((group) => group.color),
      '#B9CBF8',
    ];
    const pairs = chromeContrastPairs(categoryFills);
    const states = new Set(pairs.map((entry) => entry.state));
    for (const state of ['default', 'hover', 'selected', 'active', 'disabled'] as const) {
      assert.equal(states.has(state), true, `missing ${state} contrast pairs`);
    }
    for (const entry of pairs) {
      const ratio = contrastRatio(entry.fg, entry.bg);
      assert.ok(ratio >= 4.5, `${entry.name} (${entry.state}) is ${ratio.toFixed(2)}`);
    }
    assert.equal(readableTextOn('#B9CBF8'), CHROME_PALETTE.bg);
    assert.ok(contrastRatio(readableTextOn('#B9CBF8'), '#B9CBF8') >= 4.5);
    assert.equal(readableTextOn('#BE123C'), CHROME_PALETTE.onBrand);
  });

  it('keeps the selected catalyst badge colours in MarketTimeline at 4.5:1', () => {
    const source = fs.readFileSync(path.join(root, 'src', 'components', 'MarketTimeline.tsx'), 'utf8');
    const badge = source.match(
      /backgroundColor:\s*isSelected \? ([^:\n]+)\s*:[\s\S]*?color:\s*isSelected \? ([^:\n]+)\s*:/
    );
    assert.ok(badge, 'MarketTimeline selected catalyst badge colours are missing');
    const fills = [...new Set([...Object.values(CATEGORY_META).map((category) => category.color), '#B9CBF8'])];
    for (const fill of fills) {
      const background = resolveBadgeColour(badge[1]!, fill);
      const foreground = resolveBadgeColour(badge[2]!, fill);
      const ratio = contrastRatio(foreground, background);
      assert.ok(ratio >= 4.5, `selected badge ${foreground} on ${background} is ${ratio.toFixed(2)}`);
    }
  });

  it('flags known green and teal samples and ignores blue-grey chrome', () => {
    assert.equal(isGreenOrTeal('#0F766E'), true);
    assert.equal(isGreenOrTeal('#15803D'), true);
    assert.equal(isGreenOrTeal('#047857'), true);
    assert.equal(isGreenOrTeal('#1E242C'), false);
    assert.equal(isGreenOrTeal('#2546A6'), false);
    assert.equal(isGreenOrTeal('#BE123C'), false);
    assert.equal(isGreenOrTeal('nope'), false);
    assert.equal(isGreenOrTeal('#0f7'), true);
    assert.ok(contrastRatio('#fff', '#000') > 20);
    assert.ok(contrastRatio('#fff', '#0f7') > 1);
  });

  it('flags known orange and yellow samples and ignores chrome and crimson', () => {
    assert.equal(isOrangeOrYellow('#F59E0B'), true);
    assert.equal(isOrangeOrYellow('#EAB308'), true);
    assert.equal(isOrangeOrYellow('#F97316'), true);
    assert.equal(isOrangeOrYellow('#fc0'), true);
    assert.equal(isOrangeOrYellow('#1E242C'), false);
    assert.equal(isOrangeOrYellow('#2546A6'), false);
    assert.equal(isOrangeOrYellow('#BE123C'), false);
    assert.equal(isOrangeOrYellow('#0F766E'), false);
    assert.equal(isOrangeOrYellow('nope'), false);
  });
});
