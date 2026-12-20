/**
 * V2 Multi-Tab Sheet Importer (`server/v2-sheet-importer.ts`)
 *
 * Ingests 7 v2 tabs matching `docs/SCHEMA.md`:
 * - movers, verified, price_move, event_groups, actors, links, sources
 *
 * Features:
 * - Strict validation before any writes (rejects invalid rows with detailed errors)
 * - Variance shorthand parsing via `parseVarianceSeconds()`
 * - Logical FK integrity checks across the batch
 * - Privacy guardrail (P0): rejects rows containing personal trading data
 * - Batch upserts into DuckDbStore
 * - Optional Google Sheet fetch (`fetchV2SheetTabs`) and `dryRun` (`importV2Sheet`)
 *
 * Keeps existing legacy 13-column flat-sheet sync and `/api/market/graph` behavior 100% intact.
 */

import {
  parseVarianceSeconds,
  type DuckDbStore,
  type V2TableCounts,
  type Mover,
  type Verified,
  type PriceMove,
  type EventGroup,
  type Actor,
  type Link,
  type Source,
} from './duckdb-store.js';

export interface V2ImportError {
  tab: string;
  row: number;
  field?: string;
  message: string;
}

export interface V2ImportSummary {
  success: boolean;
  errors: V2ImportError[];
  counts: V2TableCounts;
  /** True when `counts` are rows in the tables after the write, not rows read. */
  tableCounts?: boolean;
}

export interface V2TabData {
  movers?: Record<string, unknown>[];
  verified?: Record<string, unknown>[];
  price_move?: Record<string, unknown>[];
  event_groups?: Record<string, unknown>[];
  actors?: Record<string, unknown>[];
  links?: Record<string, unknown>[];
  sources?: Record<string, unknown>[];
}

export const V2_TAB_NAMES = [
  'movers',
  'verified',
  'price_move',
  'event_groups',
  'actors',
  'links',
  'sources',
] as const;

export type V2TabName = (typeof V2_TAB_NAMES)[number];

/** Thrown for a bad sheet id, a failed tab fetch, or a missing import input. Maps to HTTP 400. */
export class V2SheetInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'V2SheetInputError';
  }
}

/** Google Sheet ids are a tight token so the fetch URL cannot be steered off docs.google.com. */
const SHEET_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

const BOUNCE_BACK_VALUES = new Set(['no', 'yes', 'partial']);

export interface V2ExistingIds {
  movers?: Set<string>;
  priceMoves?: Set<string>;
  eventGroups?: Set<string>;
  actors?: Set<string>;
}

export interface ImportV2SheetInput {
  sheetId?: string;
  /** CSV text keyed by tab name. When any tab is present, the sheet is not fetched. */
  tabs?: Partial<Record<V2TabName, string>>;
  /** Parse, privacy-check, and validate foreign keys without writing. */
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  existingIds?: V2ExistingIds;
}

const VERIFIED_CONCLUSIONS = new Set(['confirmed', 'refuted', 'inconclusive', 'pending']);

const ACTOR_ENTITY_TYPES = new Set(['person', 'organisation', 'regulator', 'verifier']);
const ACTOR_CREDIBILITY = new Set(['high', 'medium', 'low', 'unknown']);

const LINK_NODE_TYPES = new Set(['mover', 'price_move', 'event_group', 'actor']);
const LINK_TYPES = new Set([
  'triggered_by', 'in_response_to', 'in_anticipation_of', 'member_of', 'involves', 'friend_of', 'motivated_by',
]);
const LINK_SKEW = new Set(['positive', 'negative', 'neutral', 'mixed']);

const SOURCE_TARGET_TYPES = new Set(['mover', 'verified']);
const SOURCE_TYPES = new Set(['article', 'tweet', 'filing', 'video', 'press_release', 'report', 'blog', 'forum', 'data_feed']);
const POTENTIAL_IMPACT_VALUES = new Set(['high', 'medium', 'low', 'unknown']);

const PRIVACY_BLOCKLIST_FIELDS = new Set([
  'stop_loss', 'stoploss', 'stop-loss',
  'position_size', 'positionsize', 'position-size',
  'my_trade', 'mytrade', 'my-trade',
  'personal_note', 'personalnote', 'personal-note',
  'my_position', 'myposition', 'my-position',
  'wallet_address', 'walletaddress', 'wallet-address',
  'account_id', 'accountid', 'account-id',
  'private_key', 'privatekey', 'private-key',
  'holdings', 'my_holdings', 'myholdings',
  'entry_price', 'entryprice', 'entry-price',
  'exit_price', 'exitprice', 'exit-price',
  'pnl', 'profit_loss', 'profitloss',
  'trade_size', 'tradesize', 'trade-size',
]);

