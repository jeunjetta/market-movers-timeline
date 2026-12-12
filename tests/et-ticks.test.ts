import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addEasternDays,
  easternDayBoundaries,
  easternDayLengthHours,
  easternDayStart,
  easternOffsetMinutes,
  easternParts,
  easternZone,
  formatEtWallDate,
  formatEtWallFull,
  formatEtWallTick,
  fromEtWallMs,
  isEasternMidnight,
  toEtWallMs,
  zoneLabelForRange,
} from '../src/lib/et-ticks.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

describe('easternParts / offsets', () => {
  it('reads New York wall-clock parts with the zone', () => {
    assert.deepEqual(easternParts(Date.UTC(2026, 11, 13, 4, 30)), {
      year: 2026,
      month: 12,
      day: 12,
      hour: 23,
      minute: 30,
      zone: 'EST',
    });
    assert.equal(easternParts(Date.UTC(2026, 6, 4, 4, 0))?.hour, 0);
    assert.equal(easternParts(Date.UTC(2026, 6, 4, 4, 0))?.zone, 'EDT');
  });

  it('returns null and safe defaults for invalid instants', () => {
    for (const bad of [Number.NaN, Infinity, 8.64e15 + 1]) {
      assert.equal(easternParts(bad), null);
      assert.equal(easternOffsetMinutes(bad), -300);
      assert.ok(Number.isNaN(easternDayStart(bad)));
      assert.ok(Number.isNaN(addEasternDays(bad, 1)));
      assert.equal(isEasternMidnight(bad), false);
    }
  });

  it('switches from EST (-300) to EDT (-240) at 2 AM on the March DST day', () => {
    assert.equal(easternOffsetMinutes(Date.parse('2026-03-08T06:59:00Z')), -300);
    assert.equal(easternOffsetMinutes(Date.parse('2026-03-08T07:00:00Z')), -240);
    assert.equal(easternZone(Date.parse('2026-03-08T06:59:00Z')), 'EST');
    assert.equal(easternZone(Date.parse('2026-03-08T07:00:00Z')), 'EDT');
  });

  it('switches back to EST at 2 AM EDT on the November DST day', () => {
    assert.equal(easternOffsetMinutes(Date.parse('2026-11-01T05:59:00Z')), -240);
    assert.equal(easternOffsetMinutes(Date.parse('2026-11-01T06:00:00Z')), -300);
  });
});

describe('ET wall-clock conversion', () => {
  it('round-trips instants through ET wall time', () => {
    for (const ms of [
      Date.UTC(2026, 11, 12, 20, 5),
      Date.UTC(2026, 6, 4, 16, 0),
      Date.UTC(2027, 0, 1, 5, 0),
    ]) {
      assert.equal(fromEtWallMs(toEtWallMs(ms)), ms);
    }
    assert.equal(iso(toEtWallMs(Date.UTC(2026, 11, 12, 20, 5))), '2026-12-12T15:05:00.000Z');
  });

  it('maps the spring-forward gap one hour later and the repeated fall-back hour to EDT', () => {
    assert.equal(iso(fromEtWallMs(Date.UTC(2026, 2, 8, 2, 30))), '2026-03-08T07:30:00.000Z');
    assert.equal(iso(fromEtWallMs(Date.UTC(2026, 10, 1, 1, 30))), '2026-11-01T05:30:00.000Z');
  });
});

