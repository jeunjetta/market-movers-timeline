/**
 * Privacy guard tests for #138 and the final #156 spec. Synthetic examples only.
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
  privacyRowId,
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
      { id: 'act-fed', name: 'Federal Reserve', entity_type: 'regulator', credibility: 'high', created_by: '', staging: '', staging_note: '' },
    ],
    movers: [{
      id: 'm-synth-1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Headline',
      long_text: 'Details',
      type: 'announcement',
    }],
  };
}

describe('privacy guard block rules (#138)', () => {
  it('blocks own holdings and position sizes', () => {
    for (const text of [
      'I hold 2 BTC',
      'I bought 0.5 BTC',
      'we sold 2 BTC',
      'own 10 BTC',
      'I have a position in BTC',
      "I'm holding 2 BTC",
      'I am holding 2 BTC',
      "I've bought 0.5 BTC",
      'I have sold 100 shares',
    ]) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block?.rule, 'own-holdings', text);
      assert.match(isPrivacyViolatingContent(text) ?? '', /personal portfolio\/trading data/);
    }
  });

  it('blocks owner-named holdings, stops, trades, and balances', () => {
    const options = { ownerNames: new Set(['riley']) };
    for (const text of [
      "Token unlocks for Riley's coins",
      "Riley's holdings",
      'Riley sold 50 shares after the earnings print',
      'Riley bought 0.5 BTC',
      "Riley's stop at 90k",
      "Riley's cash balance",
      "the owner's portfolio",
    ]) {
      const evaluation = evaluatePrivacyContent(text, options);
      assert.equal(evaluation.block?.rule, 'owner-named-money', text);
    }
    assert.equal(evaluatePrivacyContent("Alex's holdings", options).block, null);
    assert.equal(evaluatePrivacyContent('Riley reviewed the filing', options).block, null);
    assert.equal(evaluatePrivacyContent('Riley (3350) bought 0.5 BTC', options).block?.rule, 'bracketed-id-trade');
    assert.equal(evaluatePrivacyContent('Riley bought 0.5 BTC', options).block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent("Riley's IBKR", options).block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent('IBKR order filled for Riley', options).block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent("Karin's IBKR").block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent("Karin's holdings").block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent("Karin's account").block?.rule, 'owner-named-money');
  });

  it('blocks wallet addresses, emails, and bracketed id trades', () => {
    for (const text of [
      'wallet 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '1BoatSLRHtKNngkdXEeobR76b53LETtpyT',
      '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy',
    ]) {
      assert.equal(evaluatePrivacyContent(text).block?.rule, 'wallet-address', text);
    }
    assert.equal(evaluatePrivacyContent('contact desk@example.com').block?.rule, 'email');
    assert.equal(evaluatePrivacyContent('contact desk＠example.com').block?.rule, 'email');
    assert.equal(evaluatePrivacyContent('(3350) bought 0.5 BTC').block?.rule, 'bracketed-id-trade');
    assert.equal(evaluatePrivacyContent('[3350] sold 2 BTC').block?.rule, 'bracketed-id-trade');
    assert.equal(evaluatePrivacyContent('Tesla (3350) sold 2 BTC').block?.rule, 'bracketed-id-trade');
    assert.equal(
      evaluatePrivacyContent('wallet 0XAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').block?.rule,
      'wallet-address'
    );
    assert.equal(
      evaluatePrivacyContent('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4').block?.rule,
      'wallet-address'
    );
    assert.equal(evaluatePrivacyContent('I\u200bbought 0.5 BTC').block?.rule, 'own-holdings');
    assert.equal(evaluatePrivacyContent('my\u200bIBKR').block?.rule, 'brokerage-account');
    assert.equal(evaluatePrivacyContent('my\u00ad IBKR').block?.rule, 'brokerage-account');
    assert.equal(evaluatePrivacyContent('Karin\u02BCs IBKR').block?.rule, 'owner-named-money');
    assert.equal(evaluatePrivacyContent('Karin\u02BCs holdings').block?.rule, 'owner-named-money');
  });

  it('blocks stop levels', () => {
    for (const text of ['my stop at 90k', 'Set my stop at 45000', 'moved my stop-loss', 'our stop level', 'my IBKR stop-loss order triggered']) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block?.rule, 'stop-levels', text);
    }
    assert.equal(evaluatePrivacyFieldName('stop_loss').block?.rule, 'owner-field');
    assert.equal(evaluatePrivacyFieldName('my_stop_loss').block?.rule, 'owner-field');
  });

  it('blocks brokerage account references', () => {
    for (const text of [
      'IBKR account U0000001',
      'Interactive Brokers account number ACCT-TEST-0001',
      'Coinbase account id ACCT-TEST-0002',
      'brokerage account ACCT-TEST-0003',
      'account id: ACCT-TEST-0004',
      'my IBKR',
      'our Coinbase',
      'my broker position closed',
    ]) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block?.rule, 'brokerage-account', text);
    }
  });

  it('blocks balances', () => {
    for (const text of ['my balance is 1000', 'our cash balance', 'my account balance']) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block?.rule, 'balances', text);
    }
    assert.equal(evaluatePrivacyFieldName('balance').block?.rule, 'owner-field');
    assert.equal(evaluatePrivacyFieldName('coinbase_balance').block?.rule, 'owner-field');
    assert.equal(evaluatePrivacyFieldName('ibkr_account_id').block?.rule, 'owner-field');
    assert.equal(evaluatePrivacyFieldName('owner_holdings').block?.rule, 'owner-field');
    assert.equal(
      evaluatePrivacyFieldName('riley_holdings', { ownerNames: new Set(['riley']) }).block?.rule,
      'owner-field'
    );
    assert.equal(evaluatePrivacyFieldName('balance_sheet').block, null);
    assert.equal(evaluatePrivacyFieldName('holders').block, null);
  });

  it('blocks first-person money phrases', () => {
    for (const text of ['my portfolio', 'my holdings', 'our portfolio', 'my coins', 'my watchlist']) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block?.rule, 'first-person-money', text);
    }
  });
});

describe('privacy guard must-pass cases (#138)', () => {
  it('passes third-person and generic market wording', () => {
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
    ];
    for (const text of notes) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block, null, text);
      assert.equal(evaluation.warnings.length, 0, `${text} warned: ${evaluation.warnings.map((w) => w.rule).join(',')}`);
      assert.equal(isPrivacyViolatingContent(text), null, text);
    }
  });

  it('passes verified rows 23 and 77 from the public sheet', () => {
    const rows = [
      {
        id: 'mov-20261019-jpm-coin-jpmd-deposit',
        short_text: 'JPM Coin deposit token from JPMorgan goes live on Ethereum',
        long_text: 'On Mon 19 Oct, JPMorgan made its JPM Coin deposit token, known as JPMD, available on the Ethereum blockchain, after first launching it on the Base network. A deposit token is a digital version of money held in a bank account, which big clients can use to move funds around the clock.',
      },
      {
        id: 'mov-20261117-glassnode-capitulation-level',
        short_text: 'Glassnode: recent Bitcoin buyers hold firm between $62,000 and $66,000',
        long_text: 'On Tue 17 Nov, the analytics firm Glassnode said the price of Bitcoin was steady in the $62,000 to $66,000 range where recent buyers had bought in. It noted the largest buy orders since August sitting at $60,000 and below, a sign of buyers waiting to step in.',
      },
    ];
    for (const row of rows) {
      for (const text of [row.short_text, row.long_text]) {
        const evaluation = evaluatePrivacyContent(text);
        assert.equal(evaluation.block, null, `${row.id}: ${text}`);
        assert.equal(evaluation.warnings.length, 0, `${row.id} warned`);
      }
      assert.equal(evaluatePrivacyRow(row).block, null, row.id);
    }
  });
});

describe('privacy guard warn path (#138)', () => {
  it('warns on borderline text without blocking', () => {
    const cases: Array<{ text: string; rule: string }> = [
      { text: 'bought 500 BTC', rule: 'bare-trade-quantity' },
      { text: 'stop-loss at 45000', rule: 'generic-stop-loss' },
      { text: 'stop at 90k', rule: 'generic-stop-loss' },
      { text: 'cash balance rose overnight', rule: 'generic-balance' },
      { text: 'IBKR position closed', rule: 'brokerage-money' },
      { text: 'Dave at Tesla sold 2 BTC', rule: 'named-person-trade' },
      { text: 'Dave and Tesla sold 2 BTC', rule: 'named-person-trade' },
      { text: 'DAVE AT TESLA SOLD 2 BTC', rule: 'named-person-trade' },
      { text: 'DAVE SOLD 2 BTC', rule: 'named-person-trade' },
      { text: 'his stop at $41k', rule: 'third-person-stop' },
      { text: 'her stop at $41k', rule: 'third-person-stop' },
      { text: 'their stop at $41k', rule: 'third-person-stop' },
    ];
    for (const { text, rule } of cases) {
      const evaluation = evaluatePrivacyContent(text);
      assert.equal(evaluation.block, null, text);
      assert.equal(evaluation.warnings.some((warning) => warning.rule === rule), true, text);
      assert.equal(isPrivacyViolatingContent(text), null, text);
    }
    assert.equal(evaluatePrivacyFieldName('holdings').block, null);
    assert.equal(evaluatePrivacyFieldName('holdings').warnings[0]?.rule, 'borderline-field');
    assert.equal(isPrivacyViolatingFieldName('holdings'), null);
    assert.match(isPrivacyViolatingFieldName('stop_loss') ?? '', /personal trading data/);
    assert.equal(isPrivacyViolatingHeaders(['id', 'holdings', 'short_text']), null);
    assert.match(isPrivacyViolatingHeaders(['id', 'my_position']) ?? '', /personal trading data/);
    assert.equal(privacyRowId({ id_verifier: 'v-synth' }), 'v-synth');
    assert.equal(privacyRowId({}), 'unknown');
  });

  it('logs row id and matched rule, and the load continues', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      const row = {
        id: 'm-synth-warn',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: 'bought 500 BTC',
        type: 'announcement',
      };
      assert.equal(isPrivacyViolatingRow(row), null);
      assert.equal(evaluatePrivacyRow(row).block, null);
      assert.ok(warnings.some((line) => line.includes('row m-synth-warn') && line.includes('rule bare-trade-quantity')));

      const conn = await openMemoryDb();
      const tabs = baseTabs();
      tabs.movers![0]!.id = 'm-synth-warn';
      tabs.movers![0]!.long_text = 'bought 500 BTC';
      const result = await loadV3Tabs(conn, tabs);
      assert.equal(result.success, true, JSON.stringify(result.errors));
    } finally {
      console.warn = original;
    }
  });

  it('still fails the load on a hard-block row', async () => {
    const conn = await openMemoryDb();
    const tabs = baseTabs();
    tabs.movers![0]!.long_text = 'my portfolio';
    const result = await loadV3Tabs(conn, tabs);
    assert.equal(result.success, false);
    assert.match(result.errors.map((error) => error.message).join('; '), /personal portfolio\/trading data/);
  });
});
