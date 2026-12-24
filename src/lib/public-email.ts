/**
 * Public-read email redaction (#134).
 *
 * Stored rows stay verbatim. Served text drops email-like tokens, including
 * full-width ＠, zero-width splits, and obfuscated forms such as `name [at] domain`.
 * Display names that are themselves emails stay hidden; ordinary names stay public.
 */

export const EMAIL_REDACTION = '[email redacted]';

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** `@`, full-width `＠`, or an obfuscated at-sign. */
const AT = String.raw`(?:@|＠|\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\})`;
/** A dot or an obfuscated dot. */
const DOT = String.raw`(?:\.|\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})`;
const LOCAL = String.raw`[A-Z0-9._%+-]+`;
const LABEL = String.raw`[A-Z0-9-]+`;
const DOMAIN = String.raw`${LABEL}(?:\s*${DOT}\s*${LABEL})+`;

const EMAIL_TOKEN = new RegExp(String.raw`${LOCAL}\s*${AT}\s*(?:${DOMAIN}|localhost)\b`, 'gi');

function normalizePublicText(value: string): string {
  return value.replace(ZERO_WIDTH, '');
}

/** True when the text contains an email-like token. */
export function containsPublicEmail(value: string): boolean {
  EMAIL_TOKEN.lastIndex = 0;
  return EMAIL_TOKEN.test(normalizePublicText(value));
}

/**
 * Replace every email-like token with `[email redacted]`.
 * Empty input stays empty. Non-email `@` handles such as `@desk` stay unchanged.
 */
export function redactPublicEmails(value: string): string {
  const clean = normalizePublicText(value);
  EMAIL_TOKEN.lastIndex = 0;
  return clean.replace(EMAIL_TOKEN, EMAIL_REDACTION);
}

/** Redact a nullable public text field. Blank results become null. */
export function redactPublicEmailsOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const redacted = redactPublicEmails(value).trim();
  return redacted === '' ? null : redacted;
}

/**
 * True when a display name is an email or contains an email-like token.
 * A name that merely includes `@` or `＠` is treated as private, matching #112/#113.
 */
export function isPrivateDisplayName(value: string): boolean {
  const clean = normalizePublicText(value);
  if (clean.includes('@') || clean.includes('＠')) return true;
  return containsPublicEmail(clean);
}
