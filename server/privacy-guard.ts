/**
 * P0 privacy guard (#1, #163).
 *
 * Hard-block email addresses, crypto wallet addresses, private keys, BIP39
 * seed phrases, Luhn-valid card numbers, IBAN-like account strings, and
 * first-person money or holdings wording. Name-based rules stay removed, so a
 * bare owner name and a third-person possessive such as "Karin's coins" pass.
 * Text is NFKC-normalised and invisible characters are stripped before matching.
 * URL-typed fields (`url`, `source_urls`) skip the card-number digit-run rule
 * so public source ids do not fail the load. A query parameter whose value is
 * itself a card number still blocks. Every other rule still runs on URL fields.
 */

import { BIP39_ENGLISH } from './bip39-english.js';

export type PrivacyCheckOptions = {
  /** Lowercased institution names from the actors tab, plus any caller-supplied names. */
  publicInstitutions?: ReadonlySet<string>;
  /** Uppercased tickers taken from organisation and regulator actor rows. */
  publicTickers?: ReadonlySet<string>;
  /**
   * Extra owner identifiers. Kept so callers can pass the same options object.
   * Name-based matching is not used.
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

const BLOCK_WALLET_ETH = /\b0x[a-fA-F0-9]{40}\b/i;
const BLOCK_WALLET_BTC_BECH32 = /\bbc1[a-zA-HJ-NP-Z0-9]{39,59}\b/i;
const BLOCK_WALLET_BTC_LEGACY = /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/;
/** ASCII `@` and fullwidth `＠`. */
const BLOCK_EMAIL = /[A-Z0-9._%+-]+[@＠][A-Z0-9.-]+\.[A-Z]{2,}/i;
const BLOCK_PRIVATE_KEY_PEM = /-----BEGIN(?: [A-Z0-9]+)? PRIVATE KEY-----/;
const BLOCK_PRIVATE_KEY_WIF = /\b(?:5[HJK][1-9A-HJ-NP-Za-km-z]{49}|[KL][1-9A-HJ-NP-Za-km-z]{51})\b/;
const BLOCK_PRIVATE_KEY_HEX =
  /\b(?:private[- ]?keys?|privkeys?|secret[- ]?keys?)\b.{0,48}\b(?:0x)?[0-9a-fA-F]{64}\b|\b(?:0x)?[0-9a-fA-F]{64}\b.{0,48}\b(?:private[- ]?keys?|privkeys?|secret[- ]?keys?)\b/i;
const CARD_CANDIDATE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/gi;
const SEED_PHRASE_LENGTHS = new Set([12, 15, 18, 21, 24]);
/** ISO 13616 IBAN lengths by country. Unknown prefixes fail the length check. */
const IBAN_LENGTH_BY_COUNTRY: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26,
  IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21,
  LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28,
  NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25,
  SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};
/** ISO 3166-1 alpha-2 codes. IBAN country prefixes must be in this set. */
const ISO_3166_ALPHA2 = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
    'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
    'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
  ).split(' ')
);

const BROKERAGE_FILLER = String.raw`(?:(?:ibkr|broker|brokerage|coinbase|interactive\s+brokers?)\s+)?`;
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
const BALANCE_FIRST_PERSON =
  /\b(?:my|our)\s+(?:cash\s+|account\s+|usd\s+|btc\s+|coinbase\s+|ibkr\s+)?balances?\b/i;

const INVISIBLE_CHARS = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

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

/** NFKC, then fold lookalike apostrophes and drop zero-width characters. */
function normalizePrivacyText(text: string): string {
  return foldPrivacyMarks(text).replace(INVISIBLE_CHARS, '');
}

/** NFKC, then fold lookalike apostrophes. Invisible characters are removed separately. */
function foldPrivacyMarks(text: string): string {
  return text.normalize('NFKC').replace(/[\u02BC\u00B4]/g, "'");
}