describe('Eastern day boundaries', () => {
  it('finds New York midnight in EST and EDT', () => {
    assert.equal(iso(easternDayStart(Date.UTC(2026, 11, 13, 4, 59))), '2026-12-12T05:00:00.000Z');
    assert.equal(iso(easternDayStart(Date.UTC(2026, 6, 4, 18))), '2026-07-04T04:00:00.000Z');
  });

  it('has a 23-hour day in March and a 25-hour day in November', () => {
    assert.equal(easternDayLengthHours(Date.UTC(2026, 2, 8, 12)), 23);
    assert.equal(easternDayLengthHours(Date.UTC(2026, 10, 1, 12)), 25);
    assert.equal(easternDayLengthHours(Date.UTC(2026, 11, 12, 12)), 24);
    assert.equal(iso(easternDayStart(Date.UTC(2026, 10, 1, 12))), '2026-11-01T04:00:00.000Z');
  });

  it('steps whole Eastern days across DST without skipping or repeating dates', () => {
    const start = Date.UTC(2026, 2, 7, 12);
    assert.deepEqual(easternDayBoundaries(start, start + 3 * DAY).map(iso), [
      '2026-03-08T05:00:00.000Z',
      '2026-03-09T04:00:00.000Z',
      '2026-03-10T04:00:00.000Z',
    ]);
    assert.deepEqual(
      easternDayBoundaries(Date.UTC(2026, 9, 31, 12), Date.UTC(2026, 10, 2, 12)).map(iso),
      ['2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z']
    );
    assert.equal(iso(addEasternDays(Date.UTC(2026, 2, 7, 12), -1)), '2026-03-06T05:00:00.000Z');
  });

  it('caps the boundary list and rejects empty or invalid ranges', () => {
    assert.equal(easternDayBoundaries(0, 1000 * DAY, 5).length, 5);
    assert.deepEqual(easternDayBoundaries(10, 5), []);
    assert.deepEqual(easternDayBoundaries(Number.NaN, 5), []);
  });

  it('recognises exact New York midnight only', () => {
    assert.equal(isEasternMidnight(Date.parse('2026-03-09T04:00:00Z')), true);
    assert.equal(isEasternMidnight(Date.parse('2026-03-09T05:00:00Z')), false);
    assert.equal(isEasternMidnight(Date.parse('2026-03-09T04:00:00.500Z')), false);
  });
});

describe('zoneLabelForRange', () => {
  it('names one zone, or both when the range crosses a DST switch', () => {
    assert.equal(zoneLabelForRange(Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 20)), 'EST');
    assert.equal(zoneLabelForRange(Date.UTC(2026, 5, 1), Date.UTC(2026, 6, 1)), 'EDT');
    assert.equal(zoneLabelForRange(Date.UTC(2026, 0, 2), Date.UTC(2026, 11, 20)), 'EST/EDT');
    assert.equal(zoneLabelForRange(Date.UTC(2026, 11, 20), Date.UTC(2026, 9, 20)), 'EST/EDT');
    assert.equal(zoneLabelForRange(Number.NaN, 1), 'ET');
  });
});

describe('formatEtWallTick', () => {
  const wall = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo, d, h, mi);

  it('shows clock times inside 3 days and the date on midnights', () => {
    assert.equal(formatEtWallTick(wall(2026, 11, 12, 15), DAY), '3 PM');
    assert.equal(formatEtWallTick(wall(2026, 11, 12, 9, 30), DAY), '9:30 AM');
    assert.equal(formatEtWallTick(wall(2026, 11, 12, 12), DAY), '12 PM');
    assert.equal(formatEtWallTick(wall(2026, 11, 12, 0), DAY), 'Dec 12');
  });

  it('shows month-day for medium spans with the year on Jan 1', () => {
    assert.equal(formatEtWallTick(wall(2026, 11, 12), 30 * DAY), 'Dec 12');
    assert.equal(formatEtWallTick(wall(2027, 0, 1), 30 * DAY), 'Jan 1, 2027');
    assert.equal(formatEtWallTick(wall(2026, 11, 12), Number.NaN), 'Dec 12');
  });

  it('shows month and four-digit year for long spans and blanks invalid ticks', () => {
    assert.equal(formatEtWallTick(wall(2027, 1, 1), 400 * DAY), 'Feb 2027');
    assert.equal(formatEtWallTick(Number.NaN, DAY), '');
  });
});

describe('formatEtWallFull / formatEtWallDate', () => {
  it('writes the zone that applied at that wall time', () => {
    assert.equal(
      formatEtWallFull(toEtWallMs(Date.parse('2026-12-12T20:05:00Z'))),
      'Dec 12, 2026 3:05 PM EST'
    );
    assert.equal(
      formatEtWallFull(toEtWallMs(Date.parse('2026-07-04T04:00:00Z'))),
      'Jul 4, 2026 12 AM EDT'
    );
    assert.equal(formatEtWallDate(Date.UTC(2026, 11, 12, 15)), 'Dec 12, 2026');
    assert.equal(formatEtWallFull(Number.NaN), '—');
    assert.equal(formatEtWallDate(Number.NaN), '—');
  });
});
