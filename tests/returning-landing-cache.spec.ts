/**
 * Returning visitors paint the cached graph first. Opening `/` must still
 * land on the server's current latest past event, not the cached landing row.
 */

import { expect, test, type Page } from './e2e-test';
import { DATASET_CACHE_KEY } from '../src/lib/dataset-cache';

interface GraphEvent {
  id: string;
}

interface GraphEdge {
  source: string;
  target: string;
}

interface MarketGraph {
  updatedAt: string;
  events: GraphEvent[];
  edges: GraphEdge[];
  prices: unknown[];
}

function edgeTouches(edge: GraphEdge, eventId: string): boolean {
  return edge.source === eventId || edge.target === eventId;
}

/** Hold graph responses so the cached landing row paints before revalidation. */
async function delayGraphResponses(page: Page): Promise<void> {
  await page.route('**/api/market/graph**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
}

test('cached graph with an older landing event still opens / on the newer past event', async ({
  page,
  request,
}) => {
  const response = await request.get('/api/market/graph');
  expect(response.ok()).toBeTruthy();
  const graph = (await response.json()) as MarketGraph;
  expect(graph.events.some((event) => event.id === 'm-now-quiet')).toBeTruthy();
  expect(graph.events.some((event) => event.id === 'm-now')).toBeTruthy();

  const staleEvents = graph.events.filter((event) => event.id !== 'm-now-quiet');
  const stale = {
    ...graph,
    events: staleEvents,
    edges: graph.edges.filter((edge) => !edgeTouches(edge, 'm-now-quiet')),
  };

  await page.addInitScript(
    ({ key, record }) => {
      localStorage.setItem(key, JSON.stringify(record));
    },
    {
      key: DATASET_CACHE_KEY,
      record: {
        etag: '"stale-returning-visitor"',
        updatedAt: stale.updatedAt,
        dataset: stale,
      },
    }
  );
  await delayGraphResponses(page);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]event=m-now-quiet(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Latest session print/ })).toHaveCount(0);
});

test('a deep link still wins over a newer past event after a stale cache paints', async ({
  page,
  request,
}) => {
  const response = await request.get('/api/market/graph');
  expect(response.ok()).toBeTruthy();
  const graph = (await response.json()) as MarketGraph;
  const staleEvents = graph.events.filter((event) => event.id !== 'm-now-quiet');
  const stale = {
    ...graph,
    events: staleEvents,
    edges: graph.edges.filter((edge) => !edgeTouches(edge, 'm-now-quiet')),
  };

  await page.addInitScript(
    ({ key, record }) => {
      localStorage.setItem(key, JSON.stringify(record));
    },
    {
      key: DATASET_CACHE_KEY,
      record: {
        etag: '"stale-returning-visitor"',
        updatedAt: stale.updatedAt,
        dataset: stale,
      },
    }
  );
  await delayGraphResponses(page);

  await page.goto('/?event=m-now');
  await expect(page.getByRole('heading', { level: 2, name: /Latest session print/ })).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate((key) => {
        const raw = localStorage.getItem(key);
        if (!raw) return false;
        const parsed = JSON.parse(raw) as { dataset?: { events?: Array<{ id: string }> } };
        return Boolean(parsed.dataset?.events?.some((event) => event.id === 'm-now-quiet'));
      }, DATASET_CACHE_KEY)
    )
    .toBeTruthy();
  await expect(page).toHaveURL(/[?&]event=m-now(?:&|$)/);
  await expect(page.getByRole('heading', { level: 2, name: /Latest session print/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /Quiet ETF outflow print/ })).toHaveCount(0);
});
