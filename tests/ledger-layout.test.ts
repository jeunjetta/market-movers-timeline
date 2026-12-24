import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LEDGER_STACK_MAX_PX, ledgerUsesStackedLayout } from '../src/lib/ledger-layout.js';

describe('ledger layout', () => {
  it('stacks the ledger on a phone and keeps the table from tablet width up', () => {
    assert.equal(LEDGER_STACK_MAX_PX, 639);
    assert.equal(ledgerUsesStackedLayout(375), true);
    assert.equal(ledgerUsesStackedLayout(390), true);
    assert.equal(ledgerUsesStackedLayout(639), true);
    assert.equal(ledgerUsesStackedLayout(640), false);
    assert.equal(ledgerUsesStackedLayout(720), false);
    assert.equal(ledgerUsesStackedLayout(820), false);
    assert.equal(ledgerUsesStackedLayout(1024), false);
    assert.equal(ledgerUsesStackedLayout(Number.NaN), false);
  });
});
