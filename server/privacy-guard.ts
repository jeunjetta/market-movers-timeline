/**
 * P0 privacy guard (#1, narrowed by #138, final spec on #156).
 *
 * Hard-block owner financial data, wallet addresses, emails, and bracketed
 * id trades. Named-person trades and third-person or generic stops warn
 * (row id + rule) and do not fail the load. Organisation and ticker trade
 * subjects, and generic third-person holdings wording, pass.
 */

export type PrivacyCheckOptions = {
  /** Lowercased institution names from the actors tab, plus any caller-supplied names. */
  publicInstitutions?: ReadonlySet<string>;
  /** Uppercased tickers taken from organisation and regulator actor rows. */
  publicTickers?: ReadonlySet<string>;
  /**
   * Extra owner identifiers. Defaults always include the site owner and `owner`.
   * Tests should pass a synthetic name here rather than real personal details.
   */
  ownerNames?: ReadonlySet<string>;
};

export type PrivacyRuleHit = {
  rule: string;
  message: string;
};

export type PrivacyEvaluation = {
  block: PrivacyRuleHit | null;
  warnings: PrivacyRuleHit[];
};

const BLOCK_MESSAGE = 'Content appears to contain personal portfolio/trading data';
const FIELD_BLOCK_MESSAGE_PREFIX = 'Field "';
const BOUNDS_MESSAGE = 'Cell is too long or complex to check';

/** Spreadsheet cells stay well below this. Longer privacy input fails closed. */
const MAX_PRIVACY_CONTENT_LENGTH = 100_000;
/** Nested `()`, `[]`, or `{}` deeper than this fails closed. */
const MAX_BRACKET_DEPTH = 32;

const PUBLIC_INSTITUTION_ENTITY_TYPES = new Set(['organization', 'organisation', 'regulator']);

/** Bare ticker, including a class share such as `BRK.B`. Exchange prefixes are rejected. */
const ACTOR_TICKER_TOKEN = /^[A-Z][A-Z0-9]{0,7}(?:\.[A-Z0-9]{1,2})?$/;

const BLOCK_FIELD_NAMES = new Set([
  'stoploss',
  'mystop',
  'positionsize',
  'mytrade',
  'myposition',
  'myholdings',
  'myportfolio',
  'mybalance',
  'accountid',
  'accountnumber',
  'privatekey',
  'balance',
  'balances',
  'stoplevel',
  'stoplevels',
]);

const BLOCK_FIELD_SUBSTRINGS = [
  'stoploss',
  'mystop',
  'ourstop',
  'positionsize',
  'mytrade',
  'myposition',
  'myholdings',
  'myportfolio',
  'mybalance',
  'mycoins',
  'ourholdings',
  'ourportfolio',
  'ourbalance',
  'ourcoins',
  'accountid',
  'accountnumber',
  'privatekey',
  'stoplevel',
];

const WARN_FIELD_NAMES = new Set([
  'holdings',
  'personalnote',
  'walletaddress',
  'entryprice',
  'exitprice',
  'pnl',
  'profitloss',
  'tradesize',
]);

/** Site-owner identifiers. Bare names still pass unless paired with money nouns or trade verbs. */
const DEFAULT_OWNER_NAMES = ['karin', 'owner'];

const BROKERAGE_FILLER = String.raw`(?:(?:ibkr|broker|brokerage|coinbase|interactive\s+brokers?)\s+)?`;
const MONEY_NOUNS =
  String.raw`(?:own\s+)?(?:${BROKERAGE_FILLER})?(?:cash\s+|account\s+|usd\s+|btc\s+)?(?:stop[- ]?loss|stop[- ]?levels?|stops?|positions?(?:\s+sizes?)?|trades?|holdings?|portfolio|orders?|entry|exit|coins?|watchlists?|wallets?|accounts?|balances?)`;