const PRIVACY_CONTENT_PATTERNS = [
  /\bmy\s+(?:stop[- ]?loss|stops?|position|trade|holdings?|portfolio|order|entry|exit|coins?|watchlists?)\b/i,
  /\b(?:our|her|his|their)\s+(?:stops?|holdings?|portfolio|positions|coins?|watchlists?)\b/i,
  /\bpersonal\s+(holdings?|portfolio|trade|position|note|account|watchlist|coins?)\b/i,
  /\b(ibkr|interactive\s+brokers?)\s+(order|position|account|stop)\b/i,
  /\bmy\s+(ibkr|broker|brokerage)\b/i,
  /\b(set|placed?|moved?)\s+my\s+stop\b/i,
  /\bstop[- ]?loss\s+(at|order|set|triggered)\b/i,
  /\bmy\s+(wallet|address|account)\s*(is|:|\s+0x)/i,
  /\b0x[a-fA-F0-9]{40}\b/,
  /\bbc1[a-zA-HJ-NP-Z0-9]{39,59}\b/,
  /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/,
  // Personal pronoun or possessive after "token unlocks for". A public schedule
  // ("Token unlocks for SOL this week") has neither and must pass.
  // Apostrophes include the straight quote and the curly quote.
  /\btoken\s+unlocks?\s+for\s+(?:my|our|her|his|their|[a-z]+['’]s)\b/i,
  /\b(?:internal|bot)\s+estimate\b/i,
];

/**
 * Well-known public corporate, sovereign, and institutional treasuries (issue #1).
 * Used when the actors tab does not list the institution. Matched case-insensitively.
 * Possessive coins, stops, and watchlists stay blocked for every subject.
 */
const BUILTIN_PUBLIC_INSTITUTIONS = new Set([
  'microstrategy',
  'strategy',
  'tesla',
  'blackrock',
  'fidelity',
  'grayscale',
  'coinbase',
  'tether',
  'circle',
  'bitwise',
  'vaneck',
  'metaplanet',
  'marathon',
  'riot',
  'gamestop',
  'el salvador',
  'ark',
]);

/** Collective company subjects. `have` / `collectively` may sit between the phrase and the verb. */
const COLLECTIVE_COMPANY_SUBJECTS = new Set([
  'publicly listed companies',
  'publicly listed company',
  'listed companies',
  'listed company',
  'public companies',
  'public company',
  'public listed companies',
  'public listed company',
]);
for (const subject of COLLECTIVE_COMPANY_SUBJECTS) BUILTIN_PUBLIC_INSTITUTIONS.add(subject);

/** Prepositions that can open a leading adjunct before the real subject. */
const SUBJECT_PREPOSITIONS = new Set([
  'at', 'from', 'of', 'with', 'in', 'on', 'by', 'for', 'to',
  'into', 'onto', 'upon', 'about', 'against', 'among', 'between',
  'through', 'during', 'without', 'within', 'over', 'under', 'near',
  'via', 'after', 'before',
]);

const SUBJECT_ARTICLES = new Set(['a', 'an', 'the']);
const SUBJECT_LEAD_ADJUNCTS = new Set([
  'yesterday', 'today', 'tomorrow', 'breaking',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
]);

const PUBLIC_INSTITUTION_ENTITY_TYPES = new Set(['organization', 'organisation', 'regulator']);

/**
 * Single-word institution names that are also ordinary English words.
 * A trade headline may use one only when that token is capitalized (`Strategy`, not `strategy`).
 */
const CAPITALIZED_COMMON_INSTITUTIONS = new Set(['strategy', 'circle', 'ark', 'riot', 'block']);

export type PrivacyCheckOptions = {
  /** Lowercased institution names from the actors tab, plus any caller-supplied names. */
  publicInstitutions?: ReadonlySet<string>;
  /** Uppercased tickers taken from organisation and regulator actor rows. */
  publicTickers?: ReadonlySet<string>;
};

function normalizeInstitutionName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Names of actors whose entity type is an organisation or regulator.
 * `organization` is accepted as the same type as `organisation`.
 * Person and verifier rows are not included.
 */
export function publicInstitutionNamesFromActors(rows: Record<string, unknown>[]): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    const entityType = normalizeInstitutionName(String(row.entity_type ?? ''));
    if (!PUBLIC_INSTITUTION_ENTITY_TYPES.has(entityType)) continue;
    const name = normalizeInstitutionName(String(row.name ?? ''));
    if (name && name !== 'null' && name !== 'undefined') names.add(name);
  }
  return names;
}

const ACTOR_TICKER_TOKEN = /^[A-Z][A-Z0-9]{0,7}$/;
const ACTOR_EXCHANGE_TICKER = /^[A-Z][A-Z0-9 .&/-]{0,32}:\s*([A-Z][A-Z0-9]{0,7})$/;
const ACTOR_TICKER_FIELD_KEYS = new Set(['ticker', 'ticker/exchange', 'tickerexchange', 'exchange']);

function actorFieldText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map((item) => String(item)).join(' ');
  return String(value);
}

function actorTickerFieldKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_]+/g, '');
}

/** Blank staging is live. Any staging value, including `delete`, is not. */
function actorRowIsLive(row: Record<string, unknown>): boolean {
  return actorFieldText(row.staging).trim() === '';
}

/**
 * Bare ticker from a ticker/exchange cell.
 * `COIN`, `Nasdaq: COIN`, and `NYSE: X` all become the ticker token.
 */
function tickerFromExchangeField(value: unknown, allowBareTicker: boolean): string | null {
  const text = actorFieldText(value).trim().toUpperCase().replace(/^\(|\)$/g, '').trim();
  if (!text) return null;
  if (allowBareTicker && ACTOR_TICKER_TOKEN.test(text)) return text;
  const listed = text.match(ACTOR_EXCHANGE_TICKER);
  return listed?.[1] ?? null;
}

/**
 * Tickers from live organisation and regulator actor rows.
 * Only the ticker / ticker-exchange / exchange field is read, so all-caps
 * text in `name`, `role`, `bio`, or `tags` is ignored. Person rows are
 * ignored, so a personal name such as `DAVE` is never treated as a ticker.
 */
export function publicTickersFromActors(rows: Record<string, unknown>[]): Set<string> {
  const tickers = new Set<string>();
  for (const row of rows) {
    const entityType = normalizeInstitutionName(String(row.entity_type ?? ''));
    if (!PUBLIC_INSTITUTION_ENTITY_TYPES.has(entityType)) continue;
    if (!actorRowIsLive(row)) continue;
    for (const [key, value] of Object.entries(row)) {
      const field = actorTickerFieldKey(key);
      if (!ACTOR_TICKER_FIELD_KEYS.has(field)) continue;
      const ticker = tickerFromExchangeField(value, field !== 'exchange');
      if (ticker) tickers.add(ticker);
    }
  }
  return tickers;
}

function isTreasuryNoun(noun: string): boolean {
  return noun === 'holding' || noun === 'holdings' || noun === 'portfolio' || noun === 'position' || noun === 'positions';
}

function subjectIsPublicInstitution(subject: string, extra?: ReadonlySet<string>): boolean {
  const normalized = normalizeInstitutionName(subject);
  if (!normalized) return false;
  if (BUILTIN_PUBLIC_INSTITUTIONS.has(normalized)) return true;
  return extra?.has(normalized) === true;
}

function tailNamesPublicInstitution(words: string[], extra?: ReadonlySet<string>): boolean {
  const tail = words.slice(-6);
  return tail.some((_, start) => subjectIsPublicInstitution(tail.slice(start).join(' '), extra));
}

/**
 * Possessive coins, stops, watchlists, holdings, portfolios, and positions are personal.
 * Holdings, portfolio, and positions are allowed only when the subject is a public
 * institution from the built-in list or the actors tab. Straight and curly apostrophes both count.
 */
function possessiveHoldingIsPersonal(text: string, extra?: ReadonlySet<string>): boolean {
  const pattern = /['’]s\s+(?:[a-z0-9]+\s+){0,6}(coins?|holdings?|portfolio|positions?|stops?|watchlist)\b/gi;
  for (const match of text.matchAll(pattern)) {
    const noun = match[1]!.toLowerCase();
    if (isTreasuryNoun(noun)) {
      const before = text.slice(0, match.index ?? 0);
      const words = before.match(/[A-Za-z0-9]+/g) ?? [];
      if (tailNamesPublicInstitution(words, extra)) continue;
    }
    return true;
  }
  return false;
}

const TRADE_QUANTITY = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const TRADE_ASSET = String.raw`(?:btc|eth|shares?|coins?|units?)`;
const OWN_QUANTITY_PATTERN = new RegExp(String.raw`\bown\s+${TRADE_QUANTITY}\s*${TRADE_ASSET}\b`, 'i');
const BOUGHT_SOLD_HOLDING_SOURCE = String.raw`\b(?:bought|sold|holding)\s+${TRADE_QUANTITY}\s*${TRADE_ASSET}\b`;
const FIRST_PERSON_SUBJECT = /\b(?:i|we|my|our|mine|ours)\b/i;
/** Spreadsheet cells stay well below this. Longer privacy input fails closed. */
const MAX_PRIVACY_CONTENT_LENGTH = 100_000;
/** Nested `()`, `[]`, or `{}` deeper than this fails closed. */
const MAX_BRACKET_DEPTH = 32;
const TRAILING_PUNCTUATION_CHARS = new Set([':', ';', ',', '.', '-', '\u2013', '\u2014', '\u2026']);
const NON_PERSON_POSSESSIVE = new Set([
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'today', 'yesterday', 'tomorrow',
  'week', 'month', 'year', 'quarter', 'day',
  'market', 'session', 'world', 'industry', 'sector',
  'company', 'firm', 'fund', 'issuer', 'exchange', 'bank', 'treasury',
  'crypto', 'bitcoin', 'ethereum',
]);

function clauseImmediatelyBefore(textBefore: string): string {
  for (let i = textBefore.length - 1; i >= 0; i--) {
    const char = textBefore[i];
    if (char === ';' || char === '\n' || char === '.') return textBefore.slice(i + 1);
  }
  return textBefore;
}

function isAsciiSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v';
}

