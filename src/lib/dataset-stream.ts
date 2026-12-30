import type { MarketGraphDataset } from '../types/market-graph.js';

/**
 * Events `GET /api/market/stream` emits: `init` once on connect (also after every
 * automatic reconnect) and `update` on every dataset change. The client must listen
 * for exactly these names; a listener on any other name never fires.
 */
export const DATASET_STREAM_EVENTS = ['init', 'update'] as const;

/** The slice of the browser EventSource API the stream helper needs. */
export interface DatasetStreamSource {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export interface UnchangedDatasetNotice {
  unchanged: true;
  updatedAt: string;
}

export function parseUnchangedNotice(data: unknown): UnchangedDatasetNotice | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed = JSON.parse(data) as Partial<UnchangedDatasetNotice> | null;
    if (parsed && parsed.unchanged === true && typeof parsed.updatedAt === 'string') {
      return { unchanged: true, updatedAt: parsed.updatedAt };
    }
  } catch {
    // Ignore malformed payloads; the next event or reconnect will refresh
  }
  return null;
}

/** Parse one SSE data payload into a dataset, or null if it is not a usable dataset. */
export function parseDatasetPayload(data: unknown): MarketGraphDataset | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed = JSON.parse(data) as Partial<MarketGraphDataset> | null;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.events) && Array.isArray(parsed.prices)) {
      return parsed as MarketGraphDataset;
    }
  } catch {
    // Ignore malformed payloads; the next event or reconnect will refresh
  }
  return null;
}

/**
 * Subscribe to live dataset pushes. `onDataset` receives every valid `init` and
 * `update` payload; returns a cleanup that closes the stream.
 */
export function connectDatasetStream(
  source: DatasetStreamSource,
  onDataset: (dataset: MarketGraphDataset, eventName: (typeof DATASET_STREAM_EVENTS)[number]) => void
): () => void {
  for (const eventName of DATASET_STREAM_EVENTS) {
    source.addEventListener(eventName, (event) => {
      if (parseUnchangedNotice(event.data)) return;
      const dataset = parseDatasetPayload(event.data);
      if (dataset) onDataset(dataset, eventName);
    });
  }
  return () => source.close();
}