/**
 * Two readings of invisible characters: drop them, and treat them as a space.
 * A zero-width space may sit inside a token or stand in for a separator.
 */
function privacyTextVariants(text: string): string[] {
  const folded = foldPrivacyMarks(text);
  const stripped = folded.replace(INVISIBLE_CHARS, '');
  const spaced = folded.replace(INVISIBLE_CHARS, ' ');
  return stripped === spaced ? [stripped] : [stripped, spaced];
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = digits.charCodeAt(i) - 48;
    if (value < 0 || value > 9) return false;
    if (doubleDigit) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function hasCardNumber(text: string): boolean {
  CARD_CANDIDATE.lastIndex = 0;
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return true;
  }
  return false;
}

function ibanChecksumValid(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const country = compact.slice(0, 2);
  if (!ISO_3166_ALPHA2.has(country)) return false;
  if (IBAN_LENGTH_BY_COUNTRY[country] !== compact.length) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const chunk = char >= 'A' && char <= 'Z' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of chunk) {
      remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

function hasIban(text: string): boolean {
  IBAN_CANDIDATE.lastIndex = 0;
  for (const match of text.matchAll(IBAN_CANDIDATE)) {
    const compact = match[0].replace(/[ -]/g, '').toUpperCase();
    if (ibanChecksumValid(compact)) return true;
  }
  return false;
}

/**
 * 12/15/18/21/24 consecutive BIP39 words. Function words such as "the" and
 * "of" are absent from the list, so ordinary market prose does not match.
 */
function hasSeedPhrase(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  let run = 0;
  for (const word of words) {
    if (BIP39_ENGLISH.has(word)) {
      run += 1;
      if (SEED_PHRASE_LENGTHS.has(run)) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function firstPersonHit(text: string): PrivacyRuleHit | null {
  if (FIRST_PERSON_HOLD.test(text) || FIRST_PERSON_HAVE.test(text) || OWN_QUANTITY.test(text)) {
    return { rule: 'own-holdings', message: BLOCK_MESSAGE };
  }
  if (STOP_LEVEL_FIRST_PERSON.test(text) || STOP_LEVEL_FIELDISH.test(text)) {
    return { rule: 'stop-levels', message: BLOCK_MESSAGE };
  }
  if (FIRST_PERSON_BROKERAGE.test(text)) return { rule: 'brokerage-account', message: BLOCK_MESSAGE };
  if (BALANCE_FIRST_PERSON.test(text)) return { rule: 'balances', message: BLOCK_MESSAGE };
  if (FIRST_PERSON_MONEY.test(text)) return { rule: 'first-person-money', message: BLOCK_MESSAGE };
  return null;
}

/** Spreadsheet columns that hold URLs rather than prose. */
const URL_FIELD_NAMES = new Set(['url', 'source_urls']);

function isUrlTypedField(key: string): boolean {
  return URL_FIELD_NAMES.has(key.trim().toLowerCase());
}

function decodeQueryValue(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

/**
 * Card numbers that occupy a whole query-parameter value, such as
 * `?card=4111111111111111`. Hyphenated document keys in the query stay out.
 */
function urlQueryHasCardNumber(text: string): boolean {
  const queryPattern = /\?([^#]*)/g;
  for (const match of text.matchAll(queryPattern)) {
    const query = match[1] ?? '';
    for (const part of query.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      const raw = eq >= 0 ? part.slice(eq + 1) : part;
      const value = decodeQueryValue(raw).trim();
      if (/^[\d -]+$/.test(value) && hasCardNumber(value)) return true;
    }
  }
  return false;
}

function firstContentHit(text: string, skipCardNumber = false): PrivacyRuleHit | null {
  if (BLOCK_EMAIL.test(text)) return { rule: 'email', message: BLOCK_MESSAGE };
  if (
    BLOCK_WALLET_ETH.test(text) ||
    BLOCK_WALLET_BTC_BECH32.test(text) ||
    BLOCK_WALLET_BTC_LEGACY.test(text)
  ) {
    return { rule: 'wallet-address', message: BLOCK_MESSAGE };
  }
  if (
    BLOCK_PRIVATE_KEY_PEM.test(text) ||
    BLOCK_PRIVATE_KEY_WIF.test(text) ||
    BLOCK_PRIVATE_KEY_HEX.test(text)
  ) {
    return { rule: 'private-key', message: BLOCK_MESSAGE };
  }
  if (hasSeedPhrase(text)) return { rule: 'seed-phrase', message: BLOCK_MESSAGE };
  if (!skipCardNumber && hasCardNumber(text)) return { rule: 'card-number', message: BLOCK_MESSAGE };
  if (hasIban(text)) return { rule: 'iban', message: BLOCK_MESSAGE };
  return firstPersonHit(text);
}

function evaluatePrivacyUrlContent(text: string): PrivacyEvaluation {
  if (privacyInputExceedsBounds(text)) {
    return { block: { rule: 'input-bounds', message: BOUNDS_MESSAGE }, warnings: [] };
  }

  for (const variant of privacyTextVariants(text)) {
    const block = firstContentHit(variant, true);
    if (block) return { block, warnings: [] };
    if (urlQueryHasCardNumber(variant)) {
      return { block: { rule: 'card-number', message: BLOCK_MESSAGE }, warnings: [] };
    }
  }
  return { block: null, warnings: [] };
}

function privacyUrlCellTexts(value: unknown): string[] {
  if (typeof value === 'string') return value.length > 0 ? [value] : [];
  if (!Array.isArray(value)) return [];
  const texts: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) texts.push(item);
  }
  return texts;
}

export function evaluatePrivacyFieldName(
  key: string,
  _options?: PrivacyCheckOptions
): PrivacyEvaluation {
  const hit = firstContentHit(normalizePrivacyText(key));
  if (!hit) return { block: null, warnings: [] };
  return {
    block: { rule: hit.rule, message: fieldBlockMessage(key) },
    warnings: [],
  };
}

export function evaluatePrivacyContent(
  text: string,
  _options?: PrivacyCheckOptions
): PrivacyEvaluation {
  if (privacyInputExceedsBounds(text)) {
    return { block: { rule: 'input-bounds', message: BOUNDS_MESSAGE }, warnings: [] };
  }

  for (const variant of privacyTextVariants(text)) {
    const block = firstContentHit(variant);
    if (block) return { block, warnings: [] };
  }
  return { block: null, warnings: [] };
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

    if (isUrlTypedField(key)) {
      for (const text of privacyUrlCellTexts(value)) {
        const content = evaluatePrivacyUrlContent(text);
        if (content.block) return { block: content.block, warnings: [] };
        warnings.push(...content.warnings);
      }
      continue;
    }

    if (typeof value === 'string' && value.length > 0) {
      const content = evaluatePrivacyContent(value, options);
      if (content.block) return { block: content.block, warnings: [] };
      warnings.push(...content.warnings);
    }
  }
  return { block: null, warnings };
}

export function isPrivacyViolatingFieldName(
  key: string,
  options?: PrivacyCheckOptions
): string | null {
  return evaluatePrivacyFieldName(key, options).block?.message ?? null;
}

export function isPrivacyViolatingContent(
  text: string,
  options?: PrivacyCheckOptions
): string | null {
  return evaluatePrivacyContent(text, options).block?.message ?? null;
}

export function isPrivacyViolatingRow(
  row: Record<string, unknown>,
  options?: PrivacyCheckOptions
): string | null {
  const evaluation = evaluatePrivacyRow(row, options);
  if (evaluation.warnings.length > 0) {
    logPrivacyWarnings(privacyRowId(row), evaluation.warnings);
  }
  return evaluation.block?.message ?? null;
}

export function isPrivacyViolatingHeaders(
  headers: string[],
  options?: PrivacyCheckOptions
): string | null {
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