function skipTrailingSpace(text: string, end: number): number {
  let i = end;
  while (i > 0 && isAsciiSpace(text[i - 1]!)) i -= 1;
  return i;
}

function consumeTrailingPunctuation(text: string, end: number): number {
  let i = end;
  while (i > 0) {
    const char = text[i - 1]!;
    if (isAsciiSpace(char) || TRAILING_PUNCTUATION_CHARS.has(char)) {
      i -= 1;
      continue;
    }
    break;
  }
  return i;
}

function consumeTrailingPossessive(text: string, end: number): number {
  if (end >= 2 && (text[end - 2] === "'" || text[end - 2] === '’') && text[end - 1] === 's') {
    return end - 2;
  }
  return end;
}

function consumeTrailingAdverb(text: string, end: number): number {
  const i = skipTrailingSpace(text, end);
  if (i < 4) return end;
  const word = text.slice(i - 4, i);
  if (word.toLowerCase() !== 'also') return end;
  const before = i - 4;
  if (before === 0 || !isAsciiSpace(text[before - 1]!)) return end;
  return skipTrailingSpace(text, before);
}

function consumeTrailingForm(text: string, end: number): number {
  let i = skipTrailingSpace(text, end);
  let letters = 0;
  while (i > 0 && letters < 3 && /[A-Za-z]/.test(text[i - 1]!)) {
    i -= 1;
    letters += 1;
  }
  if (letters < 1 || i === 0 || text[i - 1] !== '-') return end;
  i -= 1;
  let digits = 0;
  while (i > 0 && digits < 2 && text[i - 1]! >= '0' && text[i - 1]! <= '9') {
    i -= 1;
    digits += 1;
  }
  if (digits < 1 || i === 0 || !isAsciiSpace(text[i - 1]!)) return end;
  return skipTrailingSpace(text, i);
}

function consumeTrailingTicker(text: string, end: number, tickers?: ReadonlySet<string>): number {
  if (!tickers || tickers.size === 0) return end;
  let i = skipTrailingSpace(text, end);
  if (i === 0 || text[i - 1] !== ')') return end;
  i -= 1;
  i = skipTrailingSpace(text, i);
  const tickerEnd = i;
  while (i > 0 && tickerEnd - i < 8 && /[A-Z0-9]/.test(text[i - 1]!)) i -= 1;
  const ticker = text.slice(i, tickerEnd);
  if (!/^[A-Z][A-Z0-9]{0,7}$/.test(ticker) || !tickers.has(ticker)) return end;
  i = skipTrailingSpace(text, i);
  if (i === 0 || text[i - 1] !== '(') return end;
  i -= 1;
  const before = skipTrailingSpace(text, i);
  if (before === 0) return end;
  return before;
}

function maxBracketDepth(text: string): number {
  let depth = 0;
  let max = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
      if (depth > max) max = depth;
      if (max > MAX_BRACKET_DEPTH) return max;
    } else if ((char === ')' || char === ']' || char === '}') && depth > 0) {
      depth -= 1;
    }
  }
  return max;
}

function privacyInputExceedsBounds(text: string): boolean {
  return text.length > MAX_PRIVACY_CONTENT_LENGTH || maxBracketDepth(text) > MAX_BRACKET_DEPTH;
}

function stripTradeSubjectFiller(text: string, tickers?: ReadonlySet<string>): string {
  let end = text.length;
  while (end > 0) {
    const before = end;
    end = consumeTrailingTicker(text, end, tickers);
    end = consumeTrailingForm(text, end);
    end = consumeTrailingAdverb(text, end);
    end = consumeTrailingPunctuation(text, end);
    end = consumeTrailingPossessive(text, end);
    if (end === before) break;
  }
  return text.slice(0, end);
}

/**
 * `according to <Name>'s <reporting noun>` (e.g. "According to Lookonchain's monitoring")
 * attributes a statement to a named third-party source. It is not a personal possessive (#82).
 * Without "according to", a possessive such as "Alex's report" stays personal.
 */
const SOURCE_ATTRIBUTION_NOUNS = new Set([
  'monitoring',
  'data',
  'report',
  'reports',
  'reporting',
  'analysis',
  'figures',
  'tracker',
  'tracking',
  'research',
]);

