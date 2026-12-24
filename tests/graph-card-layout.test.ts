import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cardTitleLineChars,
  fitGraphViewBox,
  truncateCardText,
  wrapCardTitle,
  wrapCardTitleLines,
} from '../src/lib/graph-card-layout.js';

describe('fitGraphViewBox', () => {
  it('returns the fallback box when there are no cards', () => {
    assert.deepEqual(fitGraphViewBox([]), { x: 0, y: 0, w: 960, h: 480 });
  });

  it('fits a tight box around the visible cards instead of the full canvas', () => {
    const box = fitGraphViewBox(
      [
        { x: 165, y: 280, w: 280, h: 84 },
        { x: 530, y: 280, w: 300, h: 92 },
        { x: 895, y: 280, w: 280, h: 84 },
      ],
      1080,
      540,
      28
    );
    assert.ok(box.w < 1080);
    assert.ok(box.h < 540);
    assert.ok(box.x < 165 - 140);
    assert.ok(box.x + box.w > 895 + 140);
    assert.ok(box.y < 280 - 46);
    assert.ok(box.y + box.h > 280 + 46);
  });

  it('uses the default pad when the pad is not positive', () => {
    const cards = [{ x: 100, y: 80, w: 40, h: 20 }];
    assert.deepEqual(fitGraphViewBox(cards, 960, 480, 0), fitGraphViewBox(cards, 960, 480, 36));
  });
});

describe('wrapCardTitle', () => {
  it('keeps a short label intact when the card is wide enough', () => {
    const title = 'Quiet ETF outflow print';
    const chars = cardTitleLineChars(280);
    assert.ok(chars >= title.length);
    assert.deepEqual(wrapCardTitle(title, chars), [title, null]);
  });

  it('wraps onto a second line before truncating', () => {
    const title = 'US spot Bitcoin ETFs see $216.6M outflows on Mon 21 Dec';
    const [line1, line2] = wrapCardTitle(title, cardTitleLineChars(280));
    assert.equal(line1.includes('…'), false);
    assert.ok(line2);
    assert.equal(`${line1} ${line2}`.replace(/…/g, '').length > 20, true);
    assert.equal((line2 ?? '').includes('21 Dec') || line1.includes('21 Dec'), true);
  });

  it('truncates only when both lines still overflow', () => {
    const long = 'A'.repeat(120);
    const [line1, line2] = wrapCardTitle(long, 20);
    assert.equal(line1.endsWith('…'), true);
    assert.equal(line2, null);
    assert.equal(truncateCardText('short', 20), 'short');
    assert.equal(truncateCardText('abcdef', 1), '…');
    assert.equal(truncateCardText('abcdef', 0), '');
  });

  it('computes a wider line budget for a wider card', () => {
    assert.ok(cardTitleLineChars(300) > cardTitleLineChars(244));
    assert.ok(cardTitleLineChars(80, 11.5) >= 16);
  });

  it('lets a focused card wrap onto extra lines before it truncates', () => {
    const title = 'US spot Bitcoin ETFs see $216.6M outflows on Mon 21 Dec after the cash session';
    const two = wrapCardTitleLines(title, 18, 2);
    const four = wrapCardTitleLines(title, 18, 4);
    assert.equal(two.length, 2);
    assert.ok(four.length > 2);
    assert.equal(four.join(' ').includes('cash session') || four.at(-1)?.includes('…'), true);
    assert.equal(wrapCardTitleLines('Quiet ETF outflow print', 40, 4).join(' '), 'Quiet ETF outflow print');
  });
});
