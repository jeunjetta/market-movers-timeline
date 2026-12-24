import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { causeIdIfSelectedIsEffect, ledUpToEvents } from '../src/lib/chart-led-up-to.js';
import type { EventGroupMembership, MarketGraphEdge } from '../src/types/market-graph.js';

const events = [
  { id: 'mov-etf', timestampMs: Date.parse('2026-12-10T22:00:00Z') },
  { id: 'mov-umbrella', timestampMs: Date.parse('2026-12-13T05:00:00Z') },
  { id: 'mov-dip', timestampMs: Date.parse('2026-12-15T12:30:00Z') },
  { id: 'mov-later', timestampMs: Date.parse('2026-12-17T18:15:00Z') },
];

const groups: EventGroupMembership[] = [
  {
    id: 'grp-slide',
    shortText: 'December BTC slide',
    memberIds: ['mov-umbrella', 'mov-etf', 'mov-dip', 'mov-later'],
  },
];

function edge(
  id: string,
  source: string,
  target: string,
  type: MarketGraphEdge['type']
): MarketGraphEdge {
  return { id, source, target, type, label: type, strength: 2 };
}

describe('ledUpToEvents', () => {
  it('lists earlier contributes_to causes and skips later effects', () => {
    const edges = [
      edge('e1', 'mov-etf', 'mov-dip', 'contributes_to'),
      edge('e2', 'mov-dip', 'mov-later', 'contributes_to'),
    ];
    assert.deepEqual(
      ledUpToEvents('mov-dip', events, edges, []).map((event) => event.id),
      ['mov-etf']
    );
    assert.equal(
      causeIdIfSelectedIsEffect(edges[0]!, 'mov-dip', events[2]!.timestampMs, events[0]!.timestampMs),
      'mov-etf'
    );
  });

  it('treats either stored direction as a cause when the other event is earlier', () => {
    const reversed = [edge('e-rev', 'mov-dip', 'mov-etf', 'triggered_by')];
    assert.deepEqual(
      ledUpToEvents('mov-dip', events, reversed, []).map((event) => event.id),
      ['mov-etf']
    );
  });

  it('shows earlier event-group members for the 16 Dec dip and its umbrella', () => {
    assert.deepEqual(
      ledUpToEvents('mov-dip', events, [], groups).map((event) => event.id),
      ['mov-etf', 'mov-umbrella']
    );
    assert.deepEqual(
      ledUpToEvents('mov-umbrella', events, [], groups).map((event) => event.id),
      ['mov-etf']
    );
  });

  it('omits a cause whose other end is not in the live event list', () => {
    const edges = [edge('e-gone', 'mov-missing', 'mov-dip', 'contributes_to')];
    assert.deepEqual(ledUpToEvents('mov-dip', events, edges, []), []);
  });
});
