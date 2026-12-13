import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  validateSheetId,
  containsPrivacyViolation,
  checkRowPrivacy,
  buildSheetCsvUrl,
  fetchV2SheetTabs,
  parseCsvRows,
  parseV2Tabs,
  validateForeignKeys,
  importV2Sheet,
  V2_TAB_NAMES,
  type V2TabName,
} from '../server/v2-sheet-importer.js';
import { DuckDbStore, type DuckDbStoreConfig } from '../server/duckdb-store.js';

const memoryConfig: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const stores: DuckDbStore[] = [];
function track(store: DuckDbStore): DuckDbStore {
  stores.push(store);
  return store;
}
async function memoryStore(): Promise<DuckDbStore> {
  const store = track(new DuckDbStore(memoryConfig, { warn: () => undefined }));
  assert.equal(await store.ready(), true);
  return store;
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
});

describe('validateSheetId', () => {
  it('accepts valid sheet IDs', () => {
    assert.deepEqual(validateSheetId('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'), { ok: true });
    assert.deepEqual(validateSheetId('abc123-_XYZ'), { ok: true });
    assert.deepEqual(validateSheetId('a'.repeat(128)), { ok: true });
  });

  it('rejects empty or missing sheet IDs', () => {
    assert.equal(validateSheetId('').ok, false);
    assert.equal(validateSheetId(null as unknown as string).ok, false);
    assert.equal(validateSheetId(undefined as unknown as string).ok, false);
  });

  it('rejects too short or too long IDs', () => {
    assert.equal(validateSheetId('abc').ok, false);
    assert.equal(validateSheetId('a'.repeat(129)).ok, false);
  });

  it('rejects IDs with invalid characters (SSRF prevention)', () => {
    assert.equal(validateSheetId('abc/def').ok, false);
    assert.equal(validateSheetId('abc?query=1').ok, false);
    assert.equal(validateSheetId('abc%2F').ok, false);
    assert.equal(validateSheetId('../etc/passwd').ok, false);
    assert.equal(validateSheetId('abc\ndef').ok, false);
    assert.equal(validateSheetId('abc def').ok, false);
  });
});

describe('containsPrivacyViolation (#1 guard)', () => {
  it('detects personal holdings and trades', () => {
    assert.equal(containsPrivacyViolation('my holdings in BTC'), true);
    assert.equal(containsPrivacyViolation('my trades last week'), true);
    assert.equal(containsPrivacyViolation('personal positions'), true);
    assert.equal(containsPrivacyViolation('My Portfolio update'), true);
  });

  it('detects stop-loss references', () => {
    assert.equal(containsPrivacyViolation('stop-loss at 25000'), true);
    assert.equal(containsPrivacyViolation('stoploss at 100'), true);
    assert.equal(containsPrivacyViolation('stop loss at 50'), true);
  });

  it('detects specific trade amounts', () => {
    assert.equal(containsPrivacyViolation('bought 0.5 BTC'), true);
    assert.equal(containsPrivacyViolation('sold 100 ETH'), true);
    assert.equal(containsPrivacyViolation('bought 2.5 bitcoin'), true);
  });

  it('detects wallet addresses', () => {
    assert.equal(containsPrivacyViolation('wallet address 0x'), true);
    assert.equal(containsPrivacyViolation('0x742d35Cc6634C0532925a3b844Bc9e7595f29eAc'), true);
    assert.equal(containsPrivacyViolation('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), true);
  });

  it('allows legitimate public content', () => {
    assert.equal(containsPrivacyViolation('Fed raises rates by 25bp'), false);
    assert.equal(containsPrivacyViolation('BTC price dropped 5%'), false);
    assert.equal(containsPrivacyViolation('Market crash on news'), false);
    assert.equal(containsPrivacyViolation('Treasury auction results'), false);
  });
});

describe('checkRowPrivacy', () => {
  it('returns null for clean rows', () => {
    const row = { short_text: 'Fed rate hike', long_text: 'Federal Reserve raises rates' };
    assert.equal(checkRowPrivacy(row, 'movers', 0), null);
  });

  it('returns error for rows with privacy violations', () => {
    const row = { short_text: 'My holdings update', long_text: 'Clean text' };
    const error = checkRowPrivacy(row, 'movers', 0);
    assert.ok(error);
    assert.match(error, /Privacy violation/);
    assert.match(error, /short_text/);
    assert.match(error, /#1/);
  });
});

describe('buildSheetCsvUrl', () => {
  it('builds correct Google Sheets CSV export URL', () => {
    const url = buildSheetCsvUrl('ABC123', 'movers');
    assert.equal(url, 'https://docs.google.com/spreadsheets/d/ABC123/gviz/tq?tqx=out:csv&sheet=movers');
  });

  it('URL-encodes special characters', () => {
    const url = buildSheetCsvUrl('ABC/123', 'tab name');
    assert.match(url, /ABC%2F123/);
    assert.match(url, /tab%20name/);
  });
});

describe('fetchV2SheetTabs', () => {
  it('validates sheet ID before fetching', async () => {
    const result = await fetchV2SheetTabs('bad/id');
    assert.equal(result.ok, false);
    assert.match(result.error, /Invalid sheetId format/);
  });

  it('rejects HTML responses (Google sign-in redirect)', async () => {
    const mockFetch = async () =>
      new Response('<!DOCTYPE html><html>Sign in</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const result = await fetchV2SheetTabs('validSheetId123', { fetchImpl: mockFetch });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTML instead of CSV/);
  });

  it('reports HTTP errors', async () => {
    const mockFetch = async () => new Response('Not found', { status: 404 });
    const result = await fetchV2SheetTabs('validSheetId123', { fetchImpl: mockFetch });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 404/);
  });

  it('handles timeouts gracefully', async () => {
    const mockFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    };
    const result = await fetchV2SheetTabs('validSheetId123', { fetchImpl: mockFetch as typeof fetch, timeoutMs: 50 });
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out/);
  });

  it('succeeds with valid CSV responses for all tabs', async () => {
    const csvContent: Record<string, string> = {
      movers: 'id,start_at\nm1,2026-12-01',
      verified: 'id_mover,id_verifier\nm1,v1',
      price_move: 'id,ticker\npm1,BTC-USD',
      event_groups: 'id,short_text\neg1,Test',
      actors: 'id,name\na1,Actor',
      links: 'id,from_id\nl1,m1',
      sources: 'id,target_id\ns1,m1',
    };
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const tab = new URL(url).searchParams.get('sheet') ?? '';
      return new Response(csvContent[tab] ?? '', {
        status: 200,
        headers: { 'content-type': 'text/csv' },
      });
    };
    const result = await fetchV2SheetTabs('validSheetId123', { fetchImpl: mockFetch as typeof fetch });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.ok(result.tabs.movers.includes('m1'));
      assert.ok(result.tabs.actors.includes('Actor'));
    }
  });
});

