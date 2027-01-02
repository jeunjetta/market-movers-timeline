/**
 * Plain-language story copy for a chart flag (#229).
 * Every sentence comes from public mover text, linked movers, price moves,
 * or the latest verification check. Nothing here invents a cause.
 */

import { storyClassLabel, storyClassOf } from './chart-story-flags.js';
import { formatPct } from './graph-analytics.js';
import { moverLongText, moverShortText, truncateMoverText } from './mover-text.js';
import type { EventPriceMove, EventStatus, EventVerificationCheck } from '../types/market-graph.js';

/** Callout and flag-list labels stay short enough to read on the plot. */
export const STORY_FLAG_PHRASE_MAX = 42;

export interface StoryReadingMove {
  ticker: string;
  priceDeltaPct: number | null;
}

export interface StoryReadingEvent {
  id: string;
  title: string;
  shortLabel?: string;
  summary?: string;
  status: EventStatus;
  timestampMs: number;
  priceMoves?: readonly Pick<EventPriceMove, 'ticker' | 'priceDeltaPct'>[];
  latestVerification?: Pick<EventVerificationCheck, 'conclusion' | 'confidence' | 'shortText'> | null;
}

export interface StoryReading {
  happened: string;
  why: string | null;
  takeaway: string | null;
}

export interface StoryPanelReading extends StoryReading {
  eventId: string;
  classLabel: string;
  timeMs: number;
  expected: boolean;
  createdByName: string | null;
  verifierName: string | null;
  verifiedAtEt: string | null;
}

/** First sentence of the public long text, or the short text when that is all there is. */
export function storyHappened(event: StoryReadingEvent): string {
  const short = moverShortText({
    title: event.title,
    shortLabel: event.shortLabel ?? '',
    summary: event.summary ?? '',
  });
  const long = moverLongText({
    title: event.title,
    shortLabel: event.shortLabel ?? '',
    summary: event.summary ?? '',
  });
  if (!long || long === short) return short;
  const sentence = firstSentence(long);
  if (!sentence || sentence.length < 20) return short;
  return sentence;
}

const SENTENCE_ABBREVIATIONS = new Set([
  'sen',
  'sens',
  'rep',
  'reps',
  'gov',
  'dr',
  'mr',
  'mrs',
  'ms',
  'st',
  'am',
  'pm',
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'us',
  'uk',
  'inc',
  'corp',
  'co',
  'ltd',
  'vs',
  'eg',
  'ie',
  'no',
  'est',
]);
const MONTH_ABBREVIATIONS = new Set([
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);

/**
 * First sentence. A period ends the sentence only outside (), [], and quotes,
 * when the next word starts with an uppercase letter or a digit, brackets are
 * balanced, and the token before the period is not a known abbreviation.
 * With no safe split, the full text is returned.
 */
function firstSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  let paren = 0;
  let square = 0;
  let quote: '"' | "'" | '“' | '‘' | null = null;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index] ?? '';
    const next = trimmed[index + 1] ?? '';
    const prev = index > 0 ? (trimmed[index - 1] ?? '') : '';
    if (quote) {
      if (closesQuote(quote, char, next)) quote = null;
      continue;
    }
    const opened = opensQuote(char, prev);
    if (opened) {
      quote = opened;
      continue;
    }
    if (char === '(') paren += 1;
    else if (char === ')' && paren > 0) paren -= 1;
    else if (char === '[') square += 1;
    else if (char === ']' && square > 0) square -= 1;
    if (char !== '.' && char !== '!' && char !== '?') continue;
    if (paren !== 0 || square !== 0) continue;
    const rest = trimmed.slice(index + 1);
    if (char === '.' && continuesPastAbbreviation(trimmed.slice(0, index + 1), rest)) continue;
    if (rest.length === 0) return trimmed;
    if (/^\s+[A-Z0-9]/.test(rest)) return trimmed.slice(0, index + 1).trim();
  }
  return trimmed;
}

function opensQuote(char: string, prev: string): '"' | "'" | '“' | '‘' | null {
  if (char === '"' || char === '“' || char === '‘') return char;
  if (char === "'" && (prev === '' || /\s/.test(prev) || prev === '(' || prev === '[')) return "'";
  return null;
}

function closesQuote(quote: '"' | "'" | '“' | '‘', char: string, next: string): boolean {
  if (quote === '"') return char === '"';
  if (quote === '“') return char === '”' || char === '"';
  if (quote === '‘') return char === '’' || char === "'";
  return char === "'" && (next === '' || /[\s).,;:!?]/.test(next));
}

function continuesPastAbbreviation(current: string, rest: string): boolean {
  const abbreviation = trailingAbbreviation(current);
  if (!abbreviation) return false;
  if (MONTH_ABBREVIATIONS.has(abbreviation) && /^\s+[A-Z]/.test(rest)) return false;
  return true;
}