function possessiveIsSourceAttribution(clause: string, apostropheIndex: number, ownerStart: number): boolean {
  const lead = clause.slice(0, ownerStart);
  if (!/\baccording\s+to\s+(?:the\s+)?$/i.test(lead)) return false;
  const after = clause.slice(apostropheIndex).replace(/^['’]s\b/i, '');
  const next = after.match(/^\s+([A-Za-z]+)/);
  return next ? SOURCE_ATTRIBUTION_NOUNS.has(next[1]!.toLowerCase()) : false;
}

function personalPossessiveBefore(textBefore: string, extra?: ReadonlySet<string>): boolean {
  const clause = clauseImmediatelyBefore(textBefore);
  const pattern = /['’]s\b/gi;
  for (const match of clause.matchAll(pattern)) {
    const before = clause.slice(0, match.index ?? 0);
    const words = before.match(/[A-Za-z0-9]+/g) ?? [];
    const owner = words[words.length - 1]?.toLowerCase() ?? '';
    if (NON_PERSON_POSSESSIVE.has(owner)) continue;
    const ownerMatch = before.match(/[A-Za-z0-9]+$/);
    const ownerStart = ownerMatch ? before.length - ownerMatch[0].length : before.length;
    if (possessiveIsSourceAttribution(clause, match.index ?? 0, ownerStart)) continue;
    if (!tailNamesPublicInstitution(words, extra)) return true;
  }
  return false;
}

function commonInstitutionIsCapitalized(words: string[]): boolean {
  const normalized = normalizeInstitutionName(words.join(' '));
  if (!CAPITALIZED_COMMON_INSTITUTIONS.has(normalized)) return true;
  return /^[A-Z]/.test(words[0] ?? '');
}

function stripTrailingCollectiveFillers(text: string): string {
  return text.trim().replace(/(?:\s+(?:have|has|had|collectively))+\s*$/i, '').trim();
}

function lastSubjectSegment(clause: string): string {
  const parts = clause.split(/[,:]/);
  return (parts[parts.length - 1] ?? '').trim();
}

function dropLeadingSubjectNoise(words: string[]): string[] {
  let start = 0;
  while (start < words.length) {
    const token = words[start]!;
    const lower = token.toLowerCase();
    if (SUBJECT_ARTICLES.has(lower) || SUBJECT_LEAD_ADJUNCTS.has(lower) || /^\d+$/.test(token)) {
      start += 1;
      continue;
    }
    break;
  }
  return words.slice(start);
}

function institutionPhrase(words: string[], extra?: ReadonlySet<string>): boolean {
  return subjectIsPublicInstitution(words.join(' '), extra) && commonInstitutionIsCapitalized(words);
}

/**
 * A leading prepositional adjunct may sit before the subject (`At Monday's close Strategy`).
 * The adjunct must contain a content word after the preposition, so `At Tesla sold` stays blocked.
 */
function trailingInstitutionAfterLeadingPp(words: string[], extra?: ReadonlySet<string>): boolean {
  if (words.length < 3 || !SUBJECT_PREPOSITIONS.has(words[0]!.toLowerCase())) return false;
  for (let len = Math.min(6, words.length - 2); len >= 1; len--) {
    const slice = words.slice(words.length - len);
    if (institutionPhrase(slice, extra)) return true;
  }
  return false;
}

function singleSubjectIsPublicInstitution(
  segment: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  const words = dropLeadingSubjectNoise(
    stripTradeSubjectFiller(segment, tickers).match(/[A-Za-z0-9]+/g) ?? []
  );
  if (words.length === 0) return false;
  if (institutionPhrase(words, extra)) return true;
  return trailingInstitutionAfterLeadingPp(words, extra);
}

/**
 * Split `Tesla and Coinbase` / `Tesla & Coinbase`. An empty part fails closed.
 * Returns null when the segment is not a joined subject.
 */
function joinedSubjectParts(segment: string): string[] | null {
  if (!/\s+(?:and|&)\s+/i.test(segment)) return null;
  const parts = segment.split(/\s+(?:and|&)\s+/i).map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) return [];
  return parts;
}

/**
 * The public institution must be the grammatical subject of the verb: the whole
 * remaining phrase after filler, a leading clause, an article, a count, or a
 * leading adjunct. A joined subject passes only when every part is a public
 * institution. A person beside the institution (`Dave Tesla`, `Dave and Tesla`)
 * is not that subject, so the line stays blocked.
 */
function subjectBeforeVerbIsPublicInstitution(
  textBefore: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  const clause = stripTrailingCollectiveFillers(
    stripTradeSubjectFiller(clauseImmediatelyBefore(textBefore), tickers)
  );
  const segment = lastSubjectSegment(clause);
  const joined = joinedSubjectParts(segment);
  if (joined) {
    return joined.length > 0 && joined.every((part) => singleSubjectIsPublicInstitution(part, extra, tickers));
  }
  return singleSubjectIsPublicInstitution(segment, extra, tickers);
}

/**
 * `own <N> <asset>` is always personal.
 * Each `bought`, `sold`, or `holding <N> <asset>` match is personal unless the
 * public institution is the subject of that verb's own clause (split on `;`, `.`,
 * or a newline). Words after the verb, and possessives in an earlier clause, do
 * not count. Filler such as an actors-tab ticker `(MSTR)` or `(TSLA)`, `8-K:`, `also`, or `have collectively` may sit
 * between the name and the verb. Collective subjects such as `publicly listed companies`,
 * `listed companies`, and `public companies` count. Calendar and market possessives such
 * as `Monday's` are not personal.
 * `Strategy`, `Circle`, `Ark`, `Riot`, and `Block` must be capitalized.
 * A personal name, a first-person subject, or a personal possessive stays blocked.
 * The institution must be the whole subject phrase. A joined subject such as
 * `Tesla and Coinbase` passes only when every part is a public institution.
 * A person beside it (`Dave at Tesla sold`, `Dave and Tesla sold`) is not the subject.
 * Comma-grouped quantities such as `1,200` and `10,000` count as one number.
 */
function tradeQuantityIsPersonal(
  text: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  if (OWN_QUANTITY_PATTERN.test(text)) return true;

  const matches = [...text.matchAll(new RegExp(BOUGHT_SOLD_HOLDING_SOURCE, 'gi'))];
  if (matches.length === 0) return false;
  if (FIRST_PERSON_SUBJECT.test(text)) return true;

  for (const match of matches) {
    const before = text.slice(0, match.index ?? 0);
    if (personalPossessiveBefore(before, extra)) return true;
    if (!subjectBeforeVerbIsPublicInstitution(before, extra, tickers)) return true;
  }
  return false;
}

export function isPrivacyViolatingFieldName(key: string): string | null {
  const lowerKey = key.toLowerCase().replace(/[_\-\s]/g, '');
  for (const blocked of PRIVACY_BLOCKLIST_FIELDS) {
    const normalizedBlocked = blocked.replace(/[_\-\s]/g, '');
    if (lowerKey.includes(normalizedBlocked)) {
      return `Field "${key}" appears to contain personal trading data`;
    }
  }
  return null;
}

export function isPrivacyViolatingContent(text: string, options?: PrivacyCheckOptions): string | null {
  if (privacyInputExceedsBounds(text)) {
    return `Cell is too long or complex to check`;
  }
  const institutions = options?.publicInstitutions;
  const tickers = options?.publicTickers;
  if (possessiveHoldingIsPersonal(text, institutions) || tradeQuantityIsPersonal(text, institutions, tickers)) {
    return `Content appears to contain personal portfolio/trading data`;
  }
  for (const pattern of PRIVACY_CONTENT_PATTERNS) {
    if (pattern.test(text)) {
      return `Content appears to contain personal portfolio/trading data`;
    }
  }
  return null;
}

export function isPrivacyViolatingRow(row: Record<string, unknown>, options?: PrivacyCheckOptions): string | null {
  for (const [key, value] of Object.entries(row)) {
    const fieldViolation = isPrivacyViolatingFieldName(key);
    if (fieldViolation) return fieldViolation;

    if (typeof value === 'string' && value.length > 0) {
      const contentViolation = isPrivacyViolatingContent(value, options);
      if (contentViolation) return contentViolation;
    }
  }
  return null;
}

export function isPrivacyViolatingHeaders(headers: string[]): string | null {
  for (const header of headers) {
    const violation = isPrivacyViolatingFieldName(header);
    if (violation) return violation;
  }
  return null;
}

function getString(row: Record<string, unknown>, field: string): string | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

function hasCell(row: Record<string, unknown>, field: string): boolean {
  const value = row[field];
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && value.trim() === '') return false;
  return true;
}

function getRequiredString(
  row: Record<string, unknown>,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): string | null {
  const value = getString(row, field);
  if (!value) {
    errors.push({ tab, row: rowNum, field, message: `Required field "${field}" is missing or empty` });
    return null;
  }
  return value;
}

function getNumber(row: Record<string, unknown>, field: string): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function getInteger(
  row: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    errors.push({ tab, row: rowNum, field, message: `"${field}" must be an integer, got "${value}"` });
    return null;
  }
  if (num < min || num > max) {
    errors.push({ tab, row: rowNum, field, message: `"${field}" must be between ${min} and ${max}, got ${num}` });
    return null;
  }
  return num;
}

