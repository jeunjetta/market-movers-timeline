import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { storyHappened } from '../src/lib/story-reading.js';
import { forecastDisplayCopy } from '../src/lib/v3-dataset-map.js';

interface PublicStoryEvent {
  id: string;
  short_text: string;
  long_text: string;
  is_forecast: boolean;
  start_at: string;
  verified_short_text: string;
  verified_long_text: string;
  has_verified: boolean;
}

interface PublicStorySnapshot {
  captured_at: string;
  events: PublicStoryEvent[];
}

const SNAPSHOT_PATH = path.join(process.cwd(), 'tests', 'fixtures', 'public-story-snapshot.json');

/** Sentence end: . ! or ?, then an optional closing quote or parenthesis. */
const SENTENCE_END = /[.!?]["'\u2019\u201d)\]]*$/;

describe('story What happened over the public snapshot', () => {
  it('keeps every public event as a prefix of its long text and a finished sentence', () => {
    const snapshot = readSnapshot();
    const nowMs = Date.parse(snapshot.captured_at);
    assert.equal(Number.isFinite(nowMs), true);
    assert.equal(snapshot.events.length, 308);
    const ids = new Set(snapshot.events.map((event) => event.id));
    for (const id of [
      'mov-20261125-sens-warren-van-hollen',
      'mov-20261201-strategy-s-msci-exit',
      'mov-20261209-sen-cynthia-lummis-introduce',
      'mov-20261228-btc-slides-47646-cuba-strike-chip-bill',
    ]) {
      assert.equal(ids.has(id), true, `missing ${id}`);
    }

    for (const event of snapshot.events) {
      const longText = publicLongText(event, nowMs);
      const happened = storyHappened({
        id: event.id,
        title: publicTitle(event, nowMs),
        shortLabel: '',
        summary: longText,
        status: 'unverified',
        timestampMs: Date.parse(event.start_at),
      });
      assert.equal(longText.startsWith(happened), true, `${event.id} is not a prefix: ${happened}`);
      assert.equal(
        happened === longText || SENTENCE_END.test(happened),
        true,
        `${event.id} does not end a sentence: ${happened}`
      );
    }
  });

  it('rejects a mid-sentence cut that the prefix check alone would accept', () => {
    const snapshot = readSnapshot();
    const event = snapshot.events.find((row) => row.id === 'mov-20261002-us-sept-payrolls-29k');
    assert.ok(event);
    const longText = event.long_text.trim();
    const cut = longText.slice(0, 35);
    assert.equal(longText.startsWith(cut), true);
    assert.equal(cut === longText || SENTENCE_END.test(cut), false);
  });
});

function readSnapshot(): PublicStorySnapshot {
  return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8')) as PublicStorySnapshot;
}

function publicTitle(event: PublicStoryEvent, nowMs: number): string {
  return displayCopy(event, nowMs).title;
}

function publicLongText(event: PublicStoryEvent, nowMs: number): string {
  const display = displayCopy(event, nowMs);
  return (display.summary || display.title).trim();
}

function displayCopy(event: PublicStoryEvent, nowMs: number): { title: string; summary: string } {
  const startMs = Date.parse(event.start_at);
  return forecastDisplayCopy({
    isForecast: event.is_forecast,
    startMs,
    nowMs,
    moverShort: event.short_text.trim(),
    moverLong: event.long_text.trim() || event.short_text.trim(),
    verifiedShort: event.verified_short_text,
    verifiedLong: event.verified_long_text,
    hasVerified: event.has_verified,
  });
}
