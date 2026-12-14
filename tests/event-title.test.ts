import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eventTitleTooltip, fullEventTitle } from '../src/lib/event-title.js';

describe('full event titles', () => {
  it('prefers the longer summary when the stored title is cut off', () => {
    const event = {
      title: 'NSA/CISA/ONCD joint statement: US…',
      shortLabel: 'NSA/CISA/ONCD joint statement: US…',
      summary:
        "NSA/CISA/ONCD joint statement: US 'superintelligence' frontier models solved previously unsolved maths.",
    };
    assert.equal(fullEventTitle(event), event.summary);
    assert.equal(eventTitleTooltip(event.shortLabel, event), event.summary);
    assert.equal(eventTitleTooltip(event.summary, event), undefined);
  });

  it('keeps a researched or manual title when the summary is a separate description', () => {
    const event = {
      title: 'Oracle cash session',
      shortLabel: 'Oracle cash',
      summary:
        'Shares of Oracle fell after a report that a cloud customer missed internal targets.',
    };
    const openedTitle = fullEventTitle(event);
    assert.equal(openedTitle, event.title);
    assert.notEqual(event.summary.trim(), openedTitle);
    assert.equal(eventTitleTooltip(event.shortLabel, event), event.title);
  });

  it('leaves a clipped title alone when the summary is a different sentence', () => {
    const event = {
      title: 'In US cash trading…',
      shortLabel: 'In US cash trading…',
      summary: 'SOXX was down 7.3% and Nvidia was the laggard.',
    };
    assert.equal(fullEventTitle(event), event.title);
    assert.equal(
      fullEventTitle({ title: '…', shortLabel: '…', summary: 'Unrelated sentence.' }),
      '…'
    );
    assert.equal(fullEventTitle({ title: 'AB…', shortLabel: 'AB…', summary: 'AB' }), 'AB…');
    assert.equal(
      fullEventTitle({
        title: '  ',
        shortLabel: 'Payrolls…',
        summary: 'Payrolls came in above the estimate.',
      }),
      'Payrolls came in above the estimate.'
    );
  });

  it('accepts a three-dot ellipsis when the summary continues that stem', () => {
    const event = {
      title: 'Payrolls...',
      shortLabel: 'Payrolls...',
      summary: 'Payrolls came in above the estimate and unemployment held.',
    };
    assert.equal(fullEventTitle(event), event.summary);
    assert.equal(fullEventTitle({ title: '...', shortLabel: '...', summary: 'Unrelated.' }), '...');
  });

  it('keeps a title that is already longer than the summary', () => {
    const event = {
      title: 'Oracle fell through the cash session after the OpenAI report',
      shortLabel: 'Oracle fell',
      summary: 'Oracle fell',
    };
    assert.equal(fullEventTitle(event), event.title);
    assert.equal(eventTitleTooltip(event.shortLabel, event), event.title);
    assert.equal(eventTitleTooltip(`  ${event.title}  `, event), undefined);
  });

  it('falls back to the short label, then the summary, when the title is empty', () => {
    assert.equal(
      fullEventTitle({ title: '  ', shortLabel: 'In US cash trading', summary: '' }),
      'In US cash trading'
    );
    assert.equal(
      fullEventTitle({ title: '', shortLabel: '', summary: '  Only the summary  ' }),
      'Only the summary'
    );
    assert.equal(
      eventTitleTooltip('In US cash trading', {
        title: '',
        shortLabel: 'In US cash trading',
        summary: '',
      }),
      undefined
    );
    assert.equal(eventTitleTooltip('x', { title: '', shortLabel: '', summary: '   ' }), undefined);
  });
});
