import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chartLineCaption,
  confidenceWords,
  storyFlagPhrase,
  storyLinkedMovers,
  storyReading,
} from '../src/lib/story-reading.js';

const dip = {
  id: 'mov-dip',
  title: 'BTC dips to $42,450, lowest since 5 Dec, as ETF outflows continue',
  shortLabel: '',
  summary:
    'BTC fell from a rebound high of $46,130.48 at 12:30 UTC Tue 15 Dec to $42,450.00 at 18:15 UTC Wed 16 Dec, −7.98%. It was back near $43,700 by the US close.',
  status: 'confirmed' as const,
  timestampMs: Date.UTC(2026, 11, 15, 12, 30),
  priceMoves: [{ id: 'pm-btc', ticker: 'BTC-USD', priceDeltaPct: -7.98, bounceBack: 'yes' as const }],
  latestVerification: {
    conclusion: 'confirmed' as const,
    confidence: 80,
    shortText: 'Bitcoin falls 8% to $42,450, its lowest since 5 Dec',
  },
};

const etf = {
  id: 'mov-etf',
  title: 'US spot BTC ETFs lose $1.15B over six straight outflow sessions, 10–17 Dec',
  shortLabel: '',
  summary: 'US spot BTC ETFs had net outflows on six trading sessions in a row.',
  status: 'confirmed' as const,
  timestampMs: Date.UTC(2026, 11, 10, 22, 0),
  priceMoves: [{ id: 'pm-etf', ticker: 'BTC-USD', priceDeltaPct: -15.84, bounceBack: 'yes' as const }],
  latestVerification: null,
};

