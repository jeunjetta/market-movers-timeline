/**
 * Landing-page journey questions (#190).
 * Two or three yes/no answers steer the reader into a cause search or a
 * prediction check. The choice is remembered in localStorage.
 */

import type { EventGroupMembership, EventPriceMove, MarketGraphEdge } from '../types/market-graph.js';
import { ledUpToEvents } from './chart-led-up-to.js';
import { isEventId } from './comment-draft.js';
import { fromEtWallMs } from './et-ticks.js';

export const LANDING_JOURNEY_KEY = 'mmt-landing-journey';

export const LANDING_AUTO_EVENT_KEY = 'mmt-landing-auto-event';

export const JOURNEY_LOCKSTEP_WINDOW_MS = 6 * 3_600_000;

export const JOURNEY_EARLIER_LOOKBACK_MS = 48 * 3_600_000;

export type LandingJourneyChoice = 'bottom-up' | 'top-down' | 'skipped';

export interface LandingJourneyState {
  choice: LandingJourneyChoice;
  timestampMs: number | null;
}

export interface LandingJourneyAnswers {
  sawMove: boolean;
  wantCause: boolean;
  checkForecast: boolean;
}

export interface LandingJourneyQuestion {
  id: keyof LandingJourneyAnswers;
  prompt: string;
  yes: 'Yes';
  no: 'No';
}

export const LANDING_JOURNEY_QUESTIONS: readonly LandingJourneyQuestion[] = [
  { id: 'sawMove', prompt: 'Did you see a big price move?', yes: 'Yes', no: 'No' },
  { id: 'wantCause', prompt: 'Do you want to know what caused it?', yes: 'Yes', no: 'No' },
  {
    id: 'checkForecast',
    prompt: 'Are you checking whether a predicted event moved the market?',
    yes: 'Yes',
    no: 'No',
  },
];

export const LANDING_JOURNEY_SKIP = 'Skip';

export const LANDING_JOURNEY_TIMESTAMP_PROMPT = 'Paste or pick the time of the move';

export const LANDING_JOURNEY_TIMESTAMP_HINT =
  'Use a time from the chart, such as Dec 22, 2026 6:00 AM EST. Times are US Eastern.';

const CHOICES = new Set<LandingJourneyChoice>(['bottom-up', 'top-down', 'skipped']);

const MONTHS: Record<string, number> = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
};

/** Cause search wins when the reader wants the cause; otherwise a prediction check. */
export function resolveLandingJourney(answers: LandingJourneyAnswers): LandingJourneyChoice {
  if (answers.sawMove && answers.wantCause) return 'bottom-up';
  if (answers.checkForecast) return 'top-down';
  return 'skipped';
}

/** Next question index after an answer, or null when the questions are done. */
export function nextLandingJourneyIndex(
  questionIndex: number,
  answers: LandingJourneyAnswers
): number | null {
  if (questionIndex === 0 && !answers.sawMove) return 2;
  if (questionIndex === 1 && answers.wantCause) return null;
  const next = questionIndex + 1;
  return next < LANDING_JOURNEY_QUESTIONS.length ? next : null;
}

/** Which remaining question the reader is on. */
export function landingJourneyProgress(
  questionIndex: number,
  answers: LandingJourneyAnswers
): { current: number; total: number } {
  if (questionIndex <= 0) return { current: 1, total: 3 };
  if (questionIndex === 1) return { current: 2, total: 3 };
  if (!answers.sawMove) return { current: 2, total: 2 };
  return { current: 3, total: 3 };
}

export function readStoredLandingJourney(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.localStorage
): LandingJourneyState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LANDING_JOURNEY_KEY);
    if (raw == null || raw === '') return null;
    const parsed = JSON.parse(raw) as { choice?: unknown; timestampMs?: unknown };
    if (typeof parsed.choice !== 'string' || !CHOICES.has(parsed.choice as LandingJourneyChoice)) {
      return null;
    }
    const timestampMs =
      typeof parsed.timestampMs === 'number' && Number.isFinite(parsed.timestampMs)
        ? parsed.timestampMs
        : null;
    return { choice: parsed.choice as LandingJourneyChoice, timestampMs };
  } catch {
    return null;
  }
}

export function writeStoredLandingJourney(
  state: LandingJourneyState,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.localStorage
): void {
  if (!storage) return;
  try {
    storage.setItem(
      LANDING_JOURNEY_KEY,
      JSON.stringify({
        choice: state.choice,
        timestampMs: state.timestampMs,
      })
    );
  } catch {
    // Private browsing can refuse localStorage writes.
  }
}

