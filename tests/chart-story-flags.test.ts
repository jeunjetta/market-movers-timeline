import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  placeStoryCallouts,
  storyClassOf,
  storyFlags,
  storyLegend,
} from '../src/lib/chart-story-flags.js';
import { groupTickersForChart } from '../src/lib/chart-group-tickers.js';

const nowMs = Date.UTC(2026, 11, 22, 17, 0, 0);

const events = [
  {
    id: 'm-later',
    title: 'Desk says the scare passed',
    timestampMs: nowMs - 2 * 3_600_000,
    status: 'confirmed' as const,
  },
  {
    id: 'm-early',
    title: 'Rumour posted with no proof',
    timestampMs: nowMs - 8 * 3_600_000,
    status: 'refuted' as const,
  },
  {
    id: 'm-cause',
    title: 'Earlier desk note',
    timestampMs: nowMs - 12 * 3_600_000,
    status: 'unverified' as const,
  },
  {
    id: 'm-next',
    title: 'Scheduled catalyst',
    timestampMs: nowMs + 4 * 3_600_000,
    status: 'unverified' as const,
  },
];

describe('storyClassOf', () => {
  it('uses plain words for each public check', () => {
    assert.equal(storyClassOf('confirmed', nowMs - 1, nowMs), 'confirmed');
    assert.equal(storyClassOf('refuted', nowMs - 1, nowMs), 'refuted');
    assert.equal(storyClassOf('inconclusive', nowMs - 1, nowMs), 'inconclusive');
    assert.equal(storyClassOf('pending', nowMs - 1, nowMs), 'pending');
    assert.equal(storyClassOf('unverified', nowMs - 1, nowMs), 'unverified');
  });

  it('calls an unchecked future start still ahead', () => {
    assert.equal(storyClassOf('unverified', nowMs + 1, nowMs), 'ahead');
    assert.equal(storyClassOf('scheduled', nowMs + 1, nowMs), 'ahead');
  });
});

describe('storyFlags', () => {
  it('numbers a group story in time order and keeps short text verbatim', () => {
    const flags = storyFlags({
      selectedEventId: 'm-later',
      events,
      groupMemberIds: ['m-later', 'm-early'],
      ledUpToIds: ['m-cause'],
      nowMs,
    });
    assert.deepEqual(
      flags.map((flag) => [flag.number, flag.eventId, flag.label, flag.classLabel]),
      [
        [1, 'm-early', 'Rumour posted with no proof', 'Checked and not supported'],
        [2, 'm-later', 'Desk says the scare passed', 'Checked and confirmed'],
      ]
    );
  });

  it('uses the selection and what led up to it when there is no group', () => {
    const flags = storyFlags({
      selectedEventId: 'm-later',
      events,
      groupMemberIds: [],
      ledUpToIds: ['m-cause'],
      nowMs,
    });
    assert.deepEqual(
      flags.map((flag) => flag.eventId),
      ['m-cause', 'm-later']
    );
  });

  it('lists each classification once for the legend', () => {
    const flags = storyFlags({
      selectedEventId: 'm-later',
      events,
      groupMemberIds: ['m-later', 'm-early', 'm-cause'],
      ledUpToIds: [],
      nowMs,
    });
    assert.deepEqual(
      storyLegend(flags).map((item) => item.classLabel),
      ['Not checked yet', 'Checked and not supported', 'Checked and confirmed']
    );
  });
});

describe('placeStoryCallouts', () => {
  it('keeps callouts off a narrow chart so the story opens on tap', () => {
    const placed = placeStoryCallouts({
      flags: [{ eventId: 'm-early', x: 80, y: 120 }],
      width: 360,
      height: 280,
    });
    assert.deepEqual(placed, []);
  });

  it('places a callout on the desktop plot beside the event list', () => {
    const placed = placeStoryCallouts({
      flags: [{ eventId: 'm-early', x: 180, y: 140 }],
      width: 540,
      height: 320,
    });
    assert.equal(placed.length, 1);
    assert.equal(placed[0]?.eventId, 'm-early');
  });

  it('never places two callouts on top of each other', () => {
    const placed = placeStoryCallouts({
      flags: [
        { eventId: 'a', x: 200, y: 160 },
        { eventId: 'b', x: 208, y: 164 },
        { eventId: 'c', x: 216, y: 168 },
      ],
      width: 720,
      height: 200,
    });
    assert.ok(placed.length >= 1);
    assert.ok(placed.length < 3);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i]!;
        const b = placed[j]!;
        const hit =
          a.left < b.left + b.width &&
          a.left + a.width > b.left &&
          a.top < b.top + b.height &&
          a.top + a.height > b.top;
        assert.equal(hit, false);
      }
    }
  });
});

describe('groupTickersForChart', () => {
  const grouped = {
    selectedEventId: 'm-quiet',
    events: [
      { id: 'm-quiet', priceMoves: [{ ticker: 'BTC-USD' }] },
      { id: 'm-coin', priceMoves: [{ ticker: 'COIN' }] },
    ],
    eventGroups: [{ id: 'g-land', shortText: 'Landing group', memberIds: ['m-quiet', 'm-coin'] }],
    primaryTicker: 'BTC-USD',
  };

  it('holds extra group series until the reader opens the event', () => {
    assert.deepEqual(groupTickersForChart({ ...grouped, chartFollowsSelection: false }), []);
  });

  it('plots the group once the reader opens it', () => {
    assert.deepEqual(groupTickersForChart({ ...grouped, chartFollowsSelection: true }), [
      'BTC-USD',
      'COIN',
    ]);
  });
});