const TRADE_VERBS = String.raw`(?:hold|holds|held|holding|bought|sold|own|owns|owned|buying|selling)`;
const FIRST_PERSON_SUBJECT = String.raw`(?:i|we)(?:['’](?:m|ve|d|ll))?`;
const FIRST_PERSON_AUX =
  String.raw`(?:\s+(?:am|are|was|were|have|has|had|been|just|also|already|recently))*`;

const FIRST_PERSON_MONEY = new RegExp(
  String.raw`\b(?:my|our)\s+${BROKERAGE_FILLER}(?:own\s+)?(?:stop[- ]?loss|stops?|positions?(?:\s+sizes?)?|trades?(?!\s+analys[ie]s)|holdings?|portfolio|orders?|entry|exit|coins?|watchlists?|wallets?|accounts?)\b`,
  'i'
);
const FIRST_PERSON_BROKERAGE =
  /\b(?:my|our)\s+(?:ibkr|interactive\s+brokers?|coinbase|brokerage|broker)\b/i;
const FIRST_PERSON_HOLD = new RegExp(
  String.raw`\b${FIRST_PERSON_SUBJECT}${FIRST_PERSON_AUX}\s+${TRADE_VERBS}\b`,
  'i'
);
const FIRST_PERSON_HAVE = new RegExp(
  String.raw`\b${FIRST_PERSON_SUBJECT}\s+(?:have|had)\s+(?:a\s+|an\s+)?(?:stop|position|holding|holdings|portfolio|balance|account)\b`,
  'i'
);
const OWN_QUANTITY = /\bown\s+\d+(?:,\d{3})*(?:\.\d+)?\s*(?:btc|eth|shares?|coins?|units?)\b/i;

const STOP_LEVEL_FIRST_PERSON = new RegExp(
  String.raw`\b(?:(?:set|placed?|moved?)\s+)?(?:my|our)\s+${BROKERAGE_FILLER}stops?(?:[- ]?loss)?\b`,
  'i'
);
const STOP_LEVEL_FIELDISH = /\b(?:my|our)\s+stop[- ]?levels?\b/i;

