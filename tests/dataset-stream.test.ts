import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connectDatasetStream,
  DATASET_STREAM_EVENTS,
  parseDatasetPayload,
  parseUnchangedNotice,
  type DatasetStreamSource,
} from '../src/lib/dataset-stream.js';
import type { MarketGraphDataset } from '../src/types/market-graph.js';

class FakeSource implements DatasetStreamSource {
  listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  closed = false;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
}

const payload = (updatedAt: string) =>
  JSON.stringify({ version: 16, updatedAt, events: [], prices: [], meta: { eventsSyncedAt: updatedAt } });

describe('dataset stream', () => {
  it('listens for the event names the server emits (init and update), not graph-updated', () => {
    assert.deepEqual([...DATASET_STREAM_EVENTS], ['init', 'update']);
    const source = new FakeSource();
    connectDatasetStream(source, () => undefined);
    assert.deepEqual([...source.listeners.keys()].sort(), ['init', 'update']);
    assert.equal(source.listeners.has('graph-updated'), false);
  });

  it('delivers each pushed dataset so the UI refreshes live, and ignores junk', () => {
    const source = new FakeSource();
    const seen: Array<[string, string]> = [];
    connectDatasetStream(source, (dataset: MarketGraphDataset, name) => seen.push([name, dataset.updatedAt]));
    source.emit('init', payload('2026-12-13T00:00:00.000Z'));
    source.emit('update', payload('2026-12-13T00:05:00.000Z'));
    source.emit('update', 'not json');
    source.emit('update', undefined);
    source.emit('update', JSON.stringify({ events: 'nope' }));
    source.emit('init', JSON.stringify({ unchanged: true, updatedAt: '2026-12-13T00:00:00.000Z' }));
    source.emit('graph-updated', payload('2026-12-13T00:10:00.000Z'));
    assert.deepEqual(seen, [
      ['init', '2026-12-13T00:00:00.000Z'],
      ['update', '2026-12-13T00:05:00.000Z'],
    ]);
  });

  it('closes the source on cleanup', () => {
    const source = new FakeSource();
    const disconnect = connectDatasetStream(source, () => undefined);
    disconnect();
    assert.equal(source.closed, true);
  });

  it('parseDatasetPayload requires events and prices arrays', () => {
    assert.equal(parseDatasetPayload('null'), null);
    assert.equal(parseDatasetPayload(42), null);
    assert.ok(parseDatasetPayload(payload('2026-12-13T00:00:00.000Z')));
  });

  it('parses an unchanged SSE init notice and ignores junk', () => {
    assert.deepEqual(parseUnchangedNotice(JSON.stringify({ unchanged: true, updatedAt: '2026-12-13T00:00:00.000Z' })), {
      unchanged: true,
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    assert.equal(parseUnchangedNotice('not json'), null);
    assert.equal(parseUnchangedNotice(JSON.stringify({ unchanged: false })), null);
    assert.equal(parseUnchangedNotice(12), null);
  });
});