function parseTimestamp(
  value: unknown,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();

  if (!isStrictUtcIsoTimestamp(str)) {
    errors.push({ tab, row: rowNum, field, message: `Timestamp "${str}" must be strict UTC ISO format (Z or explicit offset like +00:00)` });
    return null;
  }

  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    errors.push({ tab, row: rowNum, field, message: `Invalid timestamp "${str}"` });
    return null;
  }
  return d;
}

function isStrictUtcIsoTimestamp(str: string): boolean {
  if (/Z$/.test(str)) return true;
  if (/[+-]\d{2}:?\d{2}$/.test(str)) return true;
  return false;
}

function parseRequiredTimestamp(
  row: Record<string, unknown>,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): Date | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') {
    errors.push({ tab, row: rowNum, field, message: `Required timestamp "${field}" is missing` });
    return null;
  }
  return parseTimestamp(value, field, errors, tab, rowNum);
}

function parseVariance(
  row: Record<string, unknown>,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  try {
    return parseVarianceSeconds(value as string | number);
  } catch (err) {
    errors.push({ tab, row: rowNum, field, message: (err as Error).message });
    return null;
  }
}

function validateEnum<T extends string>(
  value: string | null,
  allowedSet: Set<string>,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): T | null {
  if (value === null) return null;
  if (!allowedSet.has(value)) {
    errors.push({
      tab,
      row: rowNum,
      field,
      message: `"${field}" must be one of [${[...allowedSet].join(', ')}], got "${value}"`,
    });
    return null;
  }
  return value as T;
}

function validateUrl(
  value: string,
  field: string,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): boolean {
  if (!value.startsWith('http://') && !value.startsWith('https://')) {
    errors.push({ tab, row: rowNum, field, message: `URL must start with http:// or https://, got "${value}"` });
    return false;
  }
  try {
    new URL(value);
    return true;
  } catch {
    errors.push({ tab, row: rowNum, field, message: `Invalid URL "${value}"` });
    return false;
  }
}

function validateShortText(
  value: string,
  field: string,
  maxLen: number,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): boolean {
  if (value.length === 0) {
    errors.push({ tab, row: rowNum, field, message: `"${field}" cannot be empty` });
    return false;
  }
  if (value.length > maxLen) {
    errors.push({ tab, row: rowNum, field, message: `"${field}" exceeds ${maxLen} characters (got ${value.length})` });
    return false;
  }
  if (value.endsWith('…') || value.endsWith('...')) {
    errors.push({ tab, row: rowNum, field, message: `"${field}" appears truncated (ends with ellipsis)` });
    return false;
  }
  return true;
}

function validateTimeRange(
  startAt: Date | null,
  endAt: Date | null,
  errors: V2ImportError[],
  tab: string,
  rowNum: number
): boolean {
  if (startAt && endAt && endAt.getTime() < startAt.getTime()) {
    errors.push({ tab, row: rowNum, field: 'end_at', message: 'end_at cannot be before start_at' });
    return false;
  }
  return true;
}

export function parseMoversTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): Mover[] {
  const movers: Mover[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'movers', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'movers', rowNum);
    const startAt = parseRequiredTimestamp(row, 'start_at', errors, 'movers', rowNum);
    const shortText = getRequiredString(row, 'short_text', errors, 'movers', rowNum);
    const longText = getRequiredString(row, 'long_text', errors, 'movers', rowNum);
    const type = getRequiredString(row, 'type', errors, 'movers', rowNum);

    if (!id || !startAt || !shortText || !longText || !type) continue;

    if (!validateShortText(shortText, 'short_text', 80, errors, 'movers', rowNum)) continue;

    const endAt = parseTimestamp(row['end_at'], 'end_at', errors, 'movers', rowNum);
    if (!validateTimeRange(startAt, endAt, errors, 'movers', rowNum)) continue;

    const errorCountBefore = errors.length;
    const startVariance = parseVariance(row, 'start_variance', errors, 'movers', rowNum);
    const endVariance = parseVariance(row, 'end_variance', errors, 'movers', rowNum);
    if (errors.length > errorCountBefore) continue;

    const contentHash = getString(row, 'content_hash');
    const numViews = getNumber(row, 'num_views');
    const perceivedImpactPathway = getString(row, 'perceived_impact_pathway');
    const potentialImpactRaw = getString(row, 'potential_impact');
    let potentialImpact: 'high' | 'medium' | 'low' | 'unknown' | null = null;
    if (potentialImpactRaw) {
      potentialImpact = validateEnum<'high' | 'medium' | 'low' | 'unknown'>(
        potentialImpactRaw, POTENTIAL_IMPACT_VALUES, 'potential_impact', errors, 'movers', rowNum
      );
      if (potentialImpactRaw && !potentialImpact) continue;
    }

    movers.push({
      id,
      content_hash: contentHash,
      start_at: startAt,
      start_variance: startVariance,
      end_at: endAt,
      end_variance: endVariance,
      short_text: shortText,
      long_text: longText,
      type,
      num_views: numViews !== null ? Math.trunc(numViews) : null,
      potential_impact: potentialImpact,
      perceived_impact_pathway: perceivedImpactPathway,
    });
  }
  return movers;
}