const BROKERAGE_ACCOUNT =
  /\b(?:ibkr|interactive\s+brokers?|coinbase|brokerage|broker)\s+account(?:\s+(?:id|number|no\.?|#))?\b/i;
const ACCOUNT_ID_VALUE =
  /\b(?:account|acct)\s*(?:id|number|no\.?|#)\s*[:#]?\s*[A-Z0-9][A-Z0-9-]{3,}\b/i;
const IBKR_ACCOUNT_ID = /\bU\d{7,}\b/;

const BALANCE_FIRST_PERSON =
  /\b(?:my|our)\s+(?:cash\s+|account\s+|usd\s+|btc\s+|coinbase\s+|ibkr\s+)?balances?\b/i;

/** Bare quantity with no subject, e.g. "bought 500 BTC". Named subjects stay a full pass. */
const WARN_BARE_TRADE =
  /^\s*(?:bought|sold|holding)\s+\d+(?:,\d{3})*(?:\.\d+)?\s*(?:btc|eth|shares?|coins?|units?)\b/i;
/** Concrete generic stop levels warn. First-person and owner-named stops still hard-block. */
const WARN_GENERIC_STOP =
  /\bstop(?:[- ]?loss)?(?:[- ]?levels?)?\s+(?:at|order|set|triggered)\b/i;
const WARN_GENERIC_BALANCE = /\b(?:account|cash|usd|btc)\s+balances?\b/i;
const WARN_BROKERAGE_MONEY =
  /\b(?:ibkr|interactive\s+brokers?|brokerage)\s+(?:positions?|orders?|stops?|holdings?|portfolio|balances?)\b/i;
/** Bracketed numeric ids immediately before a trade verb, e.g. "(3350) bought 0.5 BTC". */
const BLOCK_BRACKETED_ID_TRADE =
  /(?:\(|\[)\s*\d{2,}\s*(?:\)|\])\s+(?:bought|sold|holding)\s+\d+(?:,\d{3})*(?:\.\d+)?\s*(?:btc|eth|shares?|coins?|units?)\b/i;
const BLOCK_WALLET_ETH = /\b0x[a-fA-F0-9]{40}\b/i;
const BLOCK_WALLET_BTC_BECH32 = /\bbc1[a-zA-HJ-NP-Z0-9]{39,59}\b/i;
const BLOCK_WALLET_BTC_LEGACY = /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/;
/** ASCII `@` and fullwidth `＠`. */
const BLOCK_EMAIL = /[A-Z0-9._%+-]+[@＠][A-Z0-9.-]+\.[A-Z]{2,}/i;
const WARN_THIRD_PERSON_STOP =
  /\b(?:his|her|their)\s+stops?(?:[- ]?loss)?(?:[- ]?levels?)?\b/i;

const TRADE_QUANTITY = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const TRADE_ASSET = String.raw`(?:btc|eth|shares?|coins?|units?)`;
const BOUGHT_SOLD_HOLDING_SOURCE = String.raw`\b(?:bought|sold|holding)\s+${TRADE_QUANTITY}\s*${TRADE_ASSET}\b`;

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
  'publicly listed companies',
  'publicly listed company',
  'listed companies',
  'listed company',
  'public companies',
  'public company',
  'public listed companies',
  'public listed company',
]);

const CAPITALIZED_COMMON_INSTITUTIONS = new Set(['strategy', 'circle', 'ark', 'riot', 'block']);
const SUBJECT_ARTICLES = new Set(['a', 'an', 'the']);
const SUBJECT_LEAD_ADJUNCTS = new Set([
  'yesterday', 'today', 'tomorrow', 'breaking',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
]);
const SUBJECT_PREPOSITIONS = new Set([
  'at', 'from', 'of', 'with', 'in', 'on', 'by', 'for', 'to',
  'into', 'onto', 'upon', 'about', 'against', 'among', 'between',
  'through', 'during', 'without', 'within', 'over', 'under', 'near',
  'via', 'after', 'before',
]);
const TRAILING_PUNCTUATION_CHARS = new Set([':', ';', ',', '.', '-', '\u2013', '\u2014', '\u2026']);
const NON_PERSON_SUBJECT_WORDS = new Set([
  'employee', 'employees', 'staff', 'worker', 'workers', 'insider', 'insiders',
  'buyer', 'buyers', 'seller', 'sellers', 'holder', 'holders', 'company', 'companies',
  'firm', 'firms', 'fund', 'funds', 'bank', 'banks', 'exchange', 'exchanges',
  'source', 'sources', 'report', 'reports', 'filing', 'filings', 'market', 'markets',
  'desk', 'desks', 'team', 'teams', 'group', 'groups', 'client', 'clients',
  'customer', 'customers', 'user', 'users', 'trader', 'traders', 'investor', 'investors',
  'chief', 'executive', 'officer', 'director', 'chair', 'ceo', 'cfo', 'cto',
  'according', 'said', 'says', 'note', 'notes', 'headline', 'breaking',
  'public', 'publicly', 'listed', 'recent', 'large', 'largest',
  'i', 'we', 'my', 'our', 'his', 'her', 'their', 'he', 'she', 'they',
  'friend', 'alongside', 'plus', 'besides', 'beside', 'versus',
]);

function normalizeFieldName(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ownerNamesFrom(options?: PrivacyCheckOptions): string[] {
  const names = new Set(DEFAULT_OWNER_NAMES);
  if (options?.ownerNames) {
    for (const name of options.ownerNames) {
      const normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
      if (normalized) names.add(normalized);
    }
  }
  return [...names];
}

function ownerNameAlternation(names: string[]): string {
  return names
    .map((name) => escapeRegExp(name).replace(/\\ /g, String.raw`\s+`))
    .join('|');
}

function ownerNamedMoneyPattern(names: string[]): RegExp {
  const owners = ownerNameAlternation(names);
  const ownerRef = String.raw`(?:${owners})(?:['’]s)?`;
  const ownerTradeSubject =
    String.raw`(?:${owners})(?:\s+(?:at|from|of)\s+[A-Za-z][\w.&-]*)?(?:\s*\([^)]{1,40}\))?`;
  return new RegExp(
    String.raw`\b${ownerRef}\s+${MONEY_NOUNS}\b|\b${ownerTradeSubject}\s+${TRADE_VERBS}\b|\b${ownerRef}\s+(?:ibkr|interactive\s+brokers?|coinbase|brokerage|broker)\b|\b(?:ibkr|interactive\s+brokers?|coinbase|brokerage|broker)\s+(?:accounts?|positions?|orders?|balances?|stops?|holdings?|portfolio|wallets?)\b.{0,40}\b(?:for\s+)?(?:${owners})\b`,
    'i'
  );
}

function ownerFieldTokens(names: string[]): string[] {
  return names.map((name) => name.replace(/[^a-z0-9]/g, '')).filter(Boolean);
}

function fieldHasOwnerMoney(normalized: string, ownerTokens: string[]): boolean {
  const moneyTokens = [
    'holdings',
    'holding',
    'portfolio',
    'positions',
    'position',
    'coins',
    'stoploss',
    'stoplevel',
    'stops',
    'stop',
    'balances',
    'balance',
    'trades',
    'trade',
    'wallet',
    'watchlist',
    'account',
  ];
  const prefixes = ['my', 'our', 'owner', ...ownerTokens];
  const withoutMarketCoins = normalized.replace(/bitcoin/g, '').replace(/coinbase/g, '');
  return prefixes.some((prefix) => normalized.includes(prefix))
    && (
      moneyTokens.some((token) => normalized.includes(token))
      || withoutMarketCoins.includes('coin')
    );
}

function fieldHasBrokerageMoney(normalized: string): boolean {
  const brokers = ['ibkr', 'coinbase', 'brokerage', 'broker', 'interactivebrokers'];
  const money = ['account', 'balance', 'stop', 'holding', 'portfolio', 'position'];
  return brokers.some((broker) => normalized.includes(broker))
    && money.some((token) => normalized.includes(token));
}

function fieldHasOwnedBalance(normalized: string): boolean {
  if (!normalized.includes('balance')) return false;
  if (normalized.includes('balancesheet')) return false;
  return ['my', 'our', 'cash', 'account', 'ibkr', 'coinbase', 'broker', 'owner', 'usd', 'btc']
    .some((marker) => normalized.includes(marker));
}

function fieldBlockMessage(key: string): string {
  return `${FIELD_BLOCK_MESSAGE_PREFIX}${key}" appears to contain personal trading data`;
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

function firstHit(text: string, rules: Array<{ rule: string; pattern: RegExp }>): PrivacyRuleHit | null {
  for (const { rule, pattern } of rules) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return { rule, message: BLOCK_MESSAGE };
  }
  return null;
}

const INVISIBLE_CHARS = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/** NFKC, then fold lookalike apostrophes. Invisible characters are removed separately. */
function foldPrivacyMarks(text: string): string {
  return text.normalize('NFKC').replace(/[\u02BC\u00B4]/g, "'");
}

/**
 * Two readings of invisible characters: drop them, and treat them as a space.
 * A zero-width space may sit inside a word (`sto\u200bp`) or stand in for a space (`my\u200bIBKR`).
 */
function privacyTextVariants(text: string): string[] {
  const folded = foldPrivacyMarks(text);
  const stripped = folded.replace(INVISIBLE_CHARS, '');
  const spaced = folded.replace(INVISIBLE_CHARS, ' ');
  return stripped === spaced ? [stripped] : [stripped, spaced];
}

function foldTradeText(text: string): string {
  return text
    .replace(/\u0430/g, 'a')
    .replace(/\u0410/g, 'A');
}

function isTickerDot(text: string, index: number): boolean {
  const prev = text[index - 1];
  const next = text[index + 1];
  return !!prev && !!next && /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next);
}

function clauseImmediatelyBefore(textBefore: string): string {
  for (let i = textBefore.length - 1; i >= 0; i--) {
    const char = textBefore[i];
    if (char === ';' || char === '\n') return textBefore.slice(i + 1);
    if (char === '.' && !isTickerDot(textBefore, i)) return textBefore.slice(i + 1);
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

/** Strip a trailing parenthetical or bracket that is not a numeric id. */
function consumeTrailingLabel(text: string, end: number): number {
  let i = skipTrailingSpace(text, end);
  if (i === 0) return end;
  const close = text[i - 1];
  const open = close === ')' ? '(' : close === ']' ? '[' : '';
  if (!open) return end;
  i -= 1;
  const innerEnd = i;
  while (i > 0 && innerEnd - i < 40 && text[i - 1] !== open && text[i - 1] !== close) i -= 1;
  if (i === 0 || text[i - 1] !== open) return end;
  const inner = text.slice(i, innerEnd).trim();
  if (!inner || /^\d+$/.test(inner)) return end;
  i -= 1;
  const before = skipTrailingSpace(text, i);
  if (before === 0) return end;
  return before;
}

function stripTradeSubjectFiller(text: string): string {
  let end = text.length;
  while (end > 0) {
    const before = end;
    end = consumeTrailingLabel(text, end);
    end = consumeTrailingForm(text, end);
    end = consumeTrailingAdverb(text, end);
    end = consumeTrailingPunctuation(text, end);
    end = consumeTrailingPossessive(text, end);
    if (end === before) break;
  }
  return text.slice(0, end);
}

function stripTrailingCollectiveFillers(text: string): string {
  return text.trim().replace(/(?:\s+(?:have|has|had|collectively))+\s*$/i, '').trim();
}

function lastSubjectSegment(clause: string): string {
  const parts = clause.split(/[,:]/).map((part) => part.trim()).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  const first = last.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (parts.length > 1 && SUBJECT_PREPOSITIONS.has(first)) {
    return `${parts[parts.length - 2]} ${last}`;
  }
  return last;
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

function subjectIsPublicInstitution(subject: string, extra?: ReadonlySet<string>): boolean {
  const normalized = normalizeInstitutionName(subject);
  if (!normalized) return false;
  if (BUILTIN_PUBLIC_INSTITUTIONS.has(normalized)) return true;
  return extra?.has(normalized) === true;
}

function commonInstitutionIsCapitalized(words: string[]): boolean {
  const normalized = normalizeInstitutionName(words.join(' '));
  if (!CAPITALIZED_COMMON_INSTITUTIONS.has(normalized)) return true;
  return /^[A-Z]/.test(words[0] ?? '');
}

function institutionPhrase(words: string[], extra?: ReadonlySet<string>): boolean {
  return subjectIsPublicInstitution(words.join(' '), extra) && commonInstitutionIsCapitalized(words);
}

function trailingInstitutionAfterLeadingPp(words: string[], extra?: ReadonlySet<string>): boolean {
  if (words.length < 3 || !SUBJECT_PREPOSITIONS.has(words[0]!.toLowerCase())) return false;
  for (let len = Math.min(6, words.length - 2); len >= 1; len--) {
    const slice = words.slice(words.length - len);
    if (institutionPhrase(slice, extra)) return true;
  }
  return false;
}

function subjectWords(segment: string): string[] {
  return dropLeadingSubjectNoise(
    (stripTradeSubjectFiller(segment).match(/[A-Za-z0-9]+/g) ?? []).filter((word) => word.toLowerCase() !== 's')
  );
}

function singleSubjectIsPublicInstitution(
  segment: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  const words = subjectWords(segment);
  if (words.length === 0) return false;
  if (institutionPhrase(words, extra)) return true;
  if (words.length === 1 && tickers?.has(words[0]!.toUpperCase()) && ACTOR_TICKER_TOKEN.test(words[0]!.toUpperCase())) {
    return true;
  }
  return trailingInstitutionAfterLeadingPp(words, extra);
}

function joinedSubjectParts(segment: string): string[] | null {
  if (!/\s+(?:and|&)\s+/i.test(segment)) return null;
  const parts = segment.split(/\s+(?:and|&)\s+/i).map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) return [];
  return parts;
}

function subjectBeforeVerbIsPublicInstitution(
  textBefore: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  const clause = stripTrailingCollectiveFillers(stripTradeSubjectFiller(clauseImmediatelyBefore(textBefore)));
  const segment = lastSubjectSegment(clause);
  const joined = joinedSubjectParts(segment);
  if (joined) {
    return joined.length > 0 && joined.every((part) => singleSubjectIsPublicInstitution(part, extra, tickers));
  }
  return singleSubjectIsPublicInstitution(segment, extra, tickers);
}

const PERSON_TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr']);

function looksLikePersonName(word: string, extra?: ReadonlySet<string>): boolean {
  if (word.length < 2 || !/^[A-Za-z]+$/.test(word)) return false;
  const lower = word.toLowerCase();
  if (PERSON_TITLES.has(lower)) return false;
  if (NON_PERSON_SUBJECT_WORDS.has(lower)) return false;
  if (subjectIsPublicInstitution(lower, extra) || BUILTIN_PUBLIC_INSTITUTIONS.has(lower)) return false;
  if (SUBJECT_ARTICLES.has(lower) || SUBJECT_PREPOSITIONS.has(lower) || SUBJECT_LEAD_ADJUNCTS.has(lower)) {
    return false;
  }
  if (extra) {
    for (const name of extra) {
      if (name.split(' ').includes(lower)) return false;
    }
  }
  return true;
}

function segmentHasNamedPerson(segment: string, extra?: ReadonlySet<string>): boolean {
  const words = subjectWords(segment);
  if (words.length === 0 || institutionPhrase(words, extra)) return false;

  let index = 0;
  if (PERSON_TITLES.has(words[0]!.toLowerCase())) index = 1;
  const head = words[index];
  if (!head || !looksLikePersonName(head, extra)) {
    const tail = words[words.length - 1];
    return !!tail && looksLikePersonName(tail, extra) && words.length > 1;
  }

  const next = words[index + 1]?.toLowerCase();
  if (!next) return true;
  if (looksLikePersonName(words[index + 1]!, extra)) return true;
  if (SUBJECT_PREPOSITIONS.has(next) || next === 'and' || next === 'vs') return true;
  if (next === 'alongside' || next === 'plus' || next === 'besides' || next === 'beside') return true;
  if (subjectIsPublicInstitution(words.slice(index + 1).join(' '), extra)) return true;
  return false;
}

/**
 * Warn when a bought/sold/holding quantity is attributed to a named person.
 * An organisation or ticker subject, including `Tesla (DAVE)`, stays a pass.
 */
function namedPersonTrade(
  text: string,
  extra?: ReadonlySet<string>,
  tickers?: ReadonlySet<string>
): boolean {
  const folded = foldTradeText(text);
  const matches = [...folded.matchAll(new RegExp(BOUGHT_SOLD_HOLDING_SOURCE, 'gi'))];
  for (const match of matches) {
    const before = folded.slice(0, match.index ?? 0);
    if (subjectBeforeVerbIsPublicInstitution(before, extra, tickers)) continue;
    const clause = stripTrailingCollectiveFillers(stripTradeSubjectFiller(clauseImmediatelyBefore(before)));
    const segment = lastSubjectSegment(clause);
    const joined = joinedSubjectParts(segment);
    if (joined) {
      if (joined.some((part) => segmentHasNamedPerson(part, extra))) return true;
      continue;
    }
    if (segmentHasNamedPerson(segment, extra)) return true;
    const nearby = subjectWords(clause);
    const last = nearby[nearby.length - 1];
    if (last && looksLikePersonName(last, extra)) return true;
  }
  return false;
}

const BLOCK_CONTENT_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'own-holdings', pattern: FIRST_PERSON_HOLD },
  { rule: 'own-holdings', pattern: FIRST_PERSON_HAVE },
  { rule: 'own-holdings', pattern: OWN_QUANTITY },
  { rule: 'stop-levels', pattern: STOP_LEVEL_FIRST_PERSON },
  { rule: 'stop-levels', pattern: STOP_LEVEL_FIELDISH },
  { rule: 'brokerage-account', pattern: BROKERAGE_ACCOUNT },
  { rule: 'brokerage-account', pattern: ACCOUNT_ID_VALUE },
  { rule: 'brokerage-account', pattern: IBKR_ACCOUNT_ID },
  { rule: 'brokerage-account', pattern: FIRST_PERSON_BROKERAGE },
  { rule: 'balances', pattern: BALANCE_FIRST_PERSON },
  { rule: 'first-person-money', pattern: FIRST_PERSON_MONEY },
  { rule: 'wallet-address', pattern: BLOCK_WALLET_ETH },
  { rule: 'wallet-address', pattern: BLOCK_WALLET_BTC_BECH32 },
  { rule: 'wallet-address', pattern: BLOCK_WALLET_BTC_LEGACY },
  { rule: 'email', pattern: BLOCK_EMAIL },
  { rule: 'bracketed-id-trade', pattern: BLOCK_BRACKETED_ID_TRADE },
];

const WARN_CONTENT_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'bare-trade-quantity', pattern: WARN_BARE_TRADE },
  { rule: 'generic-stop-loss', pattern: WARN_GENERIC_STOP },
  { rule: 'generic-balance', pattern: WARN_GENERIC_BALANCE },
  { rule: 'brokerage-money', pattern: WARN_BROKERAGE_MONEY },
  { rule: 'third-person-stop', pattern: WARN_THIRD_PERSON_STOP },
];

