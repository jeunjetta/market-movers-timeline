import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatEventTime, ledgerCsvTimes } from '../src/lib/graph-analytics.js';
import {
  formatSydneyClock,
  ledgerZoneLabel,
  sydneyCsvHeader,
  sydneyZoneAbbr,
  sydneyZoneLabel,
} from '../src/lib/time-format.js';
import { makeEvent } from './helpers.js';

describe('Australia/Sydney labels', () => {
  it('uses AEST before the October start and AEDT once daylight time begins', () => {
    const before = Date.parse('2026-10-03T15:59:00.000Z');
    const start = Date.parse('2026-10-03T16:00:00.000Z');
    assert.equal(sydneyZoneAbbr(before), 'AEST');
    assert.equal(sydneyZoneAbbr(start), 'AEDT');
    assert.match(formatSydneyClock(before), /AEST$/);
    assert.match(formatSydneyClock(start), /AEDT$/);
    assert.equal(sydneyZoneAbbr(Date.parse('2026-09-01T02:00:00.000Z')), 'AEST');
  });

  it('uses AEDT before the April end and AEST once standard time returns', () => {
    const before = Date.parse('2026-04-04T15:59:00.000Z');
    const end = Date.parse('2026-04-04T16:00:00.000Z');
    assert.equal(sydneyZoneAbbr(before), 'AEDT');
    assert.equal(sydneyZoneAbbr(end), 'AEST');
    assert.match(formatSydneyClock(before), /AEDT$/);
    assert.match(formatSydneyClock(end), /AEST$/);
  });

  it('derives the ledger CSV header from the exported dates', () => {
    const winter = Date.parse('2026-09-01T02:00:00.000Z');
    const summer = Date.parse('2026-12-04T12:00:00.000Z');
    assert.equal(sydneyCsvHeader([winter]), 'Date/time (AEST)');
    assert.equal(sydneyCsvHeader([summer]), 'Date/time (AEDT)');
    assert.equal(sydneyCsvHeader([winter, summer]), 'Date/time (AEDT/AEST)');
    assert.equal(sydneyCsvHeader([]), 'Date/time (Australia/Sydney)');
    assert.equal(sydneyZoneAbbr('not-a-time'), '');
    assert.equal(formatSydneyClock(null), '—');

    const row = makeEvent({
      id: 'sydney',
      date: '2026-09-01',
      title: 'September print',
      timestampMs: winter,
    });
    assert.match(formatEventTime(row, 'AEDT'), /AEST/);
    assert.equal(ledgerCsvTimes(row, 'AEDT', [winter]).selectedHeader, 'Date/time (AEST)');
  });

  it('labels the on-screen ledger with the abbreviation that fits the visible rows', () => {
    const winter = Date.parse('2026-09-01T02:00:00.000Z');
    const summer = Date.parse('2026-12-04T12:00:00.000Z');
    assert.equal(sydneyZoneLabel([winter]), 'AEST');
    assert.equal(sydneyZoneLabel([summer]), 'AEDT');
    assert.equal(sydneyZoneLabel([winter, summer]), 'AEDT/AEST');
    assert.equal(sydneyZoneLabel([]), 'Sydney');
    assert.equal(ledgerZoneLabel('AEDT', [winter]), 'AEST');
    assert.equal(ledgerZoneLabel('AEDT', [summer]), 'AEDT');
    assert.equal(ledgerZoneLabel('ET', [winter]), 'ET');
    assert.equal(ledgerZoneLabel('UTC', [winter]), 'UTC');
  });
});