describe('parseCsvRows', () => {
  it('parses simple CSV', () => {
    const csv = 'id,name\n1,Alice\n2,Bob';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { id: '1', name: 'Alice' });
    assert.deepEqual(rows[1], { id: '2', name: 'Bob' });
  });

  it('handles quoted fields with commas', () => {
    const csv = 'id,text\n1,"Hello, World"\n2,"A ""quoted"" value"';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.text, 'Hello, World');
    assert.equal(rows[1]!.text, 'A "quoted" value');
  });

  it('handles empty lines', () => {
    const csv = 'id,name\n1,Alice\n\n2,Bob\n';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 2);
  });

  it('handles Windows line endings', () => {
    const csv = 'id,name\r\n1,Alice\r\n2,Bob';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 2);
  });
});

describe('parseV2Tabs', () => {
  it('parses valid movers data', () => {
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,Fed rate hike,Full description,announcement',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;
    const result = parseV2Tabs(tabs);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.movers.length, 1);
      assert.equal(result.data.movers[0]!.id, 'm1');
      assert.equal(result.data.movers[0]!.short_text, 'Fed rate hike');
    }
  });

  it('reports validation errors for missing required fields', () => {
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\n,2026-12-01,text,long,ann',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;
    const result = parseV2Tabs(tabs);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.ok(result.errors.some((e) => e.includes('missing id')));
    }
  });

  it('rejects rows with privacy violations', () => {
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01,my holdings update,personal trades,announcement',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;
    const result = parseV2Tabs(tabs);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes('Privacy violation')));
  });

  it('parses variance shorthand correctly', () => {
    const tabs = {
      movers: 'id,start_at,start_variance,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,5m,Test,Long,announcement',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;
    const result = parseV2Tabs(tabs);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.movers[0]!.start_variance, 300);
    }
  });
});