export function evaluatePrivacyFieldName(key: string, options?: PrivacyCheckOptions): PrivacyEvaluation {
  const normalized = normalizeFieldName(key);
  const ownerTokens = ownerFieldTokens(ownerNamesFrom(options));
  if (
    BLOCK_FIELD_NAMES.has(normalized)
    || BLOCK_FIELD_SUBSTRINGS.some((token) => normalized.includes(token))
    || fieldHasOwnerMoney(normalized, ownerTokens)
    || fieldHasBrokerageMoney(normalized)
    || fieldHasOwnedBalance(normalized)
  ) {
    return {
      block: { rule: 'owner-field', message: fieldBlockMessage(key) },
      warnings: [],
    };
  }
  if (
    WARN_FIELD_NAMES.has(normalized)
    || normalized.includes('holdings')
    || normalized.includes('walletaddress')
  ) {
    return {
      block: null,
      warnings: [{ rule: 'borderline-field', message: fieldBlockMessage(key) }],
    };
  }
  return { block: null, warnings: [] };
}

export function evaluatePrivacyContent(text: string, options?: PrivacyCheckOptions): PrivacyEvaluation {
  if (privacyInputExceedsBounds(text)) {
    return { block: { rule: 'input-bounds', message: BOUNDS_MESSAGE }, warnings: [] };
  }

  const warnings: PrivacyRuleHit[] = [];
  const seenWarnings = new Set<string>();
  for (const variant of privacyTextVariants(text)) {
    const block = firstHit(variant, [
      ...BLOCK_CONTENT_RULES,
      { rule: 'owner-named-money', pattern: ownerNamedMoneyPattern(ownerNamesFrom(options)) },
    ]);
    if (block) return { block, warnings: [] };
    for (const { rule, pattern } of WARN_CONTENT_RULES) {
      pattern.lastIndex = 0;
      if (pattern.test(variant) && !seenWarnings.has(rule)) {
        seenWarnings.add(rule);
        warnings.push({ rule, message: BLOCK_MESSAGE });
      }
    }
    if (namedPersonTrade(variant, options?.publicInstitutions, options?.publicTickers) && !seenWarnings.has('named-person-trade')) {
      seenWarnings.add('named-person-trade');
      warnings.push({ rule: 'named-person-trade', message: BLOCK_MESSAGE });
    }
  }
  return { block: null, warnings };
}

