/**
 * Privacy guard tests. Synthetic examples only.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import {
  evaluatePrivacyContent,
  evaluatePrivacyFieldName,
  evaluatePrivacyRow,
  isPrivacyViolatingContent,
  isPrivacyViolatingFieldName,
  isPrivacyViolatingHeaders,
  isPrivacyViolatingRow,
  logPrivacyWarnings,
  privacyRowId,
  publicInstitutionNamesFromActors,
} from '../server/privacy-guard.js';
import { applyV3Schema, loadV3Tabs, type V3TabData } from '../server/v3-sheet-loader.js';

const openDbs: Array<{ instance: DuckDBInstance; conn: DuckDBConnection }> = [];

async function openMemoryDb(): Promise<DuckDBConnection> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  await applyV3Schema(conn);
  openDbs.push({ instance, conn });
  return conn;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    db.conn.closeSync();
    db.instance.closeSync();
  }
});

function baseTabs(): V3TabData {
  return {
    actors: [
      {
        id: 'act-fed',
        name: 'Federal Reserve',
        entity_type: 'regulator',
        credibility: 'high',
        created_by: '',
        staging: '',
        staging_note: '',
      },
    ],
    movers: [
      {
        id: 'm-synth-1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: 'Details',
        type: 'announcement',
      },
    ],
  };
}

describe('privacy guard block rules', () => {
  it('blocks wallet addresses, emails, private keys, seed phrases, cards, and IBANs', () => {
    for (const text of [
      'wallet 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '1BoatSLRHtKNngkdXEeobR76b53LETtpyT',
      '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy',
      'wallet 0XAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4',
    ]) {
      assert.equal(evaluatePrivacyContent(text).block?.rule, 'wallet-address', text);
    }
    assert.equal(evaluatePrivacyContent('contact desk@example.com').block?.rule, 'email');
    assert.equal(evaluatePrivacyContent('contact desk＠example.com').block?.rule, 'email');
    assert.equal(evaluatePrivacyContent('desk\u200b@example.com').block?.rule, 'email');
    assert.equal(evaluatePrivacyContent('desk@exam\u200bple.com').block?.rule, 'email');
    assert.equal(
      evaluatePrivacyContent(
        '-----BEGIN PRIVATE KEY-----\nMIIB synthetic\n-----END PRIVATE KEY-----'
      ).block?.rule,
      'private-key'
    );
    assert.equal(
      evaluatePrivacyContent('wif 5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ').block?.rule,
      'private-key'
    );
    assert.equal(
      evaluatePrivacyContent(
        'private key 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
      ).block?.rule,
      'private-key'
    );
    assert.equal(evaluatePrivacyContent('card 4111111111111111').block?.rule, 'card-number');
    assert.equal(evaluatePrivacyContent('card 4111 1111 1111 1111').block?.rule, 'card-number');
    assert.equal(evaluatePrivacyContent('iban GB82WEST12345698765432').block?.rule, 'iban');
    assert.equal(evaluatePrivacyContent('iban GB82 WEST 1234 5698 7654 32').block?.rule, 'iban');
    assert.equal(evaluatePrivacyContent('iban GB82-WEST-1234-5698-7654-32').block?.rule, 'iban');
    assert.equal(
      evaluatePrivacyContent('see https://example.com/iban GB82WEST12345698765432').block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent('https://example.com/x,GB82WEST12345698765432').block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent('https://example.com/x;GB82WEST12345698765432').block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-glued',
        url: 'https://example.com/x,GB82WEST12345698765432',
      }).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent('https://example.com/GB82WEST12345698765432').block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-path',
        url: 'https://example.com/GB82WEST12345698765432',
      }).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://evil.com/sec.gov/Archives/edgar/GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://evil.com/?u=/sec.gov/Archives/edgar/GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm/GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm.GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/GB82WEST12345698765432.htm'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm?x=GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    assert.equal(
      evaluatePrivacyContent(
        'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm#GB82WEST12345698765432'
      ).block?.rule,
      'iban'
    );
    const seed12 =
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const seed24 = `${'abandon '.repeat(23)}art`;
    assert.equal(evaluatePrivacyContent(seed12).block?.rule, 'seed-phrase');
    assert.equal(evaluatePrivacyContent(seed24).block?.rule, 'seed-phrase');
    assert.equal(evaluatePrivacyContent(`note ${seed12}`).block?.rule, 'seed-phrase');
    assert.equal(
      evaluatePrivacyContent(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon'
      ).block,
      null
    );
    assert.equal(evaluatePrivacyContent('I bought 2 BTC').block?.rule, 'own-holdings');
    assert.equal(evaluatePrivacyContent('I hold 2 BTC').block?.rule, 'own-holdings');
    assert.equal(evaluatePrivacyContent('we sold 2 BTC').block?.rule, 'own-holdings');
    assert.equal(evaluatePrivacyContent('I\u200bbought 0.5 BTC').block?.rule, 'own-holdings');
    assert.equal(evaluatePrivacyContent('my IBKR').block?.rule, 'brokerage-account');
    assert.equal(evaluatePrivacyContent('my Coinbase').block?.rule, 'brokerage-account');
    assert.equal(evaluatePrivacyContent('my portfolio').block?.rule, 'first-person-money');
    assert.equal(evaluatePrivacyContent("Karin's coins").block, null);
    assert.equal(evaluatePrivacyContent("Karin's IBKR account").block, null);
    assert.equal(evaluatePrivacyContent('Karin').block, null);
    assert.match(
      isPrivacyViolatingContent('contact desk@example.com') ?? '',
      /personal portfolio\/trading data/
    );
    assert.equal(evaluatePrivacyFieldName('desk@example.com').block?.rule, 'email');
    assert.match(isPrivacyViolatingFieldName('desk@example.com') ?? '', /personal trading data/);
    assert.match(
      isPrivacyViolatingHeaders(['id', 'desk@example.com']) ?? '',
      /personal trading data/
    );
  });
});

describe('privacy guard must-pass cases', () => {
  it('passes market wording, names, stops, trades, and unlabelled hashes', () => {
    const notes = [
      'portfolio',
      "the fund's portfolio",
      'holders',
      'stop-loss cascade',
      'license a portfolio of obesity drug candidates',
      'license a set of obesity drug candidates',
      'Tesla sold 2 BTC',
      'MicroStrategy bought 500 BTC',
      'Strategy (MSTR) bought 500 BTC',
      'STRATEGY (MSTR) BOUGHT 500 BTC',
      "MicroStrategy's holdings",
      'Coinbase trading volume reaches new highs',
      'Example Insider, Chief Executive, sold 2 BTC according to the filing',
      'Tesla (DAVE) sold 2 BTC',
      "Alex's holdings",
      'her portfolio',
      'their holdings',
      'personal holdings update',
      'The chair clarified her position on rates',
      'our own trade analysis',
      "Karin's holdings",
      "Karin's IBKR",
      "Karin's coins",
      "Karin's IBKR account",
      'Karin',
      'Dave at Tesla sold 2 BTC',
      'DAVE AT TESLA SOLD 2 BTC',
      'his stop at $41k',
      'stop-loss at 45000',
      'bought 500 BTC',
      '(3350) bought 0.5 BTC',
      'txid 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'card 4111111111111112',
      'iban GB82WEST12345698765433',
      'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm',
      'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/sif-20261221.htm',
      'SIF filing https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm',
      'price 108247 BTC',
      'On Tue 17 Nov, the analytics firm Glassnode said the price of Bitcoin was steady in the $62,000 to $66,000 range where recent buyers had bought in.',
    ];
    for (const text of notes) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block, null, text);
      assert.equal(
        evaluation.warnings.length,
        0,
        `${text} warned: ${evaluation.warnings.map((w) => w.rule).join(',')}`
      );
      assert.equal(isPrivacyViolatingContent(text), null, text);
    }
    assert.equal(evaluatePrivacyFieldName('stop_loss').block, null);
    assert.equal(evaluatePrivacyFieldName('holdings').block, null);
    assert.equal(evaluatePrivacyFieldName('holdings').warnings.length, 0);
    assert.equal(isPrivacyViolatingFieldName('holdings'), null);
    assert.equal(isPrivacyViolatingHeaders(['id', 'holdings', 'short_text']), null);
    assert.equal(privacyRowId({ id_verifier: 'v-synth' }), 'v-synth');
    assert.equal(privacyRowId({ id_mover: 'm-synth' }), 'm-synth');
    assert.equal(privacyRowId({ id: '   ' }), 'unknown');
    assert.equal(privacyRowId({}), 'unknown');
    logPrivacyWarnings('m-synth', []);
    const names = publicInstitutionNamesFromActors([
      { name: null, entity_type: 'organisation' },
      { name: 'undefined', entity_type: 'regulator' },
    ]);
    assert.equal(names.size, 0);
  });

  it('passes X, SEC, and FT source URLs whose numeric ids look like card digit runs', () => {
    const urls = [
      'https://x.com/federalreserve/status/1871234567890123457',
      'https://www.sec.gov/Archives/edgar/data/320193/0000320193-24-000001/aapl-20240928.htm',
      'https://markets.ft.com/data/announce/detail?dockey=600-202612010500PR_NEWS_PRUKDSCL_0103-1',
    ];
    for (const url of urls) {
      assert.equal(evaluatePrivacyRow({ id: 'src-url', url }).block, null, url);
      assert.equal(isPrivacyViolatingRow({ id: 'src-url', url }), null, url);
    }
    assert.equal(
      evaluatePrivacyRow({
        id: 'pending-urls',
        source_urls: urls,
      }).block,
      null
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'pending-url-text',
        source_urls: urls.join(' '),
      }).block,
      null
    );
  });

  it('still blocks a card number in a text field and in a URL query value', () => {
    assert.equal(
      evaluatePrivacyRow({
        id: 'm-card',
        long_text: 'card 4111111111111111',
      }).block?.rule,
      'card-number'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-card-query',
        url: 'https://example.com/story?card=4111111111111111',
      }).block?.rule,
      'card-number'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-card-query-encoded',
        url: 'https://example.com/story?card=4111%201111%201111%201111',
      }).block?.rule,
      'card-number'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-card-query-hash',
        url: 'https://example.com/story?note=ok&&card=4111111111111111#section',
      }).block?.rule,
      'card-number'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-card-query-bare',
        url: 'https://example.com/story?4111111111111111',
      }).block?.rule,
      'card-number'
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-zw',
        url: 'https://x.com/federalreserve/status/1871234567890123457\u200b',
      }).block,
      null
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-email',
        url: 'https://example.com/story?author=desk@example.com',
      }).block?.rule,
      'email'
    );
    const tooLong = `https://example.com/${'a'.repeat(100_000)}`;
    assert.equal(evaluatePrivacyRow({ id: 'src-long', url: tooLong }).block?.rule, 'input-bounds');
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-bad-escape',
        url: 'https://example.com/story?card=%E0%A4%A',
      }).block,
      null
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-empty-url',
        url: '',
        title: 'Filing',
      }).block,
      null
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'pending-empty-urls',
        source_urls: ['', 12, 'https://example.com/ok'],
      }).block,
      null
    );
    assert.equal(
      evaluatePrivacyRow({
        id: 'pending-url-number',
        source_urls: 12,
      }).block,
      null
    );
  });

  it('passes an SEC EDGAR filing URL that the IBAN check used to flag', () => {
    const url =
      'https://www.sec.gov/Archives/edgar/data/90168/000162828026080771/ex991jointpressrelease.htm';
    const evaluation = evaluatePrivacyContent(url);
    assert.equal(evaluation.block, null, url);
    assert.equal(isPrivacyViolatingContent(url), null, url);
    assert.equal(
      evaluatePrivacyRow({
        id: 'src-523',
        url,
        title: 'SIFCO Industries Form 8-K exhibit',
        source_type: 'filing',
      }).block,
      null
    );
    assert.equal(evaluatePrivacyContent('iban GB82WEST12345698765432').block?.rule, 'iban');
  });

  it('passes verified rows 23 and 77 from the public sheet', () => {
    const rows = [
      {
        id: 'mov-20261019-jpm-coin-jpmd-deposit',
        short_text: 'JPM Coin deposit token from JPMorgan goes live on Ethereum',
        long_text:
          'On Mon 19 Oct, JPMorgan made its JPM Coin deposit token, known as JPMD, available on the Ethereum blockchain, after first launching it on the Base network. A deposit token is a digital version of money held in a bank account, which big clients can use to move funds around the clock.',
      },
      {
        id: 'mov-20261117-glassnode-capitulation-level',
        short_text: 'Glassnode: recent Bitcoin buyers hold firm between $62,000 and $66,000',
        long_text:
          'On Tue 17 Nov, the analytics firm Glassnode said the price of Bitcoin was steady in the $62,000 to $66,000 range where recent buyers had bought in. It noted the largest buy orders since August sitting at $60,000 and below, a sign of buyers waiting to step in.',
      },
    ];
    for (const row of rows) {
      for (const text of [row.short_text, row.long_text]) {
        const evaluation = evaluatePrivacyContent(text);
        assert.equal(evaluation.block, null, `${row.id}: ${text}`);
        assert.equal(evaluation.warnings.length, 0, `${row.id} warned`);
      }
      assert.equal(evaluatePrivacyRow(row).block, null, row.id);
      assert.equal(isPrivacyViolatingRow(row), null, row.id);
    }
  });
});

describe('privacy guard load path', () => {
  it('still fails the load on a hard-block row', async () => {
    const conn = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.long_text = 'contact desk@example.com';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(
      result.errors.map((error) => error.message).join('; '),
      /personal portfolio\/trading data/
    );
  });

  it('loads a named-person trade headline', async () => {
    const conn = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.long_text = 'Dave at Tesla sold 2 BTC';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, true, JSON.stringify(result.errors));
  });
});