export function parseVerifiedTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): Verified[] {
  const verified: Verified[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'verified', row: rowNum, message: privacyViolation });
      continue;
    }

    const idMover = getRequiredString(row, 'id_mover', errors, 'verified', rowNum);
    const idVerifier = getRequiredString(row, 'id_verifier', errors, 'verified', rowNum);
    const verifiedBy = getRequiredString(row, 'verified_by', errors, 'verified', rowNum);
    const shortText = getRequiredString(row, 'short_text', errors, 'verified', rowNum);
    const longText = getRequiredString(row, 'long_text', errors, 'verified', rowNum);
    const conclusionRaw = getRequiredString(row, 'conclusion', errors, 'verified', rowNum);

    const rawConfidence = row['confidence'];
    if (rawConfidence === null || rawConfidence === undefined || rawConfidence === '') {
      errors.push({ tab: 'verified', row: rowNum, field: 'confidence', message: '"confidence" is required' });
    }
    const confidenceVal = getInteger(row, 'confidence', 0, 100, errors, 'verified', rowNum);

    if (!idMover || !idVerifier || !verifiedBy || !shortText || !longText || !conclusionRaw || confidenceVal === null) continue;

    if (!validateShortText(shortText, 'short_text', 120, errors, 'verified', rowNum)) continue;

    const conclusion = validateEnum<'confirmed' | 'refuted' | 'inconclusive' | 'pending'>(
      conclusionRaw, VERIFIED_CONCLUSIONS, 'conclusion', errors, 'verified', rowNum
    );
    if (!conclusion) continue;

    const createdAt = parseTimestamp(row['created_at'], 'created_at', errors, 'verified', rowNum);
    const otherMotive = getString(row, 'other_motive');

    verified.push({
      id_mover: idMover,
      id_verifier: idVerifier,
      created_at: createdAt ?? undefined,
      verified_by: verifiedBy,
      confidence: confidenceVal,
      conclusion,
      short_text: shortText,
      long_text: longText,
      other_motive: otherMotive,
    });
  }
  return verified;
}

export function parsePriceMoveTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): PriceMove[] {
  const moves: PriceMove[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'price_move', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'price_move', rowNum);
    const ticker = getRequiredString(row, 'ticker', errors, 'price_move', rowNum);
    const startAt = parseRequiredTimestamp(row, 'start_at', errors, 'price_move', rowNum);

    if (!id || !ticker || !startAt) continue;

    const endAt = parseTimestamp(row['end_at'], 'end_at', errors, 'price_move', rowNum);
    if (!validateTimeRange(startAt, endAt, errors, 'price_move', rowNum)) continue;

    const errorCountBefore = errors.length;
    const startVariance = parseVariance(row, 'start_variance', errors, 'price_move', rowNum);
    const endVariance = parseVariance(row, 'end_variance', errors, 'price_move', rowNum);
    if (errors.length > errorCountBefore) continue;

    const priceBefore = getNumber(row, 'price_before');
    const priceAfter = getNumber(row, 'price_after');
    const priceDelta = getNumber(row, 'price_delta');
    const priceDeltaPct = hasCell(row, 'price_delta_pct')
      ? getNumber(row, 'price_delta_pct')
      : getNumber(row, 'pct_move');
    const bounceBackRaw = getString(row, 'bounce_back');
    let bounceBack: 'no' | 'yes' | 'partial' | null = null;
    if (bounceBackRaw) {
      const normalized = bounceBackRaw.toLowerCase();
      if (!BOUNCE_BACK_VALUES.has(normalized)) {
        errors.push({
          tab: 'price_move',
          row: rowNum,
          field: 'bounce_back',
          message: `"bounce_back" must be one of [no, yes, partial], got "${bounceBackRaw}"`,
        });
        continue;
      }
      bounceBack = normalized as 'no' | 'yes' | 'partial';
    }

    moves.push({
      id,
      ticker,
      start_at: startAt,
      start_variance: startVariance,
      end_at: endAt,
      end_variance: endVariance,
      price_before: priceBefore,
      price_after: priceAfter,
      price_delta: priceDelta,
      price_delta_pct: priceDeltaPct,
      bounce_back: bounceBack,
    });
  }
  return moves;
}

export function parseEventGroupsTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): EventGroup[] {
  const groups: EventGroup[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'event_groups', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'event_groups', rowNum);
    const shortText = getRequiredString(row, 'short_text', errors, 'event_groups', rowNum);

    if (!id || !shortText) continue;

    const longText = getString(row, 'long_text');
    const groupType = getString(row, 'group_type');
    const startAt = parseTimestamp(row['start_at'], 'start_at', errors, 'event_groups', rowNum);
    const endAt = parseTimestamp(row['end_at'], 'end_at', errors, 'event_groups', rowNum);

    if (startAt && endAt && !validateTimeRange(startAt, endAt, errors, 'event_groups', rowNum)) continue;

    groups.push({
      id,
      short_text: shortText,
      long_text: longText,
      group_type: groupType,
      start_at: startAt,
      end_at: endAt,
    });
  }
  return groups;
}

export function parseActorsTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): Actor[] {
  const actors: Actor[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'actors', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'actors', rowNum);
    const name = getRequiredString(row, 'name', errors, 'actors', rowNum);
    const entityTypeRaw = getRequiredString(row, 'entity_type', errors, 'actors', rowNum);

    if (!id || !name || !entityTypeRaw) continue;

    const entityTypeLookup = entityTypeRaw.toLowerCase() === 'organization' ? 'organisation' : entityTypeRaw;
    const entityType = validateEnum<'person' | 'organisation' | 'regulator' | 'verifier'>(
      entityTypeLookup, ACTOR_ENTITY_TYPES, 'entity_type', errors, 'actors', rowNum
    );
    if (!entityType) continue;

    const credibilityRaw = getString(row, 'credibility');
    let credibility: 'high' | 'medium' | 'low' | 'unknown' | null = null;
    if (credibilityRaw) {
      credibility = validateEnum<'high' | 'medium' | 'low' | 'unknown'>(
        credibilityRaw, ACTOR_CREDIBILITY, 'credibility', errors, 'actors', rowNum
      );
      if (credibilityRaw && !credibility) continue;
    }

    const bio = getString(row, 'bio');

    actors.push({
      id,
      name,
      entity_type: entityType,
      credibility,
      bio,
    });
  }
  return actors;
}

export function parseLinksTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): Link[] {
  const links: Link[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'links', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'links', rowNum);
    const fromId = getRequiredString(row, 'from_id', errors, 'links', rowNum);
    const fromTypeRaw = getRequiredString(row, 'from_type', errors, 'links', rowNum);
    const toId = getRequiredString(row, 'to_id', errors, 'links', rowNum);
    const toTypeRaw = getRequiredString(row, 'to_type', errors, 'links', rowNum);
    const typeRaw = getRequiredString(row, 'type', errors, 'links', rowNum);

    if (!id || !fromId || !fromTypeRaw || !toId || !toTypeRaw || !typeRaw) continue;

    const fromType = validateEnum<'mover' | 'price_move' | 'event_group' | 'actor'>(
      fromTypeRaw, LINK_NODE_TYPES, 'from_type', errors, 'links', rowNum
    );
    const toType = validateEnum<'mover' | 'price_move' | 'event_group' | 'actor'>(
      toTypeRaw, LINK_NODE_TYPES, 'to_type', errors, 'links', rowNum
    );
    const linkType = validateEnum<Link['type']>(
      typeRaw, LINK_TYPES, 'type', errors, 'links', rowNum
    );

    if (!fromType || !toType || !linkType) continue;

    const skewRaw = getString(row, 'skew');
    let skew: 'positive' | 'negative' | 'neutral' | 'mixed' | null = null;
    if (skewRaw) {
      skew = validateEnum<'positive' | 'negative' | 'neutral' | 'mixed'>(
        skewRaw, LINK_SKEW, 'skew', errors, 'links', rowNum
      );
      if (skewRaw && !skew) continue;
    }

    const confidenceVal = row['confidence'] !== null && row['confidence'] !== undefined && row['confidence'] !== ''
      ? getInteger(row, 'confidence', 0, 100, errors, 'links', rowNum)
      : null;
    if (row['confidence'] !== null && row['confidence'] !== undefined && row['confidence'] !== '' && confidenceVal === null) continue;

    const createdBy = getString(row, 'created_by');

    links.push({
      id,
      from_id: fromId,
      from_type: fromType,
      to_id: toId,
      to_type: toType,
      type: linkType,
      skew,
      confidence: confidenceVal,
      created_by: createdBy,
    });
  }
  return links;
}

