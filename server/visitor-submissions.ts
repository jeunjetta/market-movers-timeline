/**
 * Turn an authenticated visitor write into a pending_submissions row.
 * Live published events are never modified here.
 */

import crypto from 'node:crypto';
import type { AuthUser } from './auth.js';
import type { PendingSubmission } from './duckdb-store.js';

export type SubmissionKind =
  | 'event'
  | 'event_update'
  | 'event_delete'
  | 'comment'
  | 'comment_update'
  | 'comment_delete'
  | 'causal_link'
  | 'causal_link_update'
  | 'causal_link_delete'
  | 'entity_relation'
  | 'entity_relation_update'
  | 'entity_relation_delete';

const MAX_TEXT = 4000;
const MAX_PAYLOAD = 20000;

export interface BuildSubmissionInput {
  user: AuthUser;
  kind: SubmissionKind;
  body: Record<string, unknown>;
  targetId?: string;
  knownEventIds?: ReadonlySet<string>;
  now?: Date;
}

export function buildVisitorSubmission(
  input: BuildSubmissionInput
): { ok: true; submission: PendingSubmission } | { ok: false; error: string } {
  const now = input.now ?? new Date();
  const kind = input.kind;
  const body = input.body;

  let shortText = '';
  let longText = '';
  let type: string = kind;
  let startAt = now;
  let sourceUrls: string[] | null = null;

  if (kind === 'event' || kind === 'event_update') {
    const title = stringField(body.title);
    const date = stringField(body.date);
    if (kind === 'event' && (!title || !date)) {
      return { ok: false, error: 'Both `title` and `date` are required.' };
    }
    if (kind === 'event_update' && !title && !date && !stringField(body.summary)) {
      return { ok: false, error: 'Describe the change to propose.' };
    }
    const summary = stringField(body.summary) || title || 'Event update';
    shortText = (title || summary).slice(0, 80);
    longText = summary.slice(0, MAX_TEXT);
    type = stringField(body.category) || 'event';
    if (date) {
      const parsed = new Date(date);
      if (Number.isNaN(parsed.getTime())) return { ok: false, error: 'Invalid event date.' };
      startAt = parsed;
    }
    sourceUrls = collectUrls(body);
  } else if (kind === 'event_delete' || kind === 'comment_delete' || kind === 'causal_link_delete' || kind === 'entity_relation_delete') {
    const id = (input.targetId ?? '').trim();
    if (!id) return { ok: false, error: 'Missing id.' };
    shortText = `Remove ${kind.replace('_delete', '')} ${id}`.slice(0, 80);
    longText = `Removal request for ${id}`;
    type = kind;
  } else if (kind === 'comment' || kind === 'comment_update') {
    const text = stringField(body.text);
    if (!text) return { ok: false, error: 'Comment text is required.' };
    if (text.length > MAX_TEXT) return { ok: false, error: 'Comment is too long.' };
    shortText = text.slice(0, 80);
    longText = text;
    type = 'comment';
  } else if (kind === 'causal_link' || kind === 'causal_link_update') {
    const source = stringField(body.source);
    const target = stringField(body.target);
    if (!source || !target || source === target) {
      return { ok: false, error: 'Edge requires two distinct event IDs.' };
    }
    if (input.knownEventIds && (!input.knownEventIds.has(source) || !input.knownEventIds.has(target))) {
      return { ok: false, error: 'Edge endpoints must be existing event IDs.' };
    }
    const label = stringField(body.label) || 'Causal market relationship';
    shortText = label.slice(0, 80);
    longText = `${source} → ${target}: ${label}`.slice(0, MAX_TEXT);
    type = stringField(body.type) || 'causal_link';
  } else {
    const sourceEntity = stringField(body.sourceEntity);
    const targetEntity = stringField(body.targetEntity);
    if (!sourceEntity || !targetEntity || sourceEntity.toLowerCase() === targetEntity.toLowerCase()) {
      return { ok: false, error: 'Two distinct entity names are required.' };
    }
    const label = stringField(body.label) || 'Entity relationship';
    shortText = label.slice(0, 80);
    longText = `${sourceEntity} → ${targetEntity}: ${label}`.slice(0, MAX_TEXT);
    type = stringField(body.type) || 'entity_relation';
  }

  const payload = {
    kind,
    targetId: input.targetId?.trim() || null,
    body: stripAttribution(body),
  };
  const payloadJson = JSON.stringify(payload);
  if (payloadJson.length > MAX_PAYLOAD) {
    return { ok: false, error: 'Submission is too large.' };
  }

  const submission: PendingSubmission = {
    id: crypto.randomUUID(),
    submitter_id: input.user.userId,
    submitted_at: now,
    status: 'pending',
    short_text: shortText,
    long_text: longText,
    type,
    start_at: startAt,
    source_urls: sourceUrls,
    submitter_email: input.user.email,
    submitter_name: input.user.name,
    submitter_category: input.user.category,
    submission_kind: kind,
    payload_json: payloadJson,
  };
  return { ok: true, submission };
}

export function serializeQueuedSubmission(submission: PendingSubmission): Record<string, unknown> {
  return {
    id: submission.id,
    status: submission.status,
    kind: submission.submission_kind ?? null,
    submitterId: submission.submitter_id,
    email: submission.submitter_email ?? null,
    name: submission.submitter_name ?? null,
    category: submission.submitter_category ?? null,
    shortText: submission.short_text,
    startAt: submission.start_at.toISOString(),
  };
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stripAttribution(body: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === 'email' || key === 'name' || key === 'userId' || key === 'category' || key === 'role') continue;
    next[key] = value;
  }
  return next;
}

function collectUrls(body: Record<string, unknown>): string[] | null {
  const sources = body.sources;
  if (!Array.isArray(sources)) return null;
  const urls: string[] = [];
  for (const source of sources) {
    if (typeof source === 'string' && /^https?:\/\//i.test(source)) urls.push(source);
    if (source && typeof source === 'object' && 'url' in source) {
      const url = (source as { url?: unknown }).url;
      if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) urls.push(url.trim());
    }
    if (urls.length >= 10) break;
  }
  return urls.length > 0 ? urls : null;
}