export function clearStoredLandingJourney(
  storage: Pick<Storage, 'removeItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.localStorage
): void {
  if (!storage) return;
  try {
    storage.removeItem(LANDING_JOURNEY_KEY);
  } catch {
    // Private browsing can refuse localStorage writes.
  }
}

export function readLandingAutoEventId(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.sessionStorage
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LANDING_AUTO_EVENT_KEY);
    if (!raw || !isEventId(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

export function writeLandingAutoEventId(
  eventId: string,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.sessionStorage
): void {
  if (!storage || !isEventId(eventId)) return;
  try {
    storage.setItem(LANDING_AUTO_EVENT_KEY, eventId);
  } catch {
    // Private browsing can refuse sessionStorage writes.
  }
}

export function clearLandingAutoEventId(
  storage: Pick<Storage, 'removeItem'> | null | undefined = typeof window === 'undefined'
    ? null
    : window.sessionStorage
): void {
  if (!storage) return;
  try {
    storage.removeItem(LANDING_AUTO_EVENT_KEY);
  } catch {
    // Private browsing can refuse sessionStorage writes.
  }
}

/**
 * A `?event=` value is an explicit deep link unless this tab reloaded the
 * landing auto-select that the app itself wrote into the URL.
 * When navigation timing is missing, a URL event that matches the remembered
 * auto-select is treated as that landing state.
 */
export function explicitDeepLinkEventId(input: {
  urlEventId: string | null;
  navigationType: string | null;
  autoEventId: string | null;
}): string | null {
  if (!input.urlEventId) return null;
  if (
    input.autoEventId === input.urlEventId &&
    (input.navigationType === 'reload' || input.navigationType == null)
  ) {
    return null;
  }
  return input.urlEventId;
}

export function readInitialDeepLinkEventId(): string | null {
  if (typeof window === 'undefined') return null;
  const urlEventId = new URLSearchParams(window.location.search).get('event');
  const safeUrlEventId = urlEventId && isEventId(urlEventId) ? urlEventId : null;
  const navigation = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  return explicitDeepLinkEventId({
    urlEventId: safeUrlEventId,
    navigationType: navigation?.type ?? null,
    autoEventId: readLandingAutoEventId(),
  });
}

function wallMsFromParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
): number {
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function easternInstant(
  year: number,
  month: number,
  day: number,
  hour12: number,
  minute: number,
  period: string,
  zone: string
): number | null {
  if (month < 1 || month > 12) return null;
  let hour = hour12;
  if (period === 'AM') {
    if (hour === 12) hour = 0;
  } else if (hour !== 12) {
    hour += 12;
  }
  const wall = wallMsFromParts(year, month, day, hour, minute);
  const offsetMinutes = zone === 'EDT' ? -240 : -300;
  return wall - offsetMinutes * 60_000;
}

function parseEasternClock(raw: string): number | null {
  const monthFirst = raw.match(
    /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) (AM|PM) (EST|EDT)$/
  );
  if (monthFirst) {
    const month = MONTHS[monthFirst[1]!];
    if (!month) return null;
    return easternInstant(
      Number(monthFirst[3]),
      month,
      Number(monthFirst[2]),
      Number(monthFirst[4]),
      Number(monthFirst[5]),
      monthFirst[6]!,
      monthFirst[7]!
    );
  }
  const dayFirst = raw.match(
    /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{1,2}):(\d{2}) (AM|PM) (EST|EDT)$/
  );
  if (!dayFirst) return null;
  const month = MONTHS[dayFirst[2]!];
  if (!month) return null;
  return easternInstant(
    Number(dayFirst[3]),
    month,
    Number(dayFirst[1]),
    Number(dayFirst[4]),
    Number(dayFirst[5]),
    dayFirst[6]!,
    dayFirst[7]!
  );
}

function parseLocalEastern(raw: string): number | null {
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const wall = wallMsFromParts(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    match[6] ? Number(match[6]) : 0
  );
  return fromEtWallMs(wall);
}

/** Parse a pasted timestamp. Timezone-free values are read as US Eastern. */
export function parseJourneyTimestamp(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^\d{12,13}$/.test(text)) {
    const ms = Number(text);
    return Number.isFinite(ms) ? ms : null;
  }
  const clock = parseEasternClock(text);
  if (clock != null) return clock;
  const local = parseLocalEastern(text);
  if (local != null) return local;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface JourneyEventLike {
  id: string;
  timestampMs: number;
  priceMoves?: readonly EventPriceMove[];
  btcMove24hPct?: number | null;
}