export function parseSourcesTab(
  rows: Record<string, unknown>[],
  errors: V2ImportError[],
  options?: PrivacyCheckOptions
): Source[] {
  const sources: Source[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rowNum = i + 2;

    const privacyViolation = isPrivacyViolatingRow(row, options);
    if (privacyViolation) {
      errors.push({ tab: 'sources', row: rowNum, message: privacyViolation });
      continue;
    }

    const id = getRequiredString(row, 'id', errors, 'sources', rowNum);
    const targetId = getRequiredString(row, 'target_id', errors, 'sources', rowNum);
    const targetTypeRaw = getRequiredString(row, 'target_type', errors, 'sources', rowNum);
    const url = getRequiredString(row, 'url', errors, 'sources', rowNum);

    if (!id || !targetId || !targetTypeRaw || !url) continue;

    const targetType = validateEnum<'mover' | 'verified'>(
      targetTypeRaw, SOURCE_TARGET_TYPES, 'target_type', errors, 'sources', rowNum
    );
    if (!targetType) continue;

    if (!validateUrl(url, 'url', errors, 'sources', rowNum)) continue;

    const sourceTypeRaw = getString(row, 'source_type');
    let sourceType: Source['source_type'] = null;
    if (sourceTypeRaw) {
      sourceType = validateEnum<NonNullable<Source['source_type']>>(
        sourceTypeRaw, SOURCE_TYPES, 'source_type', errors, 'sources', rowNum
      );
      if (sourceTypeRaw && !sourceType) continue;
    }
    const title = getString(row, 'title');
    const publishedAt = parseTimestamp(row['published_at'], 'published_at', errors, 'sources', rowNum);

    sources.push({
      id,
      target_id: targetId,
      target_type: targetType,
      url,
      source_type: sourceType,
      title,
      published_at: publishedAt,
    });
  }
  return sources;
}

export function validateForeignKeys(
  movers: Mover[],
  verified: Verified[],
  priceMoves: PriceMove[],
  eventGroups: EventGroup[],
  actors: Actor[],
  links: Link[],
  sources: Source[],
  errors: V2ImportError[],
  existingIds?: {
    movers?: Set<string>;
    priceMoves?: Set<string>;
    eventGroups?: Set<string>;
    actors?: Set<string>;
  }
): void {
  const moverIds = new Set([...movers.map((m) => m.id), ...(existingIds?.movers ?? [])]);
  const priceMoveIds = new Set([...priceMoves.map((p) => p.id), ...(existingIds?.priceMoves ?? [])]);
  const eventGroupIds = new Set([...eventGroups.map((g) => g.id), ...(existingIds?.eventGroups ?? [])]);
  const actorIds = new Set([...actors.map((a) => a.id), ...(existingIds?.actors ?? [])]);

  for (let i = 0; i < verified.length; i++) {
    const v = verified[i]!;
    if (!moverIds.has(v.id_mover)) {
      errors.push({
        tab: 'verified',
        row: i + 2,
        field: 'id_mover',
        message: `References non-existent mover "${v.id_mover}"`,
      });
    }
    if (v.id_verifier && !actorIds.has(v.id_verifier)) {
      errors.push({
        tab: 'verified',
        row: i + 2,
        field: 'id_verifier',
        message: `References non-existent actor "${v.id_verifier}"`,
      });
    }
  }

  for (let i = 0; i < links.length; i++) {
    const l = links[i]!;
    const fromValid = validateNodeExists(l.from_id, l.from_type, moverIds, priceMoveIds, eventGroupIds, actorIds);
    if (!fromValid) {
      errors.push({
        tab: 'links',
        row: i + 2,
        field: 'from_id',
        message: `References non-existent ${l.from_type} "${l.from_id}"`,
      });
    }
    const toValid = validateNodeExists(l.to_id, l.to_type, moverIds, priceMoveIds, eventGroupIds, actorIds);
    if (!toValid) {
      errors.push({
        tab: 'links',
        row: i + 2,
        field: 'to_id',
        message: `References non-existent ${l.to_type} "${l.to_id}"`,
      });
    }
  }

  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]!;
    if (s.target_type === 'mover' && !moverIds.has(s.target_id)) {
      errors.push({
        tab: 'sources',
        row: i + 2,
        field: 'target_id',
        message: `References non-existent mover "${s.target_id}"`,
      });
    }
  }
}

function validateNodeExists(
  id: string,
  nodeType: 'mover' | 'price_move' | 'event_group' | 'actor',
  moverIds: Set<string>,
  priceMoveIds: Set<string>,
  eventGroupIds: Set<string>,
  actorIds: Set<string>
): boolean {
  switch (nodeType) {
    case 'mover': return moverIds.has(id);
    case 'price_move': return priceMoveIds.has(id);
    case 'event_group': return eventGroupIds.has(id);
    case 'actor': return actorIds.has(id);
    default: return false;
  }
}

export function parseCSV(csv: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  if (!csv.trim()) return rows;

  const logicalRows = splitCSVIntoLogicalRows(csv);
  if (logicalRows.length === 0) return rows;

  const headers = parseCSVLine(logicalRows[0]!);

  for (let i = 1; i < logicalRows.length; i++) {
    const logicalRow = logicalRows[i]!;
    if (logicalRow.trim() === '') continue;
    const values = parseCSVLine(logicalRow);
    const row: Record<string, unknown> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]!] = values[j] ?? '';
    }
    rows.push(row);
  }
  return rows;
}

function splitCSVIntoLogicalRows(csv: string): string[] {
  const rows: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < csv.length) {
    const char = csv[i]!;

    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < csv.length && csv[i + 1] === '"') {
          current += '""';
          i += 2;
        } else {
          current += char;
          inQuotes = false;
          i++;
        }
      } else {
        current += char;
        i++;
      }
    } else {
      if (char === '"') {
        current += char;
        inQuotes = true;
        i++;
      } else if (char === '\r' && i + 1 < csv.length && csv[i + 1] === '\n') {
        rows.push(current);
        current = '';
        i += 2;
      } else if (char === '\n') {
        rows.push(current);
        current = '';
        i++;
      } else {
        current += char;
        i++;
      }
    }
  }

  if (current.length > 0) {
    rows.push(current);
  }

  return rows;
}

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const char = line[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += char;
        i++;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
        i++;
      } else if (char === ',') {
        result.push(current.trim());
        current = '';
        i++;
      } else {
        current += char;
        i++;
      }
    }
  }
  result.push(current.trim());
  return result;
}

