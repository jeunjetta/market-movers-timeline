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
const MONTH_DATE_END = /(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.$/;

/** Complete public texts that end with no sentence punctuation. */
const NO_FINAL_PUNCTUATION_IDS = [
  'mov-20260910-ecb-raises-deposit-rate',
  'mov-20260930-open-usd-ousd-stablecoin',
  'mov-20261002-us-sept-payrolls-29k',
  'mov-20261002-btc-october-high-87',
  'mov-20261008-esma-opinion-mica-licensed',
  'mov-20261008-fed-rate-fears-1',
  'mov-20261009-eu-council-agrees-position',
  'mov-20261013-qivalis-37-european-banks',
  'mov-20261014-us-sept-cpi-0',
  'mov-20261015-cross-river-bank-integrates',
  'mov-20261019-jpm-coin-jpmd-deposit',
  'mov-20261021-btc-etfs-528m-biggest',
  'mov-20261022-btc-3-23-day',
  'mov-20261026-occ-grants-ripple-final',
  'mov-20261028-rlusd-listed-coinbase-prime',
  'mov-20261028-fomc-holds-3-75',
  'mov-20261029-ecb-holds-deposit-rate',
  'mov-20261030-intel-28-6-nasdaq',
  'mov-20261030-fitch-cuts-france-s',
  'mov-20261102-tether-redeems-burns-4',
  'mov-20261104-democrats-win-both-chambers',
  'mov-20261104-btc-local-high-81',
  'mov-20261106-us-oct-payrolls-165k',
  'mov-20261106-elliptic-binance-hackers-swa',
  'mov-20261110-lookonchain-14-public-compan',
  'mov-20261110-defillama-stablecoin-supply',
  'mov-20261110-visa-adds-monad-stablecoin',
  'mov-20261112-visa-adds-western-union',
  'mov-20261113-btc-13-nov-low',
  'mov-20261113-btc-1-minute-flash',
  'mov-20261113-643m-btc-liquidations-utc',
  'mov-20261113-us-oct-ppi-0',
  'mov-20261113-btc-etfs-185-4m',
  'mov-20261113-coinbase-institutional-fed-r',
  'mov-20261114-75m-btc-longs-liquidated',
  'mov-20261114-israel-hayom-reports-alleged',
  'mov-20261114-110m-btc-longs-liquidated',
  'mov-20261114-hype-drops-first-leading',
  'mov-20261114-32m-btc-longs-liquidated',
  'mov-20261115-btc-eth-only-drop',
  'mov-20261115-largest-single-market-sell',
  'mov-20261115-btc-low-61-946',
  'mov-20261115-short-squeeze-79m-btc',
  'mov-20261115-whale-deposits-coinbase-790',
  'mov-20261115-glassnode-whales-depositing',
  'mov-20261116-dbs-jpmorgan-kinexys-launch',
  'mov-20261116-strategy-8-k-bought',
  'mov-20261116-btc-etfs-7-9m',
  'mov-20261117-lookonchain-binance-hackers',
  'mov-20261117-coindesk-defillama-stablecoi',
  'mov-20261117-glassnode-capitulation-level',
  'mov-20261117-binance-hacker-moves-63m',
  'mov-20261117-us-btc-etfs-239',
  'mov-20261118-binance-hack-wallet-moves',
  'mov-20261118-coindesk-btc-s-12',
  'mov-20261119-anthropic-ant-first-trade-2',
  'mov-20261119-btc-breaks-below-sat',
  'mov-20261120-coindesk-24h-crypto-liquidat',
  'mov-20261120-gold-falls-toward-3',
  'mov-20261120-preliminary-us-spot-btc',
  'mov-20270108-esma-deadline-eu-crypto',
  'mov-20270207-lagarde-steps-down-ecb',
  'mov-20270331-project-faro-bank-usd',
] as const;

/** Complete public sentences that end on a month date such as 30 Nov. */
const MONTH_DATE_END_IDS = [
  'mov-20261110-anthropic-roadshow',
  'mov-20261111-msci-confirms-strategy-mstr',
  'mov-20261114-btc-65k-cascade',
  'mov-20261118-fed-minutes-28-oct',
  'mov-20261119-ici-money-market-funds',
  'mov-20261124-cme-raises-comex-gold',
  'mov-20261125-after-hot-october-core',
  'mov-20261203-anthropic-nasdaq-100-inclusion',
  'mov-20261209-broadcom-avgo-adobe-adbe',
  'mov-20261211-btc-slips-under-46',
  'mov-20261214-btc-slides-43629-overnight',
  'mov-20261218-btc-rallies-weekend-high-47438',
  'mov-20261223-zcash-zec-pullback-after-anthropic-surge',
  'mov-20261230-near-intents-rally',
  'mov-20261230-fed-minutes-8-9-dec',
  'mov-20261230-btc-after-hours-short-squeeze-51656',
] as const;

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

  it('accepts the 63 complete texts that end with no sentence punctuation', () => {
    assert.equal(NO_FINAL_PUNCTUATION_IDS.length, 63);
    const snapshot = readSnapshot();
    const nowMs = Date.parse(snapshot.captured_at);
    const byId = new Map(snapshot.events.map((event) => [event.id, event]));
    for (const id of NO_FINAL_PUNCTUATION_IDS) {
      const event = byId.get(id);
      assert.ok(event, `missing ${id}`);
      const longText = publicLongText(event, nowMs);
      const happened = happenedFor(event, nowMs);
      assert.equal(happened, longText, `${id} is not the full text`);
      assert.equal(longText.startsWith(happened), true, `${id} is not a prefix`);
      assert.equal(SENTENCE_END.test(happened), false, `${id} unexpectedly ends on punctuation`);
      assert.equal(acceptsHappened(happened, longText), true, `${id} failed the snapshot check`);
    }
  });

  it('accepts the 16 sentences that end on a month date', () => {
    assert.equal(MONTH_DATE_END_IDS.length, 16);
    const snapshot = readSnapshot();
    const nowMs = Date.parse(snapshot.captured_at);
    const byId = new Map(snapshot.events.map((event) => [event.id, event]));
    for (const id of MONTH_DATE_END_IDS) {
      const event = byId.get(id);
      assert.ok(event, `missing ${id}`);
      const longText = publicLongText(event, nowMs);
      const happened = happenedFor(event, nowMs);
      assert.equal(longText.startsWith(happened), true, `${id} is not a prefix`);
      assert.equal(MONTH_DATE_END.test(happened), true, `${id} does not end on a month date`);
      assert.equal(
        happened === longText || longText.startsWith(happened),
        true,
        `${id} is neither the full text nor a prefix`
      );
      assert.equal(
        strictSentenceEnd(happened),
        false,
        `${id} is rejected by a strict rule that disallows a month-date ending`
      );
      assert.equal(acceptsHappened(happened, longText), true, `${id} failed the snapshot check`);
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

function happenedFor(event: PublicStoryEvent, nowMs: number): string {
  const longText = publicLongText(event, nowMs);
  return storyHappened({
    id: event.id,
    title: publicTitle(event, nowMs),
    shortLabel: '',
    summary: longText,
    status: 'unverified',
    timestampMs: Date.parse(event.start_at),
  });
}

/** Prefix of the long text, and either the full text or a sentence ending. */
function acceptsHappened(happened: string, longText: string): boolean {
  return longText.startsWith(happened) && (happened === longText || SENTENCE_END.test(happened));
}

/** A strict ending rejects missing punctuation and a trailing month abbreviation. */
function strictSentenceEnd(happened: string): boolean {
  return SENTENCE_END.test(happened) && !MONTH_DATE_END.test(happened);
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
