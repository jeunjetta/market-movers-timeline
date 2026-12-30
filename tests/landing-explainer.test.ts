import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isGreenOrTeal, isOrangeOrYellow } from '../src/lib/chrome-palette.js';
import {
  LANDING_EXPLAINER_MORE,
  LANDING_EXPLAINER_PARAGRAPH,
  LANDING_EXPLAINER_READ_MORE,
} from '../src/lib/landing-explainer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

describe('landing explainer (#189)', () => {
  it('keeps a short plain-language paragraph covering volatility, mixed causes, and the timeline', () => {
    const sentences = LANDING_EXPLAINER_PARAGRAPH.split(/(?<=\.)\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 4, `expected 2–4 sentences, got ${sentences.length}`);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /random and volatile/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /several causes at once/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /manipulation/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /rumour/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /panic selling/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /what moved first/i);
    assert.match(LANDING_EXPLAINER_PARAGRAPH, /what moved together/i);
    assert.equal(/!/.test(LANDING_EXPLAINER_PARAGRAPH), false);
    assert.ok(LANDING_EXPLAINER_MORE.length > 20);
    assert.equal(LANDING_EXPLAINER_READ_MORE, 'Read more');
  });

  it('puts the explainer markup and styles in the instant index.html shell', () => {
    const html = read('index.html');
    const rootBlock = html.match(/<div id="root">([\s\S]*?)<\/div>\s*<script/)?.[1] ?? '';
    assert.ok(html.includes('<style'), 'explainer styles must live in index.html');
    assert.ok(rootBlock.includes('id="landing-explainer"'));
    assert.ok(rootBlock.includes(LANDING_EXPLAINER_PARAGRAPH));
    assert.ok(rootBlock.includes(LANDING_EXPLAINER_MORE));
    assert.ok(rootBlock.includes(LANDING_EXPLAINER_READ_MORE));
    assert.ok(rootBlock.includes('<details'));
    const hexes = html.match(/#[0-9A-Fa-f]{6}/g) ?? [];
    for (const hex of hexes) {
      assert.equal(isGreenOrTeal(hex), false, `index.html hex ${hex} must not be green/teal`);
      assert.equal(isOrangeOrYellow(hex), false, `index.html hex ${hex} must not be orange/yellow`);
    }
  });

  it('reuses the same copy in the React landing shell so the text does not swap after load', () => {
    const app = read('src/App.tsx');
    const shell = read('src/components/WorkspaceLoadingShell.tsx');
    const component = read('src/components/LandingExplainer.tsx');
    assert.ok(app.includes('LandingExplainer'));
    assert.ok(shell.includes('LandingExplainer'));
    assert.ok(component.includes('LANDING_EXPLAINER_PARAGRAPH'));
    assert.ok(component.includes('LANDING_EXPLAINER_MORE'));
    assert.ok(component.includes('id="landing-explainer"') || component.includes("id='landing-explainer'"));
  });
});