export function v2SheetTabUrl(sheetId: string, tab: V2TabName): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;
}

function isHtmlSignInBody(text: string, contentType: string): boolean {
  if (contentType.toLowerCase().includes('text/html')) return true;
  const sample = text.slice(0, 2000).trim().toLowerCase();
  if (sample.startsWith('<!doctype html') || sample.startsWith('<html')) return true;
  if (sample.includes('<html') && (sample.includes('sign in') || sample.includes('accounts.google.com'))) {
    return true;
  }
  return false;
}

/**
 * Download all 7 v2 tabs as CSV from a Google Sheet.
 * `sheetId` must match `/^[A-Za-z0-9_-]{10,128}$/` so the request cannot leave docs.google.com.
 * Non-200 responses and HTML sign-in pages are rejected.
 * The visualization CSV endpoint only works when the spreadsheet is shared publicly, and that
 * share exposes every tab. Callers must use a separate spreadsheet that holds only the public
 * v2 tabs and no personal rows (issue #1).
 */
export async function fetchV2SheetTabs(
  sheetId: string,
  fetchImpl: typeof fetch = fetch
): Promise<Record<V2TabName, string>> {
  const id = sheetId.trim();
  if (!SHEET_ID_PATTERN.test(id)) {
    throw new V2SheetInputError(
      'Invalid sheet id. Expected 10-128 characters of letters, digits, "_" or "-".'
    );
  }
  const tabs = {} as Record<V2TabName, string>;
  for (const tab of V2_TAB_NAMES) {
    const url = v2SheetTabUrl(id, tab);
    let response: Response;
    try {
      response = await fetchImpl(url);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new V2SheetInputError(`Failed to fetch tab "${tab}": ${reason}`);
    }
    if (!response.ok) {
      throw new V2SheetInputError(`Failed to fetch tab "${tab}": HTTP ${response.status}`);
    }
    const finalUrl = response.url ?? '';
    if (finalUrl && !finalUrl.startsWith('https://docs.google.com/')) {
      throw new V2SheetInputError(
        `Tab "${tab}" redirected away from Google Sheets (sign-in or other host).`
      );
    }
    const contentType = response.headers?.get('content-type') ?? '';
    const text = await response.text();
    if (isHtmlSignInBody(text, contentType)) {
      throw new V2SheetInputError(
        `Tab "${tab}" returned an HTML sign-in page. Sharing this spreadsheet for the CSV export exposes every tab. Use a separate spreadsheet that holds only the public v2 tabs, with no personal rows or other tabs (see #1).`
      );
    }
    tabs[tab] = text;
  }
  return tabs;
}

async function resolveTabCsvs(
  input: ImportV2SheetInput
): Promise<Partial<Record<V2TabName, string>>> {
  const provided = input.tabs ?? {};
  if (Object.keys(provided).length > 0) return provided;
  const sheetId = input.sheetId?.trim() ?? '';
  if (!sheetId) throw new V2SheetInputError('Provide sheetId or tabs');
  return fetchV2SheetTabs(sheetId, input.fetchImpl);
}

/**
 * Parse CSV tabs (or fetch them from a Google Sheet), run privacy and foreign-key checks,
 * and upsert when `dryRun` is not set.
 */
export async function importV2Sheet(
  store: DuckDbStore,
  input: ImportV2SheetInput
): Promise<V2ImportSummary> {
  const csvs = await resolveTabCsvs(input);
  const data: V2TabData = {};
  for (const tab of V2_TAB_NAMES) {
    const csv = csvs[tab];
    if (csv === undefined) continue;
    data[tab] = parseCSV(csv);
  }
  return importV2Tabs(store, data, input.existingIds, { dryRun: input.dryRun === true });
}

export async function importV2Tabs(
  store: DuckDbStore,
  data: V2TabData,
  existingIds?: V2ExistingIds,
  options?: { dryRun?: boolean }
): Promise<V2ImportSummary> {
  const errors: V2ImportError[] = [];

  for (const [tab, rows] of Object.entries(data)) {
    if (!rows || rows.length === 0) continue;
    const headers = Object.keys(rows[0]!);
    const headerViolation = isPrivacyViolatingHeaders(headers);
    if (headerViolation) {
      errors.push({ tab, row: 0, message: headerViolation });
    }
  }

  const privacy: PrivacyCheckOptions = {
    publicInstitutions: publicInstitutionNamesFromActors(data.actors ?? []),
    publicTickers: publicTickersFromActors(data.actors ?? []),
  };
  const movers = parseMoversTab(data.movers ?? [], errors, privacy);
  const verified = parseVerifiedTab(data.verified ?? [], errors, privacy);
  const priceMoves = parsePriceMoveTab(data.price_move ?? [], errors, privacy);
  const eventGroups = parseEventGroupsTab(data.event_groups ?? [], errors, privacy);
  const actors = parseActorsTab(data.actors ?? [], errors, privacy);
  const links = parseLinksTab(data.links ?? [], errors, privacy);
  const sources = parseSourcesTab(data.sources ?? [], errors, privacy);

  validateForeignKeys(movers, verified, priceMoves, eventGroups, actors, links, sources, errors, existingIds);

  if (errors.length > 0) {
    return {
      success: false,
      errors,
      counts: {
        movers: 0,
        verified: 0,
        price_move: 0,
        event_groups: 0,
        actors: 0,
        links: 0,
        sources: 0,
      },
    };
  }

  if (options?.dryRun) {
    return {
      success: true,
      errors: [],
      counts: {
        movers: movers.length,
        verified: verified.length,
        price_move: priceMoves.length,
        event_groups: eventGroups.length,
        actors: actors.length,
        links: links.length,
        sources: sources.length,
      },
    };
  }

  await store.upsertMovers(movers);
  await store.insertVerified(verified);
  await store.upsertPriceMoves(priceMoves);
  await store.upsertEventGroups(eventGroups);
  await store.upsertActors(actors);
  await store.upsertLinks(links);
  await store.upsertSources(sources);

  const counts = await store.getV2TableCounts();
  if (data.verified !== undefined && counts.verified !== verified.length) {
    return {
      success: false,
      errors: [{
        tab: 'verified',
        row: 0,
        message: `verified table has ${counts.verified} rows; input has ${verified.length}`,
      }],
      counts,
      tableCounts: true,
    };
  }

  return {
    success: true,
    errors: [],
    counts,
    tableCounts: true,
  };
}
