import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  moverLongText,
  moverShortText,
  moverShortTooltip,
  moverTextCanExpand,
  truncateMoverText,
} from '../src/lib/mover-text.js';

const NSA_SHORT = 'NSA/CISA/ONCD joint statement';
const NSA_LONG =
  'NSA/CISA/ONCD joint statement on post-quantum cryptography and the path to superintelligence safeguards for public markets';

describe('mover short and long text', () => {
  it('returns short_text verbatim and does not rewrite it', () => {
    const event = {
      title: '  Fed holds rates  ',
      shortLabel: 'Fed holds rates',
      summary: 'The Federal Reserve held the funds rate and left the statement unchanged.',
    };
    assert.equal(moverShortText(event), 'Fed holds rates');
    assert.equal(moverLongText(event), event.summary);
    assert.equal(moverTextCanExpand(event), true);
    assert.equal(moverShortTooltip(event), 'Fed holds rates');
  });

  it('keeps a short_text that is already the full sentence', () => {
    const event = { title: NSA_LONG, shortLabel: NSA_LONG.slice(0, 42), summary: NSA_LONG };
    assert.equal(moverShortText(event), NSA_LONG);
    assert.equal(moverLongText(event), NSA_LONG);
    assert.equal(moverTextCanExpand(event), false);
  });

  it('truncates long_text at a word boundary when short_text is missing', () => {
    const event = {
      title: '  ',
      shortLabel: '',
      summary:
        'Desk note inside the default chart window covering the latest Coinbase session and the next scheduled catalyst',
    };
    const short = moverShortText(event);
    assert.equal(short.endsWith('…'), true);
    assert.equal(short.includes('scheduled catalyst'), false);
    assert.equal(event.summary.startsWith(short.slice(0, -1)), true);
    assert.equal(short.includes('  '), false);
    assert.equal(moverLongText(event), event.summary);
    assert.equal(moverTextCanExpand(event), true);
  });

  it('does not cut a short missing-text fallback that already fits', () => {
    assert.equal(truncateMoverText('Payrolls beat'), 'Payrolls beat');
    assert.equal(truncateMoverText('   '), '');
    assert.equal(moverShortText({ title: '', shortLabel: 'Oracle cash', summary: '' }), 'Oracle cash');
    assert.equal(moverLongText({ title: '', shortLabel: '', summary: '  ' }), '');
    assert.equal(moverShortTooltip({ title: '', shortLabel: '', summary: '' }), undefined);
  });

  it('cuts a single long token at the limit and keeps the source wording', () => {
    const token = 'A'.repeat(90);
    assert.equal(truncateMoverText(token, 80), `${'A'.repeat(80)}…`);
    const event = { title: NSA_SHORT, shortLabel: NSA_SHORT, summary: NSA_LONG };
    assert.equal(moverShortText(event), NSA_SHORT);
    assert.notEqual(moverShortText(event), NSA_LONG);
  });
});