describe('storyReading', () => {
  it('leads with one sentence from the long text and does not invent a cause', () => {
    const reading = storyReading({ event: dip, linked: [etf], nowMs: Date.UTC(2026, 11, 22, 17) });
    assert.equal(
      reading.happened,
      'BTC fell from a rebound high of $46,130.48 at 12:30 UTC Tue 15 Dec to $42,450.00 at 18:15 UTC Wed 16 Dec, −7.98%.'
    );
    assert.match(reading.why ?? '', /US spot BTC ETFs lose \$1\.15B/);
    assert.match(reading.why ?? '', /BTC-USD -15\.84%/);
    assert.match(reading.why ?? '', /BTC-USD -7\.98%/);
    assert.equal(reading.why?.includes('bounce'), false);
    assert.match(reading.takeaway ?? '', /Bitcoin falls 8% to \$42,450/);
    assert.match(reading.takeaway ?? '', /Checked and confirmed/);
    assert.match(reading.takeaway ?? '', /fairly sure/);
    assert.equal(reading.takeaway?.includes('80'), false);
  });

  it('keeps the four nearest linked movers in the why line', () => {
    const linked = Array.from({ length: 6 }, (_, index) => ({
      ...etf,
      id: `mov-link-${index}`,
      title: `Earlier mover ${index}`,
      timestampMs: etf.timestampMs + index * 3_600_000,
      priceMoves: [],
    }));
    const reading = storyReading({ event: dip, linked, nowMs: Date.UTC(2026, 11, 22, 17) });
    assert.equal(reading.why?.includes('Earlier mover 0'), false);
    assert.equal(reading.why?.includes('Earlier mover 1'), false);
    assert.match(reading.why ?? '', /Earlier mover 2/);
    assert.match(reading.why ?? '', /Earlier mover 5/);
  });

  it('keeps the smallest group in the why line and drops a repeated check title', () => {
    const chip = { ...etf, id: 'mov-chip', title: 'Chip stock slide' };
    const deal = { ...etf, id: 'mov-deal', title: 'Apple memory deal' };
    const linked = storyLinkedMovers('mov-q1', [chip, deal], [
      { memberIds: ['mov-deal', 'mov-q1'] },
      { memberIds: ['mov-chip', 'mov-deal', 'mov-q1', 'mov-other'] },
    ]);
    assert.deepEqual(
      linked.map((item) => item.id),
      ['mov-deal']
    );
    const reading = storyReading({
      event: {
        ...dip,
        title: 'Micron beats quarterly forecasts, but shares fall 6.22% the next day',
        shortLabel: 'Micron beats quarterly forecasts, but shares fall 6.22% the next day',
        latestVerification: {
          conclusion: 'confirmed',
          confidence: 90,
          shortText: 'Micron beats quarterly forecasts, but shares fall 6.22% the next day',
        },
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(reading.takeaway, 'Checked and confirmed. The check is very sure.');
  });

  it('keeps a sentence that starts with an abbreviation or a clock time', () => {
    const warren = storyReading({
      event: {
        ...dip,
        id: 'mov-20261125-sens-warren-van-hollen',
        title: 'Sens. Warren and Van Hollen urge SEC to scrap \'Regulation Crypto\'',
        shortLabel: '',
        summary:
          "Sens. Warren and Van Hollen lead a push for the SEC to scrap its proposed 'Regulation Crypto' offering rules and tokenized-stock innovation exemption. Meanwhile the CLARITY market-structure bill is seen as unlikely before 2027.",
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(
      warren.happened,
      "Sens. Warren and Van Hollen lead a push for the SEC to scrap its proposed 'Regulation Crypto' offering rules and tokenized-stock innovation exemption."
    );
    assert.notEqual(warren.happened, 'Sens.');

    const lummis = storyReading({
      event: {
        ...dip,
        id: 'mov-20261209-sen-cynthia-lummis-introduce',
        title: 'Sen. Lummis introduces HOLD Act on crypto ETPs and forks',
        shortLabel: '',
        summary:
          'Sen. Cynthia Lummis introduces the HOLD Act (Hard Fork Oversight and Limited Disposition Act): single-asset spot crypto ETPs (exchange-traded products) would have to disclose in advance how they pick a chain in a fork and keep any forked coins for shareholders for 180 days, instead of selling or abandoning them. Prompted by talk of a quantum-resistant Bitcoin upgrade possibly splitting the network. Introduced bill only, not law.',
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(
      lummis.happened,
      'Sen. Cynthia Lummis introduces the HOLD Act (Hard Fork Oversight and Limited Disposition Act): single-asset spot crypto ETPs (exchange-traded products) would have to disclose in advance how they pick a chain in a fork and keep any forked coins for shareholders for 180 days, instead of selling or abandoning them.'
    );
    assert.notEqual(lummis.happened, 'Sen.');

    const cuba = storyReading({
      event: {
        ...dip,
        id: 'mov-20261228-btc-slides-47646-cuba-strike-chip-bill',
        title: 'Bitcoin slides 5% to $47,646 after chip-bill reversal and US strike on Cuba',
        shortLabel: '',
        summary:
          'The bitcoin price fell to a low of $47,646.46 at 2:45 a.m. ET on Monday, surrendering a Christmas Day climb above $50,000, as traders weighed a U.S. strike on Cuba and President Donald Trump\'s decision to let a bill tightening U.S. chip export limits on China become law. The slide started Sunday afternoon, when bitcoin price dropped below $50,000 at 3:43 p.m. ET, and the price fell to near $48,300 by midnight.',
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(
      cuba.happened,
      'The bitcoin price fell to a low of $47,646.46 at 2:45 a.m. ET on Monday, surrendering a Christmas Day climb above $50,000, as traders weighed a U.S. strike on Cuba and President Donald Trump\'s decision to let a bill tightening U.S. chip export limits on China become law.'
    );
    assert.equal(cuba.happened.includes('2:45 a.m. ET'), true);
    assert.equal(cuba.happened.endsWith('a.m.'), false);
  });

  it('does not split titles, initials, decimals, tickers, or month dates', () => {
    const reading = storyReading({
      event: {
        ...dip,
        title: 'Desk note',
        shortLabel: '',
        summary:
          'Rep. Lee and Gov. Chen met Dr. A. Smith of Acme Inc. on Jan. 2 after BTC-USD rose 3.5% vs. the U.K. close, e.g. No. 4. The next session was quiet.',
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(
      reading.happened,
      'Rep. Lee and Gov. Chen met Dr. A. Smith of Acme Inc. on Jan. 2 after BTC-USD rose 3.5% vs. the U.K. close, e.g. No. 4.'
    );
  });

  it('falls back to the short text when the split is only a short fragment', () => {
    const reading = storyReading({
      event: {
        ...dip,
        title: 'Sens. Warren and Van Hollen urge SEC to scrap \'Regulation Crypto\'',
        shortLabel: '',
        summary: 'Hi. Sens. Warren asked the SEC for a longer review of the proposal.',
      },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(reading.happened, 'Sens. Warren and Van Hollen urge SEC to scrap \'Regulation Crypto\'');
  });

  it('uses the short text when there is no longer sentence', () => {
    const reading = storyReading({
      event: { ...dip, summary: '', status: 'unverified', latestVerification: null, priceMoves: [] },
      linked: [],
      nowMs: Date.UTC(2026, 11, 22, 17),
    });
    assert.equal(reading.happened, dip.title);
    assert.equal(reading.why, null);
    assert.equal(reading.takeaway, 'Not checked yet');
  });
});

describe('confidenceWords', () => {
  it('turns the stored check score into words', () => {
    assert.equal(confidenceWords(90), 'very sure');
    assert.equal(confidenceWords(80), 'fairly sure');
    assert.equal(confidenceWords(60), 'somewhat sure');
    assert.equal(confidenceWords(40), 'not very sure');
  });
});

describe('storyFlagPhrase', () => {
  it('keeps a short title and shortens a long one at a word boundary', () => {
    assert.equal(storyFlagPhrase('Desk says the scare passed'), 'Desk says the scare passed');
    const phrase = storyFlagPhrase(dip.title);
    assert.equal(phrase.endsWith('…'), true);
    assert.equal(phrase.length < dip.title.length, true);
    assert.equal(dip.title.startsWith(phrase.slice(0, -1)), true);
  });
});

describe('chartLineCaption', () => {
  it('explains flag lines and the start and end price lines in one caption', () => {
    assert.equal(
      chartLineCaption({ flags: true, windowLines: true }),
      'Dashed lines mark each numbered story. Start and End mark the price at the beginning and end of this event window.'
    );
    assert.equal(chartLineCaption({ flags: false, windowLines: false }), null);
    assert.equal(chartLineCaption({ flags: true, windowLines: false }), 'Dashed lines mark each numbered story.');
    assert.equal(
      chartLineCaption({ flags: false, windowLines: true }),
      'Start and End mark the price at the beginning and end of this event window.'
    );
  });
});