export function nearestEventId(
  events: readonly { id: string; timestampMs: number }[],
  timestampMs: number
): string | null {
  if (!Number.isFinite(timestampMs)) return null;
  let bestId: string | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const event of events) {
    if (!Number.isFinite(event.timestampMs)) continue;
    const delta = Math.abs(event.timestampMs - timestampMs);
    if (delta < bestDelta || (delta === bestDelta && (bestId === null || event.id > bestId))) {
      bestDelta = delta;
      bestId = event.id;
    }
  }
  return bestId;
}

export interface JourneyMoveRow {
  eventId: string;
  ticker: string;
  pct: number;
}

export interface JourneyFocusResult<T extends JourneyEventLike> {
  nearestEventId: string | null;
  causes: T[];
  lockstep: JourneyMoveRow[];
  earlier: T[];
  mirror: JourneyMoveRow[];
}

function signedMove(event: JourneyEventLike): { ticker: string; pct: number } | null {
  for (const move of event.priceMoves ?? []) {
    if (move.priceDeltaPct != null && Number.isFinite(move.priceDeltaPct) && move.priceDeltaPct !== 0) {
      return { ticker: move.ticker, pct: move.priceDeltaPct };
    }
  }
  if (event.btcMove24hPct != null && Number.isFinite(event.btcMove24hPct) && event.btcMove24hPct !== 0) {
    return { ticker: 'BTC-USD', pct: event.btcMove24hPct };
  }
  return null;
}

/**
 * Causes, same-window movers, earlier movers, and opposite-direction moves
 * around a reader-chosen timestamp. Uses live public events only.
 */
export function journeyFocus<T extends JourneyEventLike>(input: {
  timestampMs: number;
  events: readonly T[];
  edges: readonly MarketGraphEdge[];
  eventGroups?: readonly EventGroupMembership[];
}): JourneyFocusResult<T> {
  const windowStart = input.timestampMs - JOURNEY_LOCKSTEP_WINDOW_MS;
  const windowEnd = input.timestampMs + JOURNEY_LOCKSTEP_WINDOW_MS;
  const nearestCandidateId = nearestEventId(input.events, input.timestampMs);
  const nearestCandidate = nearestCandidateId
    ? input.events.find((event) => event.id === nearestCandidateId) ?? null
    : null;
  const nearest =
    nearestCandidate &&
    nearestCandidate.timestampMs >= windowStart &&
    nearestCandidate.timestampMs <= windowEnd
      ? nearestCandidate
      : null;
  const nearestId = nearest?.id ?? null;
  const causes = nearest
    ? ledUpToEvents(nearest.id, input.events, input.edges, input.eventGroups ?? [])
    : [];
  const earlierStart = windowStart - JOURNEY_EARLIER_LOOKBACK_MS;
  const earlier = input.events
    .filter(
      (event) =>
        Number.isFinite(event.timestampMs) &&
        event.timestampMs < windowStart &&
        event.timestampMs >= earlierStart &&
        event.id !== nearestId &&
        signedMove(event) != null
    )
    .sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id));
  const primary = nearest ? signedMove(nearest) : null;
  const lockstep: JourneyMoveRow[] = [];
  const mirror: JourneyMoveRow[] = [];
  if (primary) {
    const primarySign = Math.sign(primary.pct);
    for (const event of input.events) {
      if (event.id === nearestId) continue;
      if (!Number.isFinite(event.timestampMs)) continue;
      if (event.timestampMs < windowStart || event.timestampMs > windowEnd) continue;
      const move = signedMove(event);
      if (!move) continue;
      const row = { eventId: event.id, ticker: move.ticker, pct: move.pct };
      if (Math.sign(move.pct) === primarySign) lockstep.push(row);
      else mirror.push(row);
    }
    lockstep.sort((a, b) => a.eventId.localeCompare(b.eventId));
    mirror.sort((a, b) => a.eventId.localeCompare(b.eventId));
  }
  return { nearestEventId: nearestId, causes, lockstep, earlier, mirror };
}

export function forecastEvents<T extends { isForecast?: boolean }>(events: readonly T[]): T[] {
  return events.filter((event) => event.isForecast === true);
}