export function privacyRowId(row: Record<string, unknown>): string {
  for (const key of ['id', 'id_mover', 'id_verifier']) {
    const value = row[key];
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return 'unknown';
}

export function logPrivacyWarnings(rowId: string, warnings: PrivacyRuleHit[]): void {
  for (const warning of warnings) {
    console.warn(`privacy warning: row ${rowId} rule ${warning.rule}`);
  }
}

export function evaluatePrivacyRow(
  row: Record<string, unknown>,
  options?: PrivacyCheckOptions
): PrivacyEvaluation {
  const warnings: PrivacyRuleHit[] = [];
  for (const [key, value] of Object.entries(row)) {
    const field = evaluatePrivacyFieldName(key, options);
    if (field.block) return { block: field.block, warnings: [] };
    warnings.push(...field.warnings);

    if (typeof value === 'string' && value.length > 0) {
      const content = evaluatePrivacyContent(value, options);
      if (content.block) return { block: content.block, warnings: [] };
      warnings.push(...content.warnings);
    }
  }
  return { block: null, warnings };
}

export function isPrivacyViolatingFieldName(key: string, options?: PrivacyCheckOptions): string | null {
  return evaluatePrivacyFieldName(key, options).block?.message ?? null;
}

export function isPrivacyViolatingContent(text: string, options?: PrivacyCheckOptions): string | null {
  return evaluatePrivacyContent(text, options).block?.message ?? null;
}

export function isPrivacyViolatingRow(row: Record<string, unknown>, options?: PrivacyCheckOptions): string | null {
  const evaluation = evaluatePrivacyRow(row, options);
  if (evaluation.warnings.length > 0) {
    logPrivacyWarnings(privacyRowId(row), evaluation.warnings);
  }
  return evaluation.block?.message ?? null;
}

export function isPrivacyViolatingHeaders(headers: string[], options?: PrivacyCheckOptions): string | null {
  for (const header of headers) {
    const evaluation = evaluatePrivacyFieldName(header, options);
    if (evaluation.block) return evaluation.block.message;
    if (evaluation.warnings.length > 0) {
      logPrivacyWarnings(`header:${header}`, evaluation.warnings);
    }
  }
  return null;
}

function normalizeInstitutionName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function actorCellText(value: unknown): string {
  if (value == null) return '';
  return String(value).trim();
}

/** Blank staging is live. Any staging value, including `delete`, is not. */
function actorRowIsLive(row: Record<string, unknown>): boolean {
  return actorCellText(row.staging) === '';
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

/**
 * Tickers from live organisation and regulator actor rows.
 * Only the `ticker` field is read. Exchange prefixes, `ticker/exchange`,
 * and all-caps text in `name`, `role`, `bio`, or `tags` are ignored.
 * Person rows are ignored, so a personal name such as `DAVE` is never a ticker.
 * A missing `ticker` field contributes nothing.
 */
export function publicTickersFromActors(rows: Record<string, unknown>[]): Set<string> {
  const tickers = new Set<string>();
  for (const row of rows) {
    const entityType = normalizeInstitutionName(String(row.entity_type ?? ''));
    if (!PUBLIC_INSTITUTION_ENTITY_TYPES.has(entityType)) continue;
    if (!actorRowIsLive(row)) continue;
    const ticker = actorCellText(row.ticker).toUpperCase();
    if (ACTOR_TICKER_TOKEN.test(ticker)) tickers.add(ticker);
  }
  return tickers;
}