function trailingAbbreviation(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.endsWith('.')) return null;
  if (/(?:^|[^A-Za-z0-9])[A-Za-z]\.$/.test(trimmed)) return 'initial';
  const match = /([A-Za-z](?:\.?[A-Za-z])*)\.$/.exec(trimmed);
  if (!match?.[1]) return null;
  const key = match[1].replace(/\./g, '').toLowerCase();
  return SENTENCE_ABBREVIATIONS.has(key) ? key : null;
}

function movePhrase(moves: readonly StoryReadingMove[] | undefined): string {
  return (moves ?? [])
    .filter((move) => move.priceDeltaPct !== null && Number.isFinite(move.priceDeltaPct))
    .map((move) => `${move.ticker} ${formatPct(move.priceDeltaPct)}`)
    .join(', ');
}

/**
 * Linked movers and the recorded price moves, in their existing words.
 * Returns null when neither a linked mover nor a price move is stored.
 */
export function storyWhy(event: StoryReadingEvent, linked: readonly StoryReadingEvent[]): string | null {
  const parts: string[] = [];
  const nearest = linked
    .filter((item) => item.id !== event.id)
    .slice()
    .sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id))
    .slice(-4);
  for (const item of nearest) {
    const text = moverShortText({
      title: item.title,
      shortLabel: item.shortLabel ?? '',
      summary: item.summary ?? '',
    });
    if (!text) continue;
    const moves = movePhrase(item.priceMoves);
    parts.push(moves ? `${text}: ${moves}.` : `${text}.`);
  }
  const ownMoves = movePhrase(event.priceMoves);
  if (ownMoves) parts.push(ownMoves.endsWith('.') ? ownMoves : `${ownMoves}.`);
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Movers that explain this story. Earlier members of the smallest group that
 * contains the event stay; members that only belong to a larger group do not.
 * A linked cause outside those groups stays.
 */
export function storyLinkedMovers<T extends { id: string }>(
  eventId: string,
  linked: readonly T[],
  groups: readonly { memberIds: readonly string[] }[]
): T[] {
  const containing = groups.filter((group) => group.memberIds.includes(eventId));
  if (containing.length === 0) return [...linked];
  const smallest = containing.reduce((best, group) =>
    group.memberIds.length < best.memberIds.length ? group : best
  );
  const keep = new Set(smallest.memberIds);
  const largerOnly = new Set<string>();
  for (const group of containing) {
    if (group === smallest) continue;
    for (const memberId of group.memberIds) {
      if (!keep.has(memberId)) largerOnly.add(memberId);
    }
  }
  return linked.filter((item) => keep.has(item.id) || !largerOnly.has(item.id));
}

/** Stored check score as words. The raw number stays off the story. */
export function confidenceWords(confidence: number): string | null {
  if (!Number.isFinite(confidence)) return null;
  if (confidence >= 90) return 'very sure';
  if (confidence >= 75) return 'fairly sure';
  if (confidence >= 50) return 'somewhat sure';
  return 'not very sure';
}

export function storyTakeaway(event: StoryReadingEvent, nowMs: number): string | null {
  const check = event.latestVerification;
  if (!check) {
    const classKey = storyClassOf(event.status, event.timestampMs, nowMs);
    return storyClassLabel(classKey);
  }
  const classKey = storyClassOf(check.conclusion, event.timestampMs, nowMs);
  const conclusion = check.shortText.trim();
  const sure = confidenceWords(check.confidence);
  const checked = storyClassLabel(classKey);
  const repeatsTitle =
    conclusion.length > 0 &&
    (conclusion === event.title.trim() || conclusion === (event.shortLabel ?? '').trim());
  const lead = !conclusion || repeatsTitle ? '' : /[.!?]$/.test(conclusion) ? conclusion : `${conclusion}.`;
  const checkLine = sure ? `${checked}. The check is ${sure}.` : `${checked}.`;
  return lead ? `${lead} ${checkLine}` : checkLine;
}

export function storyReading(input: {
  event: StoryReadingEvent;
  linked: readonly StoryReadingEvent[];
  nowMs: number;
}): StoryReading {
  return {
    happened: storyHappened(input.event),
    why: storyWhy(input.event, input.linked),
    takeaway: storyTakeaway(input.event, input.nowMs),
  };
}

/** Short chart label cut from the existing short text. Does not rewrite it. */
export function storyFlagPhrase(text: string): string {
  return truncateMoverText(text, STORY_FLAG_PHRASE_MAX);
}

export function chartLineCaption(input: { flags: boolean; windowLines: boolean }): string | null {
  if (input.flags && input.windowLines) {
    return 'Dashed lines mark each numbered story. Start and End mark the price at the beginning and end of this event window.';
  }
  if (input.flags) return 'Dashed lines mark each numbered story.';
  if (input.windowLines) {
    return 'Start and End mark the price at the beginning and end of this event window.';
  }
  return null;
}
