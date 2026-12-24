import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EVENT_PANEL_DEFAULT_HEIGHT,
  EVENT_PANEL_DEFAULT_WIDTH,
  EVENT_PANEL_MIN_WIDTH,
  clampEventPanelHeight,
  clampEventPanelWidth,
  compactEventRowLabel,
  compactEventRowTime,
  compactEventTime,
  eventPanelIsNarrow,
  eventPanelTicker,
} from '../src/lib/event-panel.js';

describe('event side panel', () => {
  it('clamps a dragged width so the chart keeps room', () => {
    assert.equal(clampEventPanelWidth(80, 720), EVENT_PANEL_MIN_WIDTH);
    assert.equal(clampEventPanelWidth(900, 720), Math.floor(720 * 0.55));
    assert.equal(clampEventPanelWidth(Number.NaN, 720), EVENT_PANEL_DEFAULT_WIDTH);
    assert.equal(clampEventPanelWidth(260.4, 720), 260);
  });

  it('clamps a dragged sheet height on a short viewport', () => {
    assert.equal(clampEventPanelHeight(40, 844), 180);
    assert.equal(clampEventPanelHeight(900, 844), 520);
    assert.equal(clampEventPanelHeight(Number.NaN, 844), EVENT_PANEL_DEFAULT_HEIGHT);
  });

  it('treats a 390px phone as a narrow sheet and a 720px tablet as a side panel', () => {
    assert.equal(eventPanelIsNarrow(390), true);
    assert.equal(eventPanelIsNarrow(720), false);
  });

  it('builds a one-line collapsed row with ET time, ticker, and short text', () => {
    const event = {
      title: 'Coinbase (COIN) custody window',
      shortLabel: 'Coinbase (COIN) custody window',
      summary: 'Coinbase (COIN) custody window',
      timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
      priceMoves: [{ ticker: 'COIN' }],
    };
    const time = compactEventTime(event.timestampMs);
    assert.match(time, /ET|EST|EDT/);
    assert.doesNotMatch(time, /2026/);
    assert.equal(eventPanelTicker(event), 'COIN');
    assert.equal(compactEventRowLabel(event), `${time} · COIN · Coinbase (COIN) custody window`);
    assert.equal(compactEventRowLabel(event).includes('\n'), false);
  });

  it('keeps the compact row tooltip on the same clock as the visible timezone', () => {
    const event = {
      title: 'Coinbase (COIN) custody window',
      shortLabel: 'Coinbase (COIN) custody window',
      summary: 'Coinbase (COIN) custody window',
      timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
      displayTimeUtc: '21 Dec 2026, 11:00 UTC',
      displayTimeAedt: '21 Dec 2026, 22:00 AEDT',
      displayTimeEt: '21 Dec 2026, 06:00 EST',
      priceMoves: [{ ticker: 'COIN' }],
    };
    assert.equal(compactEventRowTime(event, 'ET'), compactEventTime(event.timestampMs));
    assert.equal(compactEventRowTime(event, 'UTC'), '21 Dec 2026, 11:00 UTC');
    assert.equal(
      compactEventRowLabel(event, 'UTC'),
      '21 Dec 2026, 11:00 UTC · COIN · Coinbase (COIN) custody window'
    );
  });

  it('shows an em dash when the event has no ticker', () => {
    assert.equal(
      eventPanelTicker({
        title: 'Desk note',
        shortLabel: 'Desk note',
        summary: 'Desk note',
        timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
      }),
      '—'
    );
  });
});
