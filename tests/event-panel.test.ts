import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EVENT_PANEL_DEFAULT_HEIGHT,
  EVENT_PANEL_DEFAULT_WIDTH,
  EVENT_PANEL_MIN_WIDTH,
  EVENT_PANEL_WIDTH_KEY,
  clampEventPanelHeight,
  clampEventPanelWidth,
  compactEventClock,
  compactEventRowLabel,
  compactEventRowTime,
  compactEventTime,
  compactRowCanExpand,
  eventPanelIsNarrow,
  eventPanelTicker,
  readStoredEventPanelWidth,
  writeStoredEventPanelWidth,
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

  it('builds a one-line row with the clock and title, and leaves the date on the header', () => {
    const event = {
      title: 'Coinbase (COIN) custody window',
      shortLabel: 'Coinbase (COIN) custody window',
      summary: 'Coinbase (COIN) custody window',
      timestampMs: Date.UTC(2026, 11, 21, 11, 0, 0),
      priceMoves: [{ ticker: 'COIN' }],
    };
    const time = compactEventRowTime(event, 'ET');
    assert.match(time, /ET|EST|EDT/);
    assert.doesNotMatch(time, /2026|Dec|21/);
    assert.equal(compactEventClock(compactEventTime(event.timestampMs)), time);
    assert.equal(eventPanelTicker(event), 'COIN');
    assert.equal(compactEventRowLabel(event), `${time} | Coinbase (COIN) custody window`);
    assert.equal(compactEventRowLabel(event).includes('\n'), false);
    assert.equal(compactRowCanExpand(event), true);
  });

  it('lets a compact row open even when short text already equals long text', () => {
    const event = {
      title: 'Oracle license guidance',
      shortLabel: 'Oracle license guidance',
      summary: 'Oracle license guidance',
      timestampMs: Date.UTC(2026, 9, 15, 15, 0, 0),
    };
    assert.equal(compactRowCanExpand(event), true);
    assert.equal(
      compactRowCanExpand({
        title: '',
        shortLabel: '',
        summary: '',
        timestampMs: Date.UTC(2026, 9, 15, 15, 0, 0),
      }),
      false
    );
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
    assert.equal(compactEventRowTime(event, 'ET'), compactEventClock(compactEventTime(event.timestampMs)));
    assert.equal(compactEventRowTime(event, 'UTC'), '11:00 UTC');
    assert.equal(
      compactEventRowLabel(event, 'UTC'),
      '11:00 UTC | Coinbase (COIN) custody window'
    );
  });

  it('reads and writes the panel width in storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    assert.equal(readStoredEventPanelWidth(storage), EVENT_PANEL_DEFAULT_WIDTH);
    writeStoredEventPanelWidth(312.4, storage);
    assert.equal(store.get(EVENT_PANEL_WIDTH_KEY), '312');
    assert.equal(readStoredEventPanelWidth(storage), 312);
    store.set(EVENT_PANEL_WIDTH_KEY, 'nope');
    assert.equal(readStoredEventPanelWidth(storage), EVENT_PANEL_DEFAULT_WIDTH);
    assert.equal(readStoredEventPanelWidth(null), EVENT_PANEL_DEFAULT_WIDTH);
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
