/**
 * P0 privacy guard (#1, narrowed by #138).
 *
 * Hard-block only genuine personal financial data of the site owner:
 * own holdings or position sizes, stop levels, brokerage account references,
 * balances, and first-person money phrases.
 *
 * Third-person and generic market wording passes. Borderline matches warn
 * (row id + rule) and do not fail the load.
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
const WARN_PAREN_TRADE =
  /^\s*\([^)]{1,40}\)\s+(?:bought|sold|holding)\s+\d+(?:,\d{3})*(?:\.\d+)?\s*(?:btc|eth|shares?|coins?|units?)\b/i;
const WARN_WALLET_ETH = /\b0x[a-fA-F0-9]{40}\b/;
const WARN_WALLET_BTC_BECH32 = /\bbc1[a-zA-HJ-NP-Z0-9]{39,59}\b/;
const WARN_WALLET_BTC_LEGACY = /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/;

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
];

const WARN_CONTENT_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'bare-trade-quantity', pattern: WARN_BARE_TRADE },
  { rule: 'bare-trade-quantity', pattern: WARN_PAREN_TRADE },
  { rule: 'generic-stop-loss', pattern: WARN_GENERIC_STOP },
  { rule: 'generic-balance', pattern: WARN_GENERIC_BALANCE },
  { rule: 'brokerage-money', pattern: WARN_BROKERAGE_MONEY },
  { rule: 'wallet-address', pattern: WARN_WALLET_ETH },
  { rule: 'wallet-address', pattern: WARN_WALLET_BTC_BECH32 },
  { rule: 'wallet-address', pattern: WARN_WALLET_BTC_LEGACY },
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

  const block = firstHit(text, [
    ...BLOCK_CONTENT_RULES,
    { rule: 'owner-named-money', pattern: ownerNamedMoneyPattern(ownerNamesFrom(options)) },
  ]);
  const warnings: PrivacyRuleHit[] = [];
  if (!block) {
    for (const { rule, pattern } of WARN_CONTENT_RULES) {
      pattern.lastIndex = 0;
      if (pattern.test(text)) warnings.push({ rule, message: BLOCK_MESSAGE });
    }
  }
  return { block, warnings };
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
