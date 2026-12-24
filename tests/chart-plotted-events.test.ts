import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { plottedChartEvents } from '../src/lib/chart-plotted-events.js';

const windowEvents = [
  { id: 'cpi', title: 'US September CPI print' },
  { id: 'oracle', title: 'Oracle license guidance' },
  { id: 'nsa', title: 'NSA statement' },
];
const matches = [{ id: 'oracle', title: 'Oracle license guidance' }];
const causes = [{ id: 'cause', title: 'Earlier driver' }];

describe('plottedChartEvents', () => {
  it('keeps the windowed chart set when search is empty', () => {
    const plotted = plottedChartEvents('  ', windowEvents, matches, causes);
    assert.deepEqual(
      plotted.map((event) => event.id),
      ['cpi', 'oracle', 'nsa', 'cause']
    );
  });

  it('plots search matches and linked causes, not unrelated window events', () => {
    const plotted = plottedChartEvents('Oracle', windowEvents, matches, causes);
    assert.deepEqual(
      plotted.map((event) => event.id),
      ['oracle', 'cause']
    );
    assert.equal(
      plotted.some((event) => event.id === 'cpi'),
      false
    );
  });

  it('returns no markers when a search matches nothing', () => {
    assert.deepEqual(plottedChartEvents('zzzz-no-match', windowEvents, [], []), []);
  });
});
