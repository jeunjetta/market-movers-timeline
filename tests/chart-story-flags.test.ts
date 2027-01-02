import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  placeStoryCallouts,
  placeStoryFlags,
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

  it('keeps the selected event when a second group pushes the story past the flag cap', () => {
    const crowded = Array.from({ length: 13 }, (_, index) => ({
      id: `m-chip-${index}`,
      title: `Chip desk note ${index}`,
      timestampMs: nowMs - (40 - index) * 3_600_000,
      status: 'confirmed' as const,
    }));
    const memory = {
      id: 'm-memory-q1',
      title: 'Micron beats quarterly forecasts, but shares fall 6.22% the next day',
      timestampMs: nowMs - 2 * 3_600_000,
      status: 'confirmed' as const,
    };
    const flags = storyFlags({
      selectedEventId: memory.id,
      events: [...crowded, memory],
      groupMemberIds: [...crowded.map((event) => event.id), memory.id],
      ledUpToIds: [],
      nowMs,
    });
    assert.equal(flags.length, 12);
    assert.equal(
      flags.some((flag) => flag.eventId === memory.id && flag.label === memory.title),
      true
    );
  });

  it('plots the selected day or group when no single event is selected', () => {
    const flags = storyFlags({
      selectedEventId: null,
      events,
      groupMemberIds: [],
      ledUpToIds: [],
      nowMs,
      plotEventIds: ['m-later', 'm-early'],
    });
    assert.deepEqual(
      flags.map((flag) => flag.eventId),
      ['m-early', 'm-later']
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

describe('placeStoryFlags', () => {
  const boxesOverlap = (
    a: { left: number; top: number; width: number; height: number },
    b: { left: number; top: number; width: number; height: number }
  ) =>
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top;

  it('merges flags closer than a 44px tap target into one chip', () => {
    const placed = placeStoryFlags({
      flags: [
        { eventId: 'a', x: 80 },
        { eventId: 'b', x: 96 },
        { eventId: 'c', x: 110 },
      ],
      occupied: [],
      width: 360,
      height: 280,
    });
    assert.equal(placed.length, 1);
    assert.equal(placed[0]?.kind, 'cluster');
    assert.deepEqual(placed[0]?.eventIds, ['a', 'b', 'c']);
    assert.ok((placed[0]?.width ?? 0) >= 44);
    assert.ok((placed[0]?.height ?? 0) >= 44);
  });

  it('keeps separated flags apart and off a marker target', () => {
    const marker = { left: 150, top: 0, width: 44, height: 44 };
    const placed = placeStoryFlags({
      flags: [
        { eventId: 'near', x: 172 },
        { eventId: 'far', x: 280 },
      ],
      occupied: [marker],
      width: 360,
      height: 280,
    });
    assert.equal(placed.length, 2);
    assert.equal(placed.every((box) => box.kind === 'flag'), true);
    for (const box of placed) {
      assert.equal(boxesOverlap(box, marker), false);
      assert.ok(box.width >= 44 && box.height >= 44);
      assert.ok(box.left >= 0 && box.top >= 0);
      assert.ok(box.left + box.width <= 360);
      assert.ok(box.top + box.height <= 280);
    }
    assert.equal(boxesOverlap(placed[0]!, placed[1]!), false);
  });

  it('never parks a flag under a marker when every lane is taken', () => {
    const occupied = [];
    for (let top = 0; top < 280; top += 44) {
      occupied.push({ left: 0, top, width: 360, height: 44 });
    }
    const placed = placeStoryFlags({
      flags: [{ eventId: 'left', x: 18 }],
      occupied,
      width: 360,
      height: 280,
    });
    for (const box of placed) {
      for (const other of occupied) {
        assert.equal(boxesOverlap(box, other), false);
      }
    }
  });

  it('shifts a left-edge flag sideways when the marker lanes stay blocked', () => {
    const occupied = [];
    for (let top = 0; top < 280; top += 44) {
      occupied.push({ left: 0, top, width: 80, height: 44 });
    }
    const placed = placeStoryFlags({
      flags: [{ eventId: 'left', x: 18 }],
      occupied,
      width: 360,
      height: 280,
    });
    assert.equal(placed.length, 1);
    for (const other of occupied) {
      assert.equal(boxesOverlap(placed[0]!, other), false);
    }
    assert.ok(placed[0]!.left >= 80);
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
