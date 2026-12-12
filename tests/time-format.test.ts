import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatBuildLabel, formatEasternClock, NO_TIME } from '../src/lib/time-format.js';

describe('formatEasternClock', () => {
  it('writes EST in winter and EDT in summer next to the time', () => {
    assert.equal(formatEasternClock('2026-12-13T08:34:00.000Z'), 'Dec 13, 2026 3:34 AM EST');
    assert.equal(formatEasternClock(Date.UTC(2026, 6, 4, 16, 5)), 'Jul 4, 2026 12:05 PM EDT');
    assert.equal(formatEasternClock(new Date('2026-12-13T17:00:00Z')), 'Dec 13, 2026 12:00 PM EST');
  });

  it('crosses the daylight-saving boundary correctly', () => {
    assert.equal(formatEasternClock('2026-03-08T06:59:00Z'), 'Mar 8, 2026 1:59 AM EST');
    assert.equal(formatEasternClock('2026-03-08T07:00:00Z'), 'Mar 8, 2026 3:00 AM EDT');
  });

  it('returns a dash for missing, invalid or out-of-range values instead of throwing', () => {
    for (const bad of [null, undefined, '', 'nope', NaN, Infinity, 8.64e15 + 1, new Date('x')]) {
      assert.equal(formatEasternClock(bad), NO_TIME);
    }
  });
});

describe('formatBuildLabel', () => {
  it('joins build and schema version, or a dash without meta', () => {
    assert.equal(formatBuildLabel({ buildVersion: 'v1.0.0+abc1234', schemaVersion: 16 }), 'v1.0.0+abc1234 · s16');
    assert.equal(formatBuildLabel(null), NO_TIME);
    assert.equal(formatBuildLabel(undefined), NO_TIME);
  });
});
