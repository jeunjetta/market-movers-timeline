import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findRebaseBase,
  getValueAtOrBefore,
  medianBarSpacingMs,
  percentChangeFromWindowStart,
  pointDeltaFromWindowStart,
  rebaseSeriesToWindow,
  usesSecondaryAxis,
} from '../src/lib/price-normalization.js';

const H = 3_600_000;
const D = 24 * H;
const at = (iso: string) => Date.parse(iso);

function close(a: number, b: number, eps = 1e-9) {
  assert.ok(Math.abs(a - b) < eps, a + ' != ' + b);
}

describe('rebaseSeriesToWindow (% mode)', () => {
  // SPY-like daily closes: Fri 2026-12-04, Mon 2026-12-07, Tue 2026-12-08 (no weekend bars).
  const spy = {
    t: [at('2026-12-04T21:00:00Z'), at('2026-12-07T21:00:00Z'), at('2026-12-08T21:00:00Z')],
    c: [100, 102, 99],
  };

  it('carries the Friday close forward when the window starts on a weekend', () => {
    const start = at('2026-12-05T12:00:00Z'); // Saturday
    const r = rebaseSeriesToWindow(spy, start, at('2026-12-09T00:00:00Z'));
    assert.equal(r.mode, 'percent');
    assert.equal(r.base, 100);
    assert.equal(r.baseSource, 'carry-forward');
    assert.equal(r.baseTimestampMs, spy.t[0]);
    assert.deepEqual(r.t, [spy.t[1], spy.t[2]]); // no fabricated Sat/Sun bars
    close(r.v[0]!, 2);
    close(r.v[1]!, -1);
  });

  it('carries forward across a market holiday (Thanksgiving 2026-11-26)', () => {
    const s = {
      t: [at('2026-11-25T21:00:00Z'), at('2026-11-27T18:00:00Z'), at('2026-11-30T21:00:00Z')],
      c: [50, 55, 45],
    };
    const r = percentChangeFromWindowStart(
      s,
      at('2026-11-26T15:00:00Z'),
      at('2026-12-01T00:00:00Z')
    );
    assert.equal(r.base, 50);
    assert.equal(r.baseSource, 'carry-forward');
    assert.deepEqual(
      r.v.map((v) => Math.round(v)),
      [10, -10]
    );
  });

  it('uses a bar exactly at t0 as the base', () => {
    const r = rebaseSeriesToWindow(spy, spy.t[1]!, spy.t[2]!);
    assert.equal(r.base, 102);
    assert.equal(r.v[0], 0);
  });

  it('falls back to the first in-window bar when nothing precedes t0', () => {
    const r = rebaseSeriesToWindow(spy, at('2026-12-01T00:00:00Z'), at('2026-12-09T00:00:00Z'));
    assert.equal(r.baseSource, 'first-in-window');
    assert.equal(r.base, 100);
    assert.equal(r.v[0], 0);
    assert.equal(r.t.length, 3);
  });

  it('aligns 24/7 crypto with market-hours equities without fabricating bars', () => {
    const start = at('2026-12-04T00:00:00Z');
    const end = at('2026-12-08T23:00:00Z');
    const btc = { t: [] as number[], c: [] as number[] };
    for (let ts = start - D; ts <= end; ts += 6 * H) {
      btc.t.push(ts);
      btc.c.push(40_000 + (ts - start) / H);
    }
    const rb = rebaseSeriesToWindow(btc, start, end);
    const re = rebaseSeriesToWindow(spy, start, end);
    // Crypto keeps its weekend bars; equities keep exactly their own 3 sessions.
    assert.ok(rb.t.some((ts) => new Date(ts).getUTCDay() === 6));
    assert.equal(re.t.length, 3);
    assert.ok(re.t.every((ts) => spy.t.includes(ts)));
    assert.equal(rb.base, 40_000);
    assert.equal(rb.v[0], 0);
  });

  it('handles empty, single-bar and zero-base edge cases', () => {
    const empty = rebaseSeriesToWindow({ t: [], c: [] }, 0, 10);
    assert.deepEqual(empty, {
      mode: 'percent',
      base: null,
      baseTimestampMs: null,
      baseSource: null,
      t: [],
      v: [],
    });

    const single = rebaseSeriesToWindow({ t: [5], c: [20] }, 0, 10);
    assert.equal(single.base, 20);
    assert.deepEqual(single.v, [0]);

    // A zero close cannot be a % base: skip it and use the next usable bar.
    const zero = rebaseSeriesToWindow({ t: [1, 5, 6], c: [0, 10, 12] }, 2, 10);
    assert.equal(zero.base, 10);
    assert.equal(zero.baseSource, 'first-in-window');
    close(zero.v[1]!, 20);

    const allZero = rebaseSeriesToWindow({ t: [1, 5], c: [0, 0] }, 0, 10);
    assert.equal(allZero.base, null);
    assert.deepEqual(allZero.v, []);
  });

  it('ignores non-finite bars and sorts unsorted input', () => {
    const r = rebaseSeriesToWindow({ t: [8, Number.NaN, 4, 6], c: [12, 1, 10, Number.NaN] }, 3, 10);
    assert.deepEqual(r.t, [4, 8]);
    close(r.v[1]!, 20);
  });

  it('returns no base when the series ends before the window', () => {
    const r = rebaseSeriesToWindow({ t: [1, 2], c: [Number.NaN, Number.NaN] }, 5, 10);
    assert.equal(r.base, null);
  });
});

