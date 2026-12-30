import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  JOURNEY_LOCKSTEP_WINDOW_MS,
  LANDING_JOURNEY_KEY,
  LANDING_JOURNEY_QUESTIONS,
  LANDING_JOURNEY_SKIP,
  LANDING_JOURNEY_TIMESTAMP_PROMPT,
  LANDING_AUTO_EVENT_KEY,
  clearLandingAutoEventId,
  clearStoredLandingJourney,
  explicitDeepLinkEventId,
  forecastEvents,
  journeyFocus,
  nearestEventId,
  landingJourneyProgress,
  nextLandingJourneyIndex,
  parseJourneyTimestamp,
  readInitialDeepLinkEventId,
  readLandingAutoEventId,
  readStoredLandingJourney,
  resolveLandingJourney,
  writeLandingAutoEventId,
  writeStoredLandingJourney,
  type LandingJourneyAnswers,
} from '../src/lib/landing-journey.js';
import { formatEasternClock } from '../src/lib/time-format.js';
import { makeEvent } from './helpers.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    store,
  };
}

describe('landing journey (#190)', () => {
  it('asks two or three plain yes/no questions and keeps a skip label', () => {
    assert.ok(LANDING_JOURNEY_QUESTIONS.length >= 2 && LANDING_JOURNEY_QUESTIONS.length <= 3);
    for (const question of LANDING_JOURNEY_QUESTIONS) {
      assert.equal(question.yes, 'Yes');
      assert.equal(question.no, 'No');
      assert.equal(/\b(lockstep|ticker|forecast|causal)\b/i.test(question.prompt), false);
    }
    assert.equal(LANDING_JOURNEY_SKIP, 'Skip');
    assert.match(LANDING_JOURNEY_TIMESTAMP_PROMPT, /time/i);
  });

  it('steers a cause search to the bottom-up journey and a prediction check to the top-down journey', () => {
    const bottom: LandingJourneyAnswers = { sawMove: true, wantCause: true, checkForecast: false };
    const top: LandingJourneyAnswers = { sawMove: false, wantCause: false, checkForecast: true };
    const neither: LandingJourneyAnswers = { sawMove: false, wantCause: false, checkForecast: false };
    const both: LandingJourneyAnswers = { sawMove: true, wantCause: true, checkForecast: true };
    assert.equal(resolveLandingJourney(bottom), 'bottom-up');
    assert.equal(resolveLandingJourney(top), 'top-down');
    assert.equal(resolveLandingJourney(neither), 'skipped');
    assert.equal(resolveLandingJourney(both), 'bottom-up');
  });

  it('treats a reloaded auto-written event as landing state, not an explicit deep link', () => {
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: 'm-now-quiet',
        navigationType: 'reload',
        autoEventId: 'm-now-quiet',
      }),
      null
    );
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: 'm-now-next',
        navigationType: 'navigate',
        autoEventId: 'm-now-quiet',
      }),
      'm-now-next'
    );
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: 'm-now-next',
        navigationType: 'reload',
        autoEventId: 'm-now-quiet',
      }),
      'm-now-next'
    );
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: null,
        navigationType: 'reload',
        autoEventId: 'm-now-quiet',
      }),
      null
    );
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: 'm-now-quiet',
        navigationType: 'navigate',
        autoEventId: 'm-now-quiet',
      }),
      'm-now-quiet'
    );
    assert.equal(
      explicitDeepLinkEventId({
        urlEventId: 'm-now-quiet',
        navigationType: null,
        autoEventId: 'm-now-quiet',
      }),
      null
    );
  });

  it('remembers the landing auto-selected event across a reload', () => {
    const storage = memoryStorage();
    assert.equal(readLandingAutoEventId(storage), null);
    writeLandingAutoEventId('m-now-quiet', storage);
    assert.equal(storage.store.get(LANDING_AUTO_EVENT_KEY), 'm-now-quiet');
    assert.equal(readLandingAutoEventId(storage), 'm-now-quiet');
    writeLandingAutoEventId('bad id', storage);
    assert.equal(readLandingAutoEventId(storage), 'm-now-quiet');
    clearLandingAutoEventId(storage);
    assert.equal(readLandingAutoEventId(storage), null);
    assert.equal(readLandingAutoEventId(null), null);
    writeLandingAutoEventId('m-now', null);
    clearLandingAutoEventId(null);
    storage.store.set(LANDING_AUTO_EVENT_KEY, 'bad id');
    assert.equal(readLandingAutoEventId(storage), null);
    assert.equal(readInitialDeepLinkEventId(), null);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    assert.equal(readLandingAutoEventId(throwing), null);
    writeLandingAutoEventId('m-now-quiet', throwing);
    clearLandingAutoEventId(throwing);
  });

  it('skips the cause question when the reader did not see a big move', () => {
    assert.equal(nextLandingJourneyIndex(0, { sawMove: true, wantCause: false, checkForecast: false }), 1);
    assert.equal(nextLandingJourneyIndex(0, { sawMove: false, wantCause: false, checkForecast: false }), 2);
    assert.equal(nextLandingJourneyIndex(1, { sawMove: true, wantCause: true, checkForecast: false }), null);
    assert.equal(nextLandingJourneyIndex(1, { sawMove: true, wantCause: false, checkForecast: false }), 2);
    assert.equal(nextLandingJourneyIndex(2, { sawMove: false, wantCause: false, checkForecast: true }), null);
  });

  it('reports which of the remaining questions the reader is on', () => {
    assert.deepEqual(landingJourneyProgress(0, { sawMove: false, wantCause: false, checkForecast: false }), {
      current: 1,
      total: 3,
    });
    assert.deepEqual(landingJourneyProgress(1, { sawMove: true, wantCause: false, checkForecast: false }), {
      current: 2,
      total: 3,
    });
    assert.deepEqual(landingJourneyProgress(2, { sawMove: false, wantCause: false, checkForecast: false }), {
      current: 2,
      total: 2,
    });
    assert.deepEqual(landingJourneyProgress(2, { sawMove: true, wantCause: false, checkForecast: false }), {
      current: 3,
      total: 3,
    });
  });

  it('reads and writes the remembered choice without throwing when storage is missing', () => {
    const storage = memoryStorage();
    assert.equal(readStoredLandingJourney(storage), null);
    writeStoredLandingJourney({ choice: 'skipped', timestampMs: null }, storage);
    assert.equal(storage.store.get(LANDING_JOURNEY_KEY)?.includes('skipped'), true);
    assert.deepEqual(readStoredLandingJourney(storage), { choice: 'skipped', timestampMs: null });
    writeStoredLandingJourney({ choice: 'bottom-up', timestampMs: 1_766_401_200_000 }, storage);
    assert.deepEqual(readStoredLandingJourney(storage), {
      choice: 'bottom-up',
      timestampMs: 1_766_401_200_000,
    });
    storage.store.set(LANDING_JOURNEY_KEY, '{not json');
    assert.equal(readStoredLandingJourney(storage), null);
    storage.store.set(LANDING_JOURNEY_KEY, JSON.stringify({ choice: 'sideways' }));
    assert.equal(readStoredLandingJourney(storage), null);
    assert.equal(readStoredLandingJourney(null), null);
    writeStoredLandingJourney({ choice: 'top-down', timestampMs: null }, null);
    writeStoredLandingJourney({ choice: 'skipped', timestampMs: null }, storage);
    clearStoredLandingJourney(storage);
    assert.equal(readStoredLandingJourney(storage), null);
    clearStoredLandingJourney(null);
  });

  it('parses a pasted ISO time, epoch, Eastern clock, and timezone-free local time', () => {
    const iso = Date.parse('2026-12-22T11:00:00.000Z');
    assert.equal(parseJourneyTimestamp('2026-12-22T11:00:00.000Z'), iso);
    assert.equal(parseJourneyTimestamp(String(iso)), iso);
    const clock = formatEasternClock(iso);
    assert.equal(parseJourneyTimestamp(clock), iso);
    assert.equal(parseJourneyTimestamp('22 Dec 2026 6:00 AM EST'), iso);
    const localEt = parseJourneyTimestamp('2026-12-22T06:00');
    assert.equal(localEt, iso);
    assert.equal(parseJourneyTimestamp('Nov 1, 2026 1:30 AM EDT'), Date.parse('2026-11-01T05:30:00.000Z'));
    assert.equal(parseJourneyTimestamp('Nov 1, 2026 1:30 AM EST'), Date.parse('2026-11-01T06:30:00.000Z'));
    assert.equal(parseJourneyTimestamp('Dec 22, 2026 6:00 AM EDT'), Date.parse('2026-12-22T10:00:00.000Z'));
    assert.equal(parseJourneyTimestamp(''), null);
    assert.equal(parseJourneyTimestamp('not a time'), null);
  });

  it('picks the nearest live event to a pasted timestamp', () => {
    const events = [
      makeEvent({ id: 'early', date: '2026-12-21', title: 'Earlier', timestampMs: Date.parse('2026-12-21T15:00:00Z') }),
      makeEvent({ id: 'near', date: '2026-12-22', title: 'Near', timestampMs: Date.parse('2026-12-22T11:00:00Z') }),
      makeEvent({ id: 'late', date: '2026-12-22', title: 'Late', timestampMs: Date.parse('2026-12-22T18:00:00Z') }),
    ];
    assert.equal(nearestEventId(events, Date.parse('2026-12-22T11:10:00Z')), 'near');
    assert.equal(nearestEventId([], Date.parse('2026-12-22T11:10:00Z')), null);
  });

  it('groups causes, same-time movers, earlier movers, and opposite moves around a timestamp', () => {
    const t0 = Date.parse('2026-12-22T11:00:00Z');
    const cause = makeEvent({
      id: 'cause',
      date: '2026-12-21',
      title: 'Earlier driver',
      timestampMs: t0 - 20 * 3_600_000,
      priceMoves: [{ id: 'pm-cause', ticker: 'BTC-USD', priceDeltaPct: -3.1, bounceBack: 'no' }],
    });
    const focus = makeEvent({
      id: 'focus',
      date: '2026-12-22',
      title: 'The dip',
      timestampMs: t0,
      priceMoves: [{ id: 'pm-btc', ticker: 'BTC-USD', priceDeltaPct: -8.5, bounceBack: 'no' }],
    });
    const together = makeEvent({
      id: 'together',
      date: '2026-12-22',
      title: 'Same way',
      timestampMs: t0 + 30 * 60_000,
      priceMoves: [{ id: 'pm-mu', ticker: 'MU', priceDeltaPct: -6.2, bounceBack: 'no' }],
    });
    const mirror = makeEvent({
      id: 'mirror',
      date: '2026-12-22',
      title: 'Other way',
      timestampMs: t0 + 45 * 60_000,
      priceMoves: [{ id: 'pm-gld', ticker: 'GLD', priceDeltaPct: 2.1, bounceBack: 'no' }],
    });
    const later = makeEvent({
      id: 'later',
      date: '2026-12-23',
      title: 'Next day',
      timestampMs: t0 + JOURNEY_LOCKSTEP_WINDOW_MS + 3_600_000,
    });
    const older = makeEvent({
      id: 'older',
      date: '2026-08-15',
      title: 'Much earlier note',
      timestampMs: t0 - 120 * 24 * 3_600_000,
      priceMoves: [{ id: 'pm-older', ticker: 'BTC-USD', priceDeltaPct: -1.4, bounceBack: 'no' }],
    });
    const quietEarlier = makeEvent({
      id: 'quiet-earlier',
      date: '2026-12-21',
      title: 'Quiet earlier note',
      timestampMs: t0 - 18 * 3_600_000,
    });
    const grouped = journeyFocus({
      timestampMs: t0,
      events: [cause, focus, together, mirror, later, older, quietEarlier],
      edges: [
        {
          id: 'e-cause',
          source: 'cause',
          target: 'focus',
          type: 'contributes_to',
          label: 'contributes to',
          strength: 2,
        },
      ],
      eventGroups: [],
    });
    assert.equal(grouped.nearestEventId, 'focus');
    assert.deepEqual(
      grouped.causes.map((event) => event.id),
      ['cause']
    );
    assert.deepEqual(
      grouped.lockstep.map((row) => row.eventId),
      ['together']
    );
    assert.deepEqual(
      grouped.earlier.map((event) => event.id),
      ['cause']
    );
    const far = journeyFocus({
      timestampMs: t0,
      events: [later],
      edges: [],
    });
    assert.equal(far.nearestEventId, null);
    assert.deepEqual(far.lockstep, []);
    assert.deepEqual(far.mirror, []);
    assert.deepEqual(
      grouped.mirror.map((row) => row.eventId),
      ['mirror']
    );
    assert.equal(grouped.lockstep[0]?.pct, -6.2);
    assert.equal(grouped.mirror[0]?.pct, 2.1);
  });

  it('falls back to the 24h BTC move and ignores storage write failures', () => {
    const t0 = Date.parse('2026-12-22T11:00:00Z');
    const focus = makeEvent({
      id: 'focus',
      date: '2026-12-22',
      title: 'The dip',
      timestampMs: t0,
      btcMove24hPct: -4.2,
    });
    const grouped = journeyFocus({
      timestampMs: t0,
      events: [focus],
      edges: [],
    });
    assert.equal(grouped.nearestEventId, 'focus');
    assert.deepEqual(grouped.lockstep, []);
    assert.equal(nearestEventId([focus], Number.NaN), null);
    assert.equal(parseJourneyTimestamp('2026-12-22T11:00:00Z'), Date.parse('2026-12-22T11:00:00Z'));
    assert.deepEqual(
      forecastEvents([{ id: 'a', isForecast: true }, { id: 'b', isForecast: false }]).map((row) => row.id),
      ['a']
    );
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    assert.equal(readStoredLandingJourney(throwing), null);
    writeStoredLandingJourney({ choice: 'skipped', timestampMs: null }, throwing);
    clearStoredLandingJourney(throwing);
  });
});