describe('validateForeignKeys', () => {
  it('passes when all references exist', () => {
    const data = {
      movers: [{ id: 'm1', start_at: new Date(), short_text: 'Test', long_text: '', type: 'x' }],
      verified: [{ id_mover: 'm1', id_verifier: 'v1', verified_by: 'Bot', confidence: 90, conclusion: 'confirmed' as const, short_text: 'OK', long_text: '' }],
      price_move: [],
      event_groups: [],
      actors: [],
      links: [],
      sources: [{ id: 's1', target_id: 'm1', target_type: 'mover' as const, url: 'https://example.com' }],
    };
    const errors = validateForeignKeys(data);
    assert.equal(errors.length, 0);
  });

  it('reports missing mover references in verified', () => {
    const data = {
      movers: [],
      verified: [{ id_mover: 'm1', id_verifier: 'v1', verified_by: 'Bot', confidence: 90, conclusion: 'confirmed' as const, short_text: 'OK', long_text: '' }],
      price_move: [],
      event_groups: [],
      actors: [],
      links: [],
      sources: [],
    };
    const errors = validateForeignKeys(data);
    assert.ok(errors.some((e) => e.includes('id_mover "m1" does not exist')));
  });

  it('reports missing link references', () => {
    const data = {
      movers: [{ id: 'm1', start_at: new Date(), short_text: 'Test', long_text: '', type: 'x' }],
      verified: [],
      price_move: [],
      event_groups: [],
      actors: [],
      links: [{ id: 'l1', from_id: 'm1', from_type: 'mover' as const, to_id: 'm2', to_type: 'mover' as const, type: 'triggered_by' as const }],
      sources: [],
    };
    const errors = validateForeignKeys(data);
    assert.ok(errors.some((e) => e.includes('to_id "m2"')));
  });
});

describe('importV2Sheet', () => {
  it('imports valid data into DuckDB', async () => {
    const store = await memoryStore();
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,Fed rate hike,Full description,announcement',
      verified: 'id_mover,id_verifier,verified_by,confidence,conclusion,short_text,long_text\nm1,v1,Bot,90,confirmed,Verified,Full check',
      price_move: 'id,ticker,start_at\npm1,BTC-USD,2026-12-01T12:00:00Z',
      event_groups: 'id,short_text\neg1,Dec 2026 Cluster',
      actors: 'id,name,entity_type\na1,Federal Reserve,regulator',
      links: 'id,from_id,from_type,to_id,to_type,type\nl1,pm1,price_move,m1,mover,triggered_by',
      sources: 'id,target_id,target_type,url\ns1,m1,mover,https://fed.gov/release',
    } as Record<V2TabName, string>;

    const result = await importV2Sheet(store, { tabs, dryRun: false });
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, false);
    assert.equal(result.counts.movers, 1);
    assert.equal(result.counts.verified, 1);
    assert.equal(result.counts.price_move, 1);
    assert.equal(result.counts.event_groups, 1);
    assert.equal(result.counts.actors, 1);
    assert.equal(result.counts.links, 1);
    assert.equal(result.counts.sources, 1);

    const v2Counts = await store.getV2TableCounts();
    assert.equal(v2Counts.movers, 1);
    assert.equal(v2Counts.verified, 1);
  });

  it('dry run validates without writing', async () => {
    const store = await memoryStore();
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,Test,Desc,ann',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;

    const result = await importV2Sheet(store, { tabs, dryRun: true });
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.equal(result.counts.movers, 1);

    const v2Counts = await store.getV2TableCounts();
    assert.equal(v2Counts.movers, 0);
  });

  it('rejects privacy violations', async () => {
    const store = await memoryStore();
    const tabs = {
      movers: 'id,start_at,short_text,long_text,type\nm1,2026-12-01,my portfolio update,personal trades,ann',
      verified: '',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;

    const result = await importV2Sheet(store, { tabs });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes('Privacy violation')));
  });

  it('rejects FK violations', async () => {
    const store = await memoryStore();
    const tabs = {
      movers: '',
      verified: 'id_mover,id_verifier,verified_by,confidence,conclusion,short_text,long_text\nm999,v1,Bot,90,confirmed,OK,Full',
      price_move: '',
      event_groups: '',
      actors: '',
      links: '',
      sources: '',
    } as Record<V2TabName, string>;

    const result = await importV2Sheet(store, { tabs });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes('does not exist')));
  });

  it('requires sheetId or tabs', async () => {
    const store = await memoryStore();
    const saved = process.env.V2_SHEET_ID;
    delete process.env.V2_SHEET_ID;
    try {
      const result = await importV2Sheet(store, {});
      assert.equal(result.ok, false);
      assert.match(result.errors[0]!, /No sheetId provided/);
    } finally {
      if (saved) process.env.V2_SHEET_ID = saved;
    }
  });

  it('handles disconnected store gracefully', async () => {
    const store = track(new DuckDbStore(memoryConfig, {
      createInstance: async () => { throw new Error('connection refused'); },
      warn: () => undefined,
    }));
    const result = await importV2Sheet(store, { tabs: { movers: '' } as Record<V2TabName, string> });
    assert.equal(result.ok, false);
    assert.match(result.errors[0]!, /not connected/);
  });
});

describe('V2_TAB_NAMES constant', () => {
  it('contains all 7 required tab names', () => {
    assert.deepEqual([...V2_TAB_NAMES], ['movers', 'verified', 'price_move', 'event_groups', 'actors', 'links', 'sources']);
  });
});