describe('point-delta mode (^TNX / ^VIX)', () => {
  it('rebases yields as percentage-point changes', () => {
    const tnx = {
      t: [at('2026-12-04T21:00:00Z'), at('2026-12-07T21:00:00Z')],
      c: [4.25, 4.4],
      normalize: 'delta' as const,
    };
    const r = rebaseSeriesToWindow(tnx, at('2026-12-06T00:00:00Z'), at('2026-12-08T00:00:00Z'));
    assert.equal(r.mode, 'delta');
    close(r.v[0]!, 0.15);
    assert.ok(usesSecondaryAxis(r.mode));
    assert.ok(!usesSecondaryAxis('percent'));
  });

  it('allows a zero base and explicit delta helper', () => {
    const r = pointDeltaFromWindowStart({ t: [1, 2], c: [0, 3] }, 1, 2);
    assert.equal(r.base, 0);
    assert.deepEqual(r.v, [0, 3]);
  });

  it('findRebaseBase honours the series normalize flag', () => {
    assert.equal(findRebaseBase({ t: [1], c: [0], normalize: 'delta' }, 1, 2)?.value, 0);
    assert.equal(findRebaseBase({ t: [1], c: [0] }, 1, 2), null);
  });
});

describe('getValueAtOrBefore (crosshair)', () => {
  const s = { t: [0, H, 2 * H, 3 * H], c: [1, 2, Number.NaN, 4] };

  it('returns the last bar at or before the cursor', () => {
    const v = getValueAtOrBefore(s, H + 10);
    assert.equal(v?.value, 2);
    assert.equal(v?.gapMs, 10);
    assert.equal(v?.isStaleGap, false);
  });

  it('skips non-finite closes and flags gaps (market closed)', () => {
    const v = getValueAtOrBefore(s, 2 * H + 5 * 60_000);
    assert.equal(v?.value, 2);
    assert.equal(v?.isStaleGap, true);
    const weekend = getValueAtOrBefore(s, 3 * H + 2 * D);
    assert.equal(weekend?.value, 4);
    assert.equal(weekend?.isStaleGap, true);
    assert.equal(getValueAtOrBefore(s, 3 * H + 10, { expectedBarMs: 60 })?.isStaleGap, false);
  });

  it('returns null before the first bar or for an empty series', () => {
    assert.equal(getValueAtOrBefore(s, -1), null);
    assert.equal(getValueAtOrBefore({ t: [], c: [] }, 5), null);
    assert.equal(getValueAtOrBefore({ t: [1], c: [5] }, 10)?.isStaleGap, false);
  });

  it('computes median bar spacing', () => {
    assert.equal(medianBarSpacingMs([0, 1, 3, 6]), 2);
    assert.equal(medianBarSpacingMs([1]), null);
  });
});
