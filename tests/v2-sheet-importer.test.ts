import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DuckDbStore, type DuckDbStoreConfig } from '../server/duckdb-store.js';
import {
  parseCSV,
  parseMoversTab,
  parseVerifiedTab,
  parsePriceMoveTab,
  parseEventGroupsTab,
  parseActorsTab,
  parseLinksTab,
  parseSourcesTab,
  validateForeignKeys,
  importV2Tabs,
  importV2Sheet,
  fetchV2SheetTabs,
  v2SheetTabUrl,
  publicInstitutionNamesFromActors,
  publicTickersFromActors,
  isPrivacyViolatingContent,
  evaluatePrivacyContent,
  V2_TAB_NAMES,
  V2SheetInputError,
  type V2ImportError,
} from '../server/v2-sheet-importer.js';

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

describe('parseCSV helper', () => {
  it('parses simple CSV with headers', () => {
    const csv = 'id,name,value\n1,Alice,100\n2,Bob,200';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { id: '1', name: 'Alice', value: '100' });
    assert.deepEqual(rows[1], { id: '2', name: 'Bob', value: '200' });
  });

  it('handles quoted fields with commas', () => {
    const csv = 'id,description\n1,"Hello, World"\n2,"A ""quoted"" value"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.description, 'Hello, World');
    assert.equal(rows[1]!.description, 'A "quoted" value');
  });

  it('handles empty lines', () => {
    const csv = 'id,name\n1,Alice\n\n2,Bob\n';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
  });

  it('handles Windows line endings', () => {
    const csv = 'id,name\r\n1,Alice\r\n2,Bob';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
  });

  it('handles trailing commas', () => {
    const csv = 'id,name,extra\n1,Alice,';
    const rows = parseCSV(csv);
    assert.deepEqual(rows[0], { id: '1', name: 'Alice', extra: '' });
  });

  it('handles quoted multi-line cells', () => {
    const csv = 'id,description\n1,"Line one\nLine two\nLine three"\n2,"Simple"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.description, 'Line one\nLine two\nLine three');
    assert.equal(rows[1]!.description, 'Simple');
  });

  it('handles quoted multi-line cells with carriage returns', () => {
    const csv = 'id,text\r\n1,"Multi\r\nline"\r\n2,"Single"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.text, 'Multi\r\nline');
    assert.equal(rows[1]!.text, 'Single');
  });

  it('handles quoted multi-line cells with escaped quotes', () => {
    const csv = 'id,note\n1,"He said ""Hello\nWorld"""\n2,"Done"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.note, 'He said "Hello\nWorld"');
    assert.equal(rows[1]!.note, 'Done');
  });
});

describe('parseMoversTab', () => {
  it('parses valid movers with variance shorthand', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Fed rate hike',
      long_text: 'Federal Reserve raises rates by 25bp',
      type: 'announcement',
      start_variance: '5m',
      end_at: '2026-12-01T11:00:00Z',
      end_variance: '1h',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers.length, 1);
    assert.equal(movers[0]!.id, 'm1');
    assert.equal(movers[0]!.start_variance, 300);
    assert.equal(movers[0]!.end_variance, 3600);
  });

  it('parses variance with sign prefixes', () => {
    const rows = [{
      id: 'm2',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test event',
      long_text: 'Test description',
      type: 'announcement',
      start_variance: '-30s',
      end_variance: '±1d',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers[0]!.start_variance, -30);
    assert.equal(movers[0]!.end_variance, 86400);
  });

  it('parses 0m/0s/0h variance as zero', () => {
    const rows = [{
      id: 'm3',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Exact timestamp event',
      long_text: 'This event has exact timestamps',
      type: 'announcement',
      start_variance: '0m',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers[0]!.start_variance, 0);
  });

  it('rejects short_text exceeding 80 characters', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'A'.repeat(81),
      long_text: 'Description',
      type: 'announcement',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /exceeds 80 characters/);
  });

  it('rejects truncated short_text ending with ellipsis', () => {
    const rows = [
      {
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'This is truncated…',
        long_text: 'Full description',
        type: 'announcement',
      },
      {
        id: 'm2',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Also truncated...',
        long_text: 'Full description',
        type: 'announcement',
      },
    ];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 2);
    assert.ok(errors.every((e) => e.message.includes('truncated')));
  });

  it('rejects end_at before start_at', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T12:00:00Z',
      end_at: '2026-12-01T10:00:00Z',
      short_text: 'Invalid range',
      long_text: 'Description',
      type: 'announcement',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /end_at cannot be before start_at/);
  });

  it('rejects invalid variance format typos', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test event',
      long_text: 'Description',
      type: 'announcement',
      start_variance: '5x',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /Invalid variance format/);
  });

  it('rejects privacy-violating fields', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test',
      long_text: 'Description',
      type: 'announcement',
      stop_loss: '50000',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /personal trading data/);
  });

  it('rejects content-level privacy violations in text fields', () => {
    const privacyViolatingRows = [
      { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'my IBKR stop-loss order triggered', long_text: 'Details', type: 'announcement' },
      { id: 'm2', start_at: '2026-12-01T10:00:00Z', short_text: 'my portfolio update', long_text: 'Details', type: 'announcement' },
      { id: 'm3', start_at: '2026-12-01T10:00:00Z', short_text: 'Test', long_text: 'Set my stop at 45000', type: 'announcement' },
      { id: 'm4', start_at: '2026-12-01T10:00:00Z', short_text: 'Test', long_text: 'I bought 0.5 BTC yesterday', type: 'announcement' },
      { id: 'm5', start_at: '2026-12-01T10:00:00Z', short_text: 'my broker position closed', long_text: 'Details', type: 'announcement' },
    ];

    for (const row of privacyViolatingRows) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab([row], errors);
      assert.equal(movers.length, 0, `Should reject row ${row.id}: ${row.short_text || row.long_text}`);
      assert.equal(errors.length, 1, `Should have exactly one error for row ${row.id}`);
      assert.match(errors[0]!.message, /personal.*trading.*data|personal.*portfolio/i);
    }
  });

  it('allows legitimate public market news through privacy checks', () => {
    const legitimateRows = [
      { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'ETF inflows surge', long_text: 'Institutional Bitcoin ETF sees record inflows', type: 'announcement' },
      { id: 'm2', start_at: '2026-12-01T10:00:00Z', short_text: 'Fed announces rate decision', long_text: 'Federal Reserve maintains rates unchanged', type: 'announcement' },
      { id: 'm3', start_at: '2026-12-01T10:00:00Z', short_text: 'Exchange reports volume', long_text: 'Coinbase trading volume reaches new highs', type: 'announcement' },
      { id: 'm4', start_at: '2026-12-01T10:00:00Z', short_text: 'Mining difficulty adjustment', long_text: 'Network difficulty increased by 3%', type: 'announcement' },
    ];

    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(legitimateRows, errors);
    assert.equal(errors.length, 0, 'Legitimate public market news should pass privacy checks');
    assert.equal(movers.length, 4);
  });

  it('preserves num_views value of 0', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test event',
      long_text: 'Description',
      type: 'announcement',
      num_views: '0',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers.length, 1);
    assert.equal(movers[0]!.num_views, 0);
  });

  it('rejects timestamp without UTC offset', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00',
      short_text: 'Missing timezone',
      long_text: 'Description',
      type: 'announcement',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /strict UTC ISO format/);
  });

  it('accepts timestamp with explicit offset', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00+00:00',
      short_text: 'With offset',
      long_text: 'Description',
      type: 'announcement',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers.length, 1);
  });

  it('rejects invalid potential_impact value', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test event',
      long_text: 'Description',
      type: 'announcement',
      potential_impact: 'massive',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(movers.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /must be one of.*high.*medium.*low.*unknown/);
  });

  it('accepts valid potential_impact values', () => {
    const rows = [
      { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'High impact', long_text: 'D', type: 'announcement', potential_impact: 'high' },
      { id: 'm2', start_at: '2026-12-01T11:00:00Z', short_text: 'Medium impact', long_text: 'D', type: 'announcement', potential_impact: 'medium' },
      { id: 'm3', start_at: '2026-12-01T12:00:00Z', short_text: 'Low impact', long_text: 'D', type: 'announcement', potential_impact: 'low' },
      { id: 'm4', start_at: '2026-12-01T13:00:00Z', short_text: 'Unknown impact', long_text: 'D', type: 'announcement', potential_impact: 'unknown' },
    ];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers.length, 4);
  });
});

describe('parseVerifiedTab', () => {
  it('parses valid verified rows', () => {
    const rows = [{
      id_mover: 'm1',
      id_verifier: 'v1',
      verified_by: 'Analyst',
      confidence: '85',
      conclusion: 'confirmed',
      short_text: 'Verified via official source',
      long_text: 'Detailed verification notes',
    }];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(verified.length, 1);
    assert.equal(verified[0]!.confidence, 85);
    assert.equal(verified[0]!.conclusion, 'confirmed');
  });

  it('rejects confidence out of 0-100 range', () => {
    const rows = [
      { id_mover: 'm1', id_verifier: 'v1', verified_by: 'A', confidence: '101', conclusion: 'confirmed', short_text: 'T', long_text: 'L' },
      { id_mover: 'm2', id_verifier: 'v2', verified_by: 'B', confidence: '-5', conclusion: 'confirmed', short_text: 'T', long_text: 'L' },
    ];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(verified.length, 0);
    assert.equal(errors.length, 2);
    assert.ok(errors.every((e) => e.message.includes('between 0 and 100')));
  });

  it('rejects invalid conclusion enum', () => {
    const rows = [{
      id_mover: 'm1',
      id_verifier: 'v1',
      verified_by: 'Analyst',
      confidence: '50',
      conclusion: 'invalid',
      short_text: 'Test',
      long_text: 'Test',
    }];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(verified.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects blank confidence with an error', () => {
    const rows = [{
      id_mover: 'm1',
      id_verifier: 'v1',
      verified_by: 'Analyst',
      confidence: '',
      conclusion: 'confirmed',
      short_text: 'Test verification',
      long_text: 'Test verification details',
    }];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(verified.length, 0);
    assert.ok(errors.some((e) => e.field === 'confidence' && e.message.includes('required')));
  });

  it('rejects short_text exceeding 120 characters', () => {
    const rows = [{
      id_mover: 'm1',
      id_verifier: 'v1',
      verified_by: 'Analyst',
      confidence: '75',
      conclusion: 'confirmed',
      short_text: 'A'.repeat(121),
      long_text: 'Valid long text',
    }];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(verified.length, 0);
    assert.ok(errors.some((e) => e.field === 'short_text' && e.message.includes('exceeds 120 characters')));
  });

  it('accepts short_text at 120 characters', () => {
    const rows = [{
      id_mover: 'm1',
      id_verifier: 'v1',
      verified_by: 'Analyst',
      confidence: '75',
      conclusion: 'confirmed',
      short_text: 'A'.repeat(120),
      long_text: 'Valid long text',
    }];
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(verified.length, 1);
  });
});

describe('parseActorsTab', () => {
  it('parses valid actors', () => {
    const rows = [{
      id: 'a1',
      name: 'Federal Reserve',
      entity_type: 'regulator',
      credibility: 'high',
    }];
    const errors: V2ImportError[] = [];
    const actors = parseActorsTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(actors.length, 1);
    assert.equal(actors[0]!.entity_type, 'regulator');
    assert.equal(actors[0]!.credibility, 'high');
  });

  it('rejects invalid entity_type', () => {
    const rows = [{ id: 'a1', name: 'Test', entity_type: 'invalid' }];
    const errors: V2ImportError[] = [];
    const actors = parseActorsTab(rows, errors);
    assert.equal(actors.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects invalid credibility', () => {
    const rows = [{ id: 'a1', name: 'Test', entity_type: 'person', credibility: 'very_high' }];
    const errors: V2ImportError[] = [];
    const actors = parseActorsTab(rows, errors);
    assert.equal(actors.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });
});

describe('parseLinksTab', () => {
  it('parses valid links with involves type', () => {
    const rows = [{
      id: 'l1',
      from_id: 'm1',
      from_type: 'mover',
      to_id: 'a1',
      to_type: 'actor',
      type: 'involves',
      skew: 'positive',
      confidence: '75',
    }];
    const errors: V2ImportError[] = [];
    const links = parseLinksTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.type, 'involves');
    assert.equal(links[0]!.skew, 'positive');
    assert.equal(links[0]!.confidence, 75);
  });

  it('rejects invalid from_type/to_type', () => {
    const rows = [{ id: 'l1', from_id: 'm1', from_type: 'invalid', to_id: 'a1', to_type: 'actor', type: 'involves' }];
    const errors: V2ImportError[] = [];
    const links = parseLinksTab(rows, errors);
    assert.equal(links.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects invalid link type', () => {
    const rows = [{ id: 'l1', from_id: 'm1', from_type: 'mover', to_id: 'a1', to_type: 'actor', type: 'invalid_type' }];
    const errors: V2ImportError[] = [];
    const links = parseLinksTab(rows, errors);
    assert.equal(links.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects invalid skew', () => {
    const rows = [{ id: 'l1', from_id: 'm1', from_type: 'mover', to_id: 'a1', to_type: 'actor', type: 'involves', skew: 'invalid' }];
    const errors: V2ImportError[] = [];
    const links = parseLinksTab(rows, errors);
    assert.equal(links.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects confidence out of range', () => {
    const rows = [{ id: 'l1', from_id: 'm1', from_type: 'mover', to_id: 'a1', to_type: 'actor', type: 'involves', confidence: '150' }];
    const errors: V2ImportError[] = [];
    const links = parseLinksTab(rows, errors);
    assert.equal(links.length, 0);
    assert.match(errors[0]!.message, /between 0 and 100/);
  });
});

describe('parseSourcesTab', () => {
  it('parses valid sources', () => {
    const rows = [{
      id: 's1',
      target_id: 'm1',
      target_type: 'mover',
      url: 'https://example.com/article',
      source_type: 'article',
      title: 'Example Article',
    }];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(sources.length, 1);
    assert.equal(sources[0]!.url, 'https://example.com/article');
  });

  it('rejects invalid URL (not http/https)', () => {
    const rows = [{ id: 's1', target_id: 'm1', target_type: 'mover', url: 'ftp://example.com' }];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(sources.length, 0);
    assert.match(errors[0]!.message, /must start with http/);
  });

  it('rejects malformed URL', () => {
    const rows = [{ id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://not a valid url' }];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(sources.length, 0);
    assert.match(errors[0]!.message, /Invalid URL/);
  });

  it('rejects invalid target_type', () => {
    const rows = [{ id: 's1', target_id: 'm1', target_type: 'invalid', url: 'https://example.com' }];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(sources.length, 0);
    assert.match(errors[0]!.message, /must be one of/);
  });

  it('rejects invalid source_type', () => {
    const rows = [{ id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://example.com', source_type: 'podcast' }];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(sources.length, 0);
    assert.match(errors[0]!.message, /must be one of.*article.*tweet.*filing.*video/);
  });

  it('accepts valid source_type values', () => {
    const rows = [
      { id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://example.com/a', source_type: 'article' },
      { id: 's2', target_id: 'm1', target_type: 'mover', url: 'https://example.com/b', source_type: 'tweet' },
      { id: 's3', target_id: 'm1', target_type: 'mover', url: 'https://example.com/c', source_type: 'filing' },
      { id: 's4', target_id: 'm1', target_type: 'mover', url: 'https://example.com/d', source_type: 'video' },
    ];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(sources.length, 4);
  });

  it('accepts data_feed source_type', () => {
    const rows = [
      { id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://api.example.com/feed', source_type: 'data_feed' },
    ];
    const errors: V2ImportError[] = [];
    const sources = parseSourcesTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(sources.length, 1);
    assert.equal(sources[0]!.source_type, 'data_feed');
  });
});

describe('validateForeignKeys', () => {
  it('detects dangling verified.id_mover', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [],
      [{ id_mover: 'm1', id_verifier: 'v1', verified_by: 'A', confidence: 50, conclusion: 'confirmed', short_text: 'T', long_text: 'L' }],
      [], [], [], [], [],
      errors
    );
    assert.ok(errors.some((e) => e.message.includes('non-existent mover')));
  });

  it('detects dangling verified.id_verifier against actors', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [{ id: 'm1', start_at: new Date(), short_text: 'T', long_text: 'L', type: 'announcement' }],
      [{ id_mover: 'm1', id_verifier: 'nonexistent-actor', verified_by: 'A', confidence: 50, conclusion: 'confirmed', short_text: 'T', long_text: 'L' }],
      [], [], [], [], [],
      errors
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /non-existent actor/);
    assert.equal(errors[0]!.field, 'id_verifier');
  });

  it('allows verified.id_verifier when actor exists', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [{ id: 'm1', start_at: new Date(), short_text: 'T', long_text: 'L', type: 'announcement' }],
      [{ id_mover: 'm1', id_verifier: 'a1', verified_by: 'A', confidence: 50, conclusion: 'confirmed', short_text: 'T', long_text: 'L' }],
      [],
      [],
      [{ id: 'a1', name: 'Test Actor', entity_type: 'person' }],
      [], [],
      errors
    );
    assert.equal(errors.length, 0);
  });

  it('detects dangling link from_id/to_id', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [],
      [],
      [],
      [],
      [],
      [{
        id: 'l1',
        from_id: 'm1',
        from_type: 'mover',
        to_id: 'a1',
        to_type: 'actor',
        type: 'involves',
      }],
      [],
      errors
    );
    assert.equal(errors.length, 2);
    assert.ok(errors.some((e) => e.message.includes('non-existent mover')));
    assert.ok(errors.some((e) => e.message.includes('non-existent actor')));
  });

  it('detects dangling sources.target_id', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [],
      [],
      [],
      [],
      [],
      [],
      [{ id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://example.com' }],
      errors
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /non-existent mover/);
  });

  it('allows existing IDs from existingIds parameter', () => {
    const errors: V2ImportError[] = [];
    validateForeignKeys(
      [],
      [{ id_mover: 'm1', id_verifier: 'v1', verified_by: 'A', confidence: 50, conclusion: 'confirmed', short_text: 'T', long_text: 'L' }],
      [], [], [], [], [],
      errors,
      { movers: new Set(['m1']), actors: new Set(['v1']) }
    );
    assert.equal(errors.length, 0);
  });
});

describe('end-to-end importV2Tabs', () => {
  it('imports all 7 tabs successfully', async () => {
    const store = await memoryStore();
    const result = await importV2Tabs(store, {
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Fed rate hike',
        long_text: 'Federal Reserve raises rates',
        type: 'announcement',
        start_variance: '5m',
      }],
      actors: [{
        id: 'a1',
        name: 'Federal Reserve',
        entity_type: 'regulator',
        credibility: 'high',
      }],
      verified: [{
        id_mover: 'm1',
        id_verifier: 'a1',
        verified_by: 'Analyst',
        confidence: '90',
        conclusion: 'confirmed',
        short_text: 'Verified',
        long_text: 'Verification details',
      }],
      price_move: [{
        id: 'pm1',
        ticker: 'BTC-USD',
        start_at: '2026-12-01T10:00:00Z',
        end_at: '2026-12-01T11:00:00Z',
        price_before: '50000',
        price_after: '49000',
        pct_move: '-2.0',
        start_variance: '1h',
      }],
      event_groups: [{
        id: 'g1',
        short_text: 'Dec 2026 Macro Events',
        group_type: 'narrative',
      }],
      links: [
        {
          id: 'l1',
          from_id: 'pm1',
          from_type: 'price_move',
          to_id: 'm1',
          to_type: 'mover',
          type: 'triggered_by',
          confidence: '80',
        },
        {
          id: 'l2',
          from_id: 'm1',
          from_type: 'mover',
          to_id: 'a1',
          to_type: 'actor',
          type: 'involves',
        },
        {
          id: 'l3',
          from_id: 'm1',
          from_type: 'mover',
          to_id: 'g1',
          to_type: 'event_group',
          type: 'member_of',
        },
      ],
      sources: [{
        id: 's1',
        target_id: 'm1',
        target_type: 'mover',
        url: 'https://federalreserve.gov/release',
        source_type: 'article',
      }],
    });

    assert.equal(result.success, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.counts.movers, 1);
    assert.equal(result.counts.actors, 1);
    assert.equal(result.counts.verified, 1);
    assert.equal(result.counts.price_move, 1);
    assert.equal(result.counts.event_groups, 1);
    assert.equal(result.counts.links, 3);
    assert.equal(result.counts.sources, 1);

    assert.equal(await store.getTableCount('movers'), 1);
    assert.equal(await store.getTableCount('actors'), 1);
    assert.equal(await store.getTableCount('verified'), 1);
    assert.equal(await store.getTableCount('price_move'), 1);
    assert.equal(await store.getTableCount('event_groups'), 1);
    assert.equal(await store.getTableCount('links'), 3);
    assert.equal(await store.getTableCount('sources'), 1);
  });

  it('fails import and writes nothing on validation errors', async () => {
    const store = await memoryStore();
    const result = await importV2Tabs(store, {
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Valid mover',
        long_text: 'Description',
        type: 'announcement',
      }],
      verified: [{
        id_mover: 'nonexistent',
        id_verifier: 'v1',
        verified_by: 'Analyst',
        confidence: '50',
        conclusion: 'confirmed',
        short_text: 'Test',
        long_text: 'Test',
      }],
    });

    assert.equal(result.success, false);
    assert.ok(result.errors.length > 0);
    assert.equal(result.counts.movers, 0);
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('rejects privacy-violating headers', async () => {
    const store = await memoryStore();
    const result = await importV2Tabs(store, {
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Test',
        long_text: 'Test',
        type: 'announcement',
        my_position: '1000',
      }],
    });

    assert.equal(result.success, false);
    assert.ok(result.errors.some((e) => e.message.includes('personal trading data')));
  });

  it('reloads verified rows in place when the same data or a new created_at arrives', async () => {
    const store = await memoryStore();
    const base = {
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Public filing',
        long_text: 'A public market event',
        type: 'announcement',
      }],
      actors: [{
        id: 'a1',
        name: 'Desk',
        entity_type: 'organisation',
      }],
    };
    const original = {
      ...base,
      verified: [{
        id_mover: 'm1',
        id_verifier: 'a1',
        created_at: '2026-12-01T12:00:00Z',
        verified_by: 'Desk',
        confidence: '80',
        conclusion: 'confirmed',
        short_text: 'First note',
        long_text: 'Original verification',
      }],
    };
    const first = await importV2Tabs(store, original);
    const second = await importV2Tabs(store, original);
    assert.equal(first.success, true, JSON.stringify(first.errors));
    assert.equal(second.success, true, JSON.stringify(second.errors));
    assert.equal(second.tableCounts, true);
    assert.equal(second.counts.verified, 1);
    assert.equal(await store.getTableCount('verified'), 1);

    const replaced = await importV2Tabs(store, {
      ...base,
      verified: [{
        id_mover: 'm1',
        id_verifier: 'a1',
        created_at: '2026-12-03T15:00:00Z',
        verified_by: 'Desk',
        confidence: '90',
        conclusion: 'confirmed',
        short_text: 'Corrected note',
        long_text: 'Replacement verification',
      }],
    });
    assert.equal(replaced.success, true, JSON.stringify(replaced.errors));
    assert.equal(replaced.counts.verified, 1);
    assert.equal(await store.getTableCount('verified'), 1);
    const latest = await store.getLatestVerifications();
    assert.equal(latest.length, 1);
    assert.equal(latest[0]?.short_text, 'Corrected note');
    assert.equal(latest[0]?.created_at?.toISOString(), '2026-12-03T15:00:00.000Z');
  });

  it('fails the import when verified rows for other movers remain', async () => {
    const store = await memoryStore();
    await store.insertVerified([{
      id_mover: 'm-other',
      id_verifier: 'a1',
      created_at: new Date('2026-12-01T10:00:00Z'),
      verified_by: 'Desk',
      confidence: 50,
      conclusion: 'pending',
      short_text: 'Other mover',
      long_text: 'Left in the table',
    }]);
    const result = await importV2Tabs(store, {
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Public filing',
        long_text: 'A public market event',
        type: 'announcement',
      }],
      actors: [{ id: 'a1', name: 'Desk', entity_type: 'organisation' }],
      verified: [{
        id_mover: 'm1',
        id_verifier: 'a1',
        created_at: '2026-12-02T12:00:00Z',
        verified_by: 'Desk',
        confidence: '70',
        conclusion: 'confirmed',
        short_text: 'Incoming note',
        long_text: 'One incoming row',
      }],
    });
    assert.equal(result.success, false);
    assert.equal(result.tableCounts, true);
    assert.match(result.errors[0]!.message, /verified table has 2 rows; input has 1/);
    assert.equal(result.counts.verified, 2);
    assert.equal(await store.getTableCount('verified'), 2);
  });
});

describe('QUALIFY ROW_NUMBER and WITH RECURSIVE integration', () => {
  it('queries latest verification per mover after import', async () => {
    const store = await memoryStore();
    await importV2Tabs(store, {
      movers: [
        { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Mover 1', long_text: 'D1', type: 'announcement' },
        { id: 'm2', start_at: '2026-12-02T10:00:00Z', short_text: 'Mover 2', long_text: 'D2', type: 'rumor' },
      ],
      actors: [
        { id: 'v1', name: 'Verifier 1', entity_type: 'person' },
        { id: 'v2', name: 'Verifier 2', entity_type: 'person' },
      ],
      verified: [
        { id_mover: 'm1', id_verifier: 'v1', created_at: '2026-12-01T12:00:00Z', verified_by: 'A', confidence: '60', conclusion: 'inconclusive', short_text: 'T1', long_text: 'L1' },
        { id_mover: 'm1', id_verifier: 'v2', created_at: '2026-12-01T14:00:00Z', verified_by: 'B', confidence: '90', conclusion: 'confirmed', short_text: 'T2', long_text: 'L2' },
        { id_mover: 'm2', id_verifier: 'v1', created_at: '2026-12-02T12:00:00Z', verified_by: 'C', confidence: '40', conclusion: 'refuted', short_text: 'T3', long_text: 'L3' },
      ],
    });

    const latest = await store.getLatestVerifications({ conclusions: ['confirmed', 'refuted'] });
    assert.equal(latest.length, 2);

    const m1Latest = latest.find((v) => v.id_mover === 'm1');
    assert.equal(m1Latest?.confidence, 90);
    assert.equal(m1Latest?.conclusion, 'confirmed');

    const m2Latest = latest.find((v) => v.id_mover === 'm2');
    assert.equal(m2Latest?.confidence, 40);
    assert.equal(m2Latest?.conclusion, 'refuted');
  });

  it('traverses causal chain with involves actor links', async () => {
    const store = await memoryStore();
    await importV2Tabs(store, {
      movers: [
        { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Root cause', long_text: 'D1', type: 'announcement' },
        { id: 'm2', start_at: '2026-12-01T11:00:00Z', short_text: 'Intermediate', long_text: 'D2', type: 'rumor' },
        { id: 'm3', start_at: '2026-12-01T12:00:00Z', short_text: 'Effect', long_text: 'D3', type: 'data_release' },
      ],
      price_move: [
        { id: 'pm1', ticker: 'BTC-USD', start_at: '2026-12-01T13:00:00Z', pct_move: '-5.0' },
      ],
      actors: [
        { id: 'a1', name: 'Fed', entity_type: 'regulator' },
      ],
      links: [
        { id: 'l1', from_id: 'pm1', from_type: 'price_move', to_id: 'm3', to_type: 'mover', type: 'triggered_by' },
        { id: 'l2', from_id: 'm3', from_type: 'mover', to_id: 'm2', to_type: 'mover', type: 'in_response_to' },
        { id: 'l3', from_id: 'm2', from_type: 'mover', to_id: 'm1', to_type: 'mover', type: 'triggered_by' },
        { id: 'l4', from_id: 'm1', from_type: 'mover', to_id: 'a1', to_type: 'actor', type: 'involves' },
      ],
    });

    const chain = await store.getCausalChain('pm1', 'price_move', { maxDepth: 5 });
    assert.ok(chain.length >= 3);
    const ids = chain.map((n) => n.id);
    assert.ok(ids.includes('m1'));
    assert.ok(ids.includes('m2'));
    assert.ok(ids.includes('m3'));
  });
});

describe('variance parsing edge cases', () => {
  it('parses weeks (2w)', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Weekly event',
      long_text: 'Description',
      type: 'announcement',
      start_variance: '2w',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers[0]!.start_variance, 1209600);
  });

  it('parses plain integer seconds', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test',
      long_text: 'Description',
      type: 'announcement',
      start_variance: '120',
    }];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(movers[0]!.start_variance, 120);
  });

  it('rejects decimal variance like 1.5h', () => {
    const rows = [{
      id: 'm1',
      start_at: '2026-12-01T10:00:00Z',
      short_text: 'Test',
      long_text: 'Description',
      type: 'announcement',
      start_variance: '1.5h',
    }];
    const errors: V2ImportError[] = [];
    parseMoversTab(rows, errors);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /Invalid variance format/);
  });
});

describe('price_move tab', () => {
  it('parses valid price moves with variance', () => {
    const rows = [{
      id: 'pm1',
      ticker: 'ETH-USD',
      start_at: '2026-12-01T10:00:00Z',
      end_at: '2026-12-01T11:00:00Z',
      start_variance: '5m',
      end_variance: '10m',
      price_before: '3000',
      price_after: '2900',
      pct_move: '-3.33',
    }];
    const errors: V2ImportError[] = [];
    const moves = parsePriceMoveTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(moves.length, 1);
    assert.equal(moves[0]!.start_variance, 300);
    assert.equal(moves[0]!.end_variance, 600);
    assert.equal(moves[0]!.price_before, 3000);
    assert.equal(moves[0]!.price_after, 2900);
  });

  it('rejects end_at before start_at', () => {
    const rows = [{
      id: 'pm1',
      ticker: 'BTC-USD',
      start_at: '2026-12-01T12:00:00Z',
      end_at: '2026-12-01T10:00:00Z',
    }];
    const errors: V2ImportError[] = [];
    const moves = parsePriceMoveTab(rows, errors);
    assert.equal(moves.length, 0);
    assert.match(errors[0]!.message, /end_at cannot be before start_at/);
  });
});

describe('event_groups tab', () => {
  it('parses valid event groups', () => {
    const rows = [{
      id: 'g1',
      short_text: 'Dec 2026 Events',
      long_text: 'Collection of December events',
      group_type: 'narrative',
      start_at: '2026-12-01T00:00:00Z',
      end_at: '2026-12-31T23:59:59Z',
    }];
    const errors: V2ImportError[] = [];
    const groups = parseEventGroupsTab(rows, errors);
    assert.equal(errors.length, 0);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.group_type, 'narrative');
  });
});

describe('importV2Tabs integration with real DuckDbStore', () => {
  it('writes all 7 tables without deadlocking using runInTransaction', async () => {
    const store = await memoryStore();

    const result = await store.runInTransaction(async () => {
      return await importV2Tabs(store, {
        movers: [
          { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Test mover', long_text: 'Test description', type: 'announcement' },
          { id: 'm2', start_at: '2026-12-02T10:00:00Z', short_text: 'Second mover', long_text: 'Another description', type: 'announcement' },
        ],
        verified: [
          { id_mover: 'm1', id_verifier: 'a1', verified_by: 'Analyst', confidence: '90', conclusion: 'confirmed', short_text: 'Verified via source', long_text: 'Details' },
        ],
        price_move: [
          { id: 'pm1', ticker: 'BTC-USD', start_at: '2026-12-01T10:00:00Z' },
        ],
        event_groups: [
          { id: 'g1', short_text: 'December events' },
        ],
        actors: [
          { id: 'a1', name: 'Test Analyst', entity_type: 'person' },
        ],
        links: [
          { id: 'l1', from_id: 'm1', from_type: 'mover', to_id: 'a1', to_type: 'actor', type: 'involves' },
        ],
        sources: [
          { id: 's1', target_id: 'm1', target_type: 'mover', url: 'https://example.com/article' },
        ],
      });
    });

    assert.equal(result.success, true, 'Import should succeed');
    assert.equal(result.counts.movers, 2);
    assert.equal(result.counts.verified, 1);
    assert.equal(result.counts.price_move, 1);
    assert.equal(result.counts.event_groups, 1);
    assert.equal(result.counts.actors, 1);
    assert.equal(result.counts.links, 1);
    assert.equal(result.counts.sources, 1);

    assert.equal(await store.getTableCount('movers'), 2);
    assert.equal(await store.getTableCount('verified'), 1);
    assert.equal(await store.getTableCount('price_move'), 1);
    assert.equal(await store.getTableCount('event_groups'), 1);
    assert.equal(await store.getTableCount('actors'), 1);
    assert.equal(await store.getTableCount('links'), 1);
    assert.equal(await store.getTableCount('sources'), 1);
  });

  it('rolls back all writes on validation error', async () => {
    const store = await memoryStore();

    await store.upsertMovers([{
      id: 'existing-m1',
      start_at: new Date('2026-12-01T10:00:00Z'),
      short_text: 'Existing mover',
      long_text: 'Already in DB',
      type: 'announcement',
    }]);
    assert.equal(await store.getTableCount('movers'), 1);

    const result = await importV2Tabs(store, {
      movers: [
        { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Test mover', long_text: 'Test description', type: 'announcement' },
      ],
      verified: [
        { id_mover: 'nonexistent', id_verifier: 'v1', verified_by: 'A', confidence: '50', conclusion: 'confirmed', short_text: 'T', long_text: 'L' },
      ],
      price_move: [],
      event_groups: [],
      actors: [],
      links: [],
      sources: [],
    });

    assert.equal(result.success, false, 'Import should fail due to FK violation');
    assert.ok(result.errors.some((e) => e.message.includes('non-existent mover')));

    assert.equal(await store.getTableCount('movers'), 1, 'Only existing mover should remain');
  });

  it('imports without transaction wrapper and succeeds', async () => {
    const store = await memoryStore();

    const result = await importV2Tabs(store, {
      movers: [
        { id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Test mover', long_text: 'Test description', type: 'announcement' },
      ],
      verified: [],
      price_move: [],
      event_groups: [],
      actors: [],
      links: [],
      sources: [],
    });

    assert.equal(result.success, true);
    assert.equal(await store.getTableCount('movers'), 1);
  });
});

describe('perceived_impact_pathway and expanded privacy patterns', () => {
  it('parses a trimmed pathway and treats blank as null', () => {
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(
      [
        {
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Rates channel',
          long_text: 'Details',
          type: 'announcement',
          perceived_impact_pathway: '  liquidity via rates  ',
        },
        {
          id: 'm2',
          start_at: '2026-12-01T11:00:00Z',
          short_text: 'No pathway',
          long_text: 'Details',
          type: 'announcement',
          perceived_impact_pathway: '   ',
        },
      ],
      errors
    );
    assert.equal(errors.length, 0);
    assert.equal(movers[0]!.perceived_impact_pathway, 'liquidity via rates');
    assert.equal(movers[1]!.perceived_impact_pathway, null);
  });

  it('rejects first-person coins and watchlists and allows third-person wording (#138)', () => {
    const blocked = [
      'Token unlocks for my coins',
      'Token unlocks for our coins',
      'our watchlist',
      'my coins moved overnight',
      "Token unlocks for Karin's coins",
    ];
    for (const note of blocked) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        errors
      );
      assert.equal(movers.length, 0, note);
      assert.match(errors[0]!.message, /personal portfolio\/trading data/);
    }

    const allowed = [
      "Token unlocks for Alex's coins",
      "Alex's coins moved overnight",
      "Alex's holdings",
      "Alex\u2019s holdings",
      "Alex's portfolio",
      "Alex\u2019s portfolio",
      "Alex's positions",
      "case file lists person's holdings",
      "Alex's watchlist update",
      "review of Alex's stop",
      'Added to the personal watchlist',
      'bot estimate of the gap',
      'internal estimate only',
      'Token unlocks for her coins',
    ];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(
      allowed.map((note, index) => ({
        id: `m${index + 1}`,
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: note,
        type: 'announcement',
      })),
      errors
    );
    assert.equal(errors.length, 0, errors.map((error) => error.message).join('; '));
    assert.equal(movers.length, allowed.length);
  });

  it('still accepts public market wording that is not a personal holding', () => {
    const publicNotes = [
      'Exchange published the quarterly token unlock schedule',
      "MicroStrategy's bitcoin holdings",
      "MicroStrategy's holdings",
      "MicroStrategy\u2019s holdings",
      "Tesla's holdings",
      "BlackRock's positions",
      "BlackRock's BTC portfolio",
      'Token unlocks for SOL this week',
      'Token unlocks for SOL, TAO, SUI this week',
      "Strategy's bitcoin holdings",
      "El Salvador's holdings",
      'The chair clarified her position on rates',
    ];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(
      publicNotes.map((note, index) => ({
        id: `m${index + 1}`,
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Public headline',
        long_text: note,
        type: 'announcement',
      })),
      errors
    );
    assert.equal(errors.length, 0, errors.map((error) => error.message).join('; '));
    assert.equal(movers.length, publicNotes.length);
  });

  it('collects organisation and regulator names and skips people', () => {
    const names = publicInstitutionNamesFromActors([
      { name: 'Acme Corp', entity_type: 'organization' },
      { name: 'Example Authority', entity_type: 'regulator' },
      { name: 'Desk', entity_type: 'organisation' },
      { name: 'Alex', entity_type: 'person' },
    ]);
    assert.equal(names.has('acme corp'), true);
    assert.equal(names.has('example authority'), true);
    assert.equal(names.has('desk'), true);
    assert.equal(names.has('alex'), false);
  });

  it('allows holdings language for an organisation listed on the actors tab', async () => {
    const store = await memoryStore();
    const result = await importV2Tabs(store, {
      actors: [{ id: 'acme', name: 'Acme Corp', entity_type: 'organization' }],
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Treasury headline',
        long_text: "Acme Corp's holdings",
        type: 'announcement',
      }],
    });
    assert.equal(result.success, true, JSON.stringify(result.errors));
    assert.equal(result.counts.movers, 1);
    assert.equal(result.counts.actors, 1);
  });

  it('allows a third-person possessive even when that person is on the actors tab (#138)', async () => {
    const store = await memoryStore();
    const result = await importV2Tabs(store, {
      actors: [{ id: 'alex', name: 'Alex', entity_type: 'person' }],
      movers: [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: "Alex's holdings",
        type: 'announcement',
      }],
    });
    assert.equal(result.success, true, JSON.stringify(result.errors));
    assert.equal(result.counts.movers, 1);
  });

  it('allows corporate and institutional trade-quantity headlines', () => {
    const notes = [
      'Strategy (MSTR) 8-K: bought 500 BTC for about $24.1M',
      'Strategy (MSTR) 8-K \u2026: bought 500 BTC for about $24.1M',
      'BlackRock holding 500000 BTC in IBIT',
      'BlackRock holding 1,200 BTC in IBIT',
      'Tesla sold 1000 BTC in Q2',
      'Tesla sold 10,000 BTC in Q2',
      'Tesla sold 2 BTC',
      'MicroStrategy bought 500 BTC',
      'Yesterday Tesla sold 2 BTC',
      'Tesla (TSLA) sold 2 BTC',
      'MicroStrategy (MSTR) bought 500 BTC',
      'Coinbase (COIN) sold 2 BTC',
      'Tesla also sold 2 BTC',
      "Strategy's 8-K: bought 500 BTC",
      'publicly listed companies have collectively sold 10 BTC',
      'El Salvador bought 500 BTC',
      'Circle bought 1000 BTC',
      "Strategy's MSCI exit took effect at Monday's close; Strategy also bought 1,195 BTC for $71.5M",
      "At Monday's close Strategy bought 1,195 BTC",
      '14 publicly listed companies have collectively sold 108,247 BTC',
      'Listed companies sold 108,247 BTC',
      'Public companies have sold 50 BTC',
      'A publicly listed company sold 10 BTC',
      'Public listed companies had collectively sold 10 BTC',
    ];
    const actors = [
      { id: 'tesla', name: 'Tesla (TSLA)', entity_type: 'organisation', role: 'EV & Robotics (TSLA)', ticker: 'TSLA' },
      { id: 'strategy', name: 'Strategy (MSTR)', entity_type: 'organisation', ticker: 'MSTR' },
      { id: 'mstr', name: 'MicroStrategy', entity_type: 'organisation', ticker: 'MSTR' },
      { id: 'coinbase', name: 'Coinbase', entity_type: 'organisation', ticker: 'COIN' },
    ];
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(
      notes.map((note, index) => ({
        id: `m${index + 1}`,
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Public filing',
        long_text: note,
        type: 'announcement',
      })),
      errors,
      {
        publicInstitutions: publicInstitutionNamesFromActors(actors),
        publicTickers: publicTickersFromActors(actors),
      }
    );
    assert.equal(errors.length, 0, errors.map((error) => `${error.row}: ${error.message}`).join('; '));
    assert.equal(movers.length, notes.length);
  });

  it('allows the verified publicly listed companies sale and still blocks a personal trade', () => {
    const sentence = '14 publicly listed companies have collectively sold 108,247 BTC';
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(
      [{
        id_mover: 'mov-20261110-lookonchain-14-public-compan',
        id_verifier: 'v1',
        verified_by: 'Analyst',
        confidence: '80',
        conclusion: 'confirmed',
        short_text: 'Public companies sold BTC',
        long_text: sentence,
      }],
      errors
    );
    assert.equal(errors.length, 0, errors.map((error) => error.message).join('; '));
    assert.equal(verified.length, 1);
    assert.equal(verified[0]!.long_text, sentence);

    for (const note of ['I sold 2 BTC', 'my stop at 90k']) {
      const blocked: V2ImportError[] = [];
      const rows = parseVerifiedTab(
        [{
          id_mover: 'm1',
          id_verifier: 'v1',
          verified_by: 'Analyst',
          confidence: '80',
          conclusion: 'confirmed',
          short_text: 'Note',
          long_text: note,
        }],
        blocked
      );
      assert.equal(rows.length, 0, note);
      assert.match(blocked[0]!.message, /personal portfolio\/trading data/);
    }
  });

  it('allows a possessive of a named source before a public-company sale (#82)', () => {
    const row43 =
      'Checked 14 Dec 2026 against lookonchain.com. Source: "2026.11.10 18:10:58 According to Lookonchain\'s monitoring, as of the reporting date, 14 publicly listed companies have collectively sold 108,247 BTC since the start of 2026, worth approximately $8.08 billion." Event time: Tue 10 Nov 2026, 1:00am ET.';
    const errors: V2ImportError[] = [];
    const verified = parseVerifiedTab(
      [{
        id_mover: 'mov-20261110-lookonchain-14-public-compan',
        id_verifier: 'v1',
        verified_by: 'Analyst',
        confidence: '90',
        conclusion: 'confirmed',
        short_text: 'Confirmed by lookonchain.com',
        long_text: row43,
      }],
      errors
    );
    assert.equal(errors.length, 0, errors.map((error) => error.message).join('; '));
    assert.equal(verified.length, 1);

    const allowed = [
      'According to Lookonchain\u2019s monitoring, 14 publicly listed companies have collectively sold 108,247 BTC',
      "According to Glassnode's data, listed companies sold 10 BTC",
    ];
    for (const note of allowed) {
      const ok: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Public headline', long_text: note, type: 'announcement' }],
        ok
      );
      assert.equal(ok.length, 0, note);
      assert.equal(movers.length, 1, note);
    }
  });

  it('still blocks first-person text when a source possessive is present (#82, #138)', () => {
    const blocked = [
      "Lookonchain's monitoring shows my portfolio",
      "According to Lookonchain's monitoring, I sold 2 BTC",
    ];
    for (const note of blocked) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Headline', long_text: note, type: 'announcement' }],
        errors
      );
      assert.equal(movers.length, 0, note);
      assert.match(errors[0]!.message, /personal portfolio\/trading data/);
    }

    const allowed = [
      "Alex's report: Strategy bought 500 BTC",
      "Alex's monitoring shows Alex sold 50 shares",
      "Lookonchain's monitoring: Alex's holdings",
      "According to Lookonchain's monitoring, Alex sold 50 shares",
    ];
    for (const note of allowed) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Headline', long_text: note, type: 'announcement' }],
        errors
      );
      assert.equal(errors.length, 0, note);
      assert.equal(movers.length, 1, note);
    }
  });

  it('rejects first-person and own-quantity trade lines (#138)', () => {
    const notes = [
      'I bought 0.5 BTC',
      'I bought 500 BTC after Strategy 8-K',
      'own 10 BTC',
      'own 10,000 BTC',
      'I sold 2 BTC',
      'my stop at 90k',
      'I bought 2 BTC',
      'we sold 2 BTC',
    ];
    for (const note of notes) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        errors
      );
      assert.equal(movers.length, 0, note);
      assert.match(errors[0]!.message, /personal portfolio\/trading data/);
    }
  });

  it('blocks each QC and Metsuke person-institution joiner (#128)', () => {
    // Metsuke examples (`Dave (Tesla) sold`, `Tesla (Dave) sold`, `Dave - Tesla`,
    // `Dave—Tesla`, `Dave alongside Tesla sold`) are asserted with the trade
    // quantity the privacy rule matches: `sold <N> BTC`.
    const notes = [
      'Dave and Tesla sold 2 BTC',
      'Dave & Tesla sold 2 BTC',
      'Dave (Tesla) sold 2 BTC',
      'Tesla (Dave) sold 2 BTC',
      'Dave [Tesla] sold 2 BTC',
      'Dave - Tesla sold 2 BTC',
      'Dave—Tesla sold 2 BTC',
      'Dave – Tesla – sold 2 BTC',
      'Dave alongside Tesla sold 2 BTC',
      'Dave plus Tesla sold 2 BTC',
      'Dave Tesla sold 2 BTC',
      'Dave / Tesla sold 2 BTC',
      'Dave besides Tesla sold 2 BTC',
      'Dave beside Tesla sold 2 BTC',
      'Dave vs Tesla sold 2 BTC',
      'Dave at Tesla sold 2 BTC',
      'Dave from Coinbase bought 1 BTC',
      'an employee at BlackRock sold 2 BTC',
      'my friend at Coinbase bought 1 BTC',
      'dave at tesla sold 2 BTC',
      'Dave, at Tesla, sold 2 BTC',
      'Mr Smith at Tesla sold 2 BTC',
      'Ｄａｖｅ at Tesla sold 2 BTC',
      'Dave\u200b at Tesla sold 2 BTC',
      'Dаve at Tesla sold 2 BTC',
      'Yesterday, Dave at Tesla sold 2 BTC',
      'Breaking: Dave at Tesla sold 2 BTC',
      '"Dave at Tesla sold 2 BTC"',
      'Market note. Dave at Tesla sold 2 BTC',
      'Dave at Tesla sold 2 ETH',
      'Dave at Tesla sold 2 shares',
      'Dave at Tesla sold 2 coins',
      'Dave at Tesla sold 0.5 BTC',
      'Dave at Tesla sold 1,200 BTC',
      'Dave at Tesla (the CFO) sold 2 BTC',
      'Dave at Tesla also sold 2 BTC',
      "Dave at Tesla's sold 2 BTC",
      "Dave's Tesla sold 2 BTC",
      "Tesla's CFO Dave sold 2 BTC",
      'I sold 2 BTC',
      'we sold 2 BTC',
      'my friend sold 2 BTC',
      'our desk sold 2 BTC',
      'Tesla employee Dave sold 2 BTC',
      'Employees of publicly listed companies sold 10 BTC',
      'Employees of publicly listed companies have sold 10 BTC',
      'Employees of publicly listed companies have collectively sold 10 BTC',
      'Staff of listed companies sold 10 BTC',
      'Workers at public companies sold 10 BTC',
    ];
    const firstPerson = new Set(['I sold 2 BTC', 'we sold 2 BTC']);
    const institutional = new Set([
      'an employee at BlackRock sold 2 BTC',
      'Employees of publicly listed companies sold 10 BTC',
      'Employees of publicly listed companies have sold 10 BTC',
      'Employees of publicly listed companies have collectively sold 10 BTC',
      'Staff of listed companies sold 10 BTC',
      'Workers at public companies sold 10 BTC',
      'Tesla (Dave) sold 2 BTC',
      'my friend at Coinbase bought 1 BTC',
      'my friend sold 2 BTC',
      'our desk sold 2 BTC',
    ]);
    for (const note of notes) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        errors
      );
      if (firstPerson.has(note)) {
        assert.equal(movers.length, 0, note);
        assert.match(errors[0]!.message, /personal portfolio\/trading data/);
      } else {
        assert.equal(errors.length, 0, note);
        assert.equal(movers.length, 1, note);
        const evaluation = evaluatePrivacyContent(note);
        if (institutional.has(note)) {
          assert.equal(evaluation.warnings.length, 0, note);
        } else {
          assert.equal(evaluation.block, null, note);
          assert.equal(evaluation.warnings.some((warning) => warning.rule === 'named-person-trade'), true, note);
        }
      }
    }
  });

  it('passes organisation subjects and warns when the subject is a named person (#128, #156)', () => {
    const organisationSubjects = [
      'Tesla (DAVE) sold 2 BTC',
      'Blackrock (DAVE) bought 1 BTC',
      'Coinbase (BOB) sold 2 BTC',
      'Tesla (BOB) sold 2 BTC',
      'Tesla (SAM) sold 2 BTC',
      'Tesla (ANN) sold 2 BTC',
      'Tesla (DJ) sold 2 BTC',
      'Tesla (ELON) sold 2 BTC',
      'Tesla (KARIN) sold 2 BTC',
      'Tesla (D) sold 2 BTC',
      'Tesla (ABCDEFGH) sold 2 BTC',
      'Tesla (Dave) sold 2 BTC',
      'Tesla (dave) sold 2 BTC',
      'Tesla (Dave Smith) sold 2 BTC',
      'Tesla (tsla) sold 2 BTC',
      'Tesla (TSLA) (Dave) sold 2 BTC',
      'Strategy (MSTR) bought 500 BTC',
    ];
    for (const note of organisationSubjects) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        errors
      );
      assert.equal(errors.length, 0, note);
      assert.equal(movers.length, 1, note);
      assert.equal(evaluatePrivacyContent(note).warnings.length, 0, note);
    }

    const namedPerson = 'Dave (TSLA) sold 2 BTC';
    const errors: V2ImportError[] = [];
    const movers = parseMoversTab(
      [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: namedPerson,
        type: 'announcement',
      }],
      errors
    );
    assert.equal(errors.length, 0, namedPerson);
    assert.equal(movers.length, 1, namedPerson);
    assert.equal(
      evaluatePrivacyContent(namedPerson).warnings.some((warning) => warning.rule === 'named-person-trade'),
      true
    );
  });

  it('strips a parenthetical only when the ticker is on an actors-tab institution (#128)', () => {
    const actors = [
      { id: 'tesla', name: 'Tesla (TSLA)', entity_type: 'organisation', role: 'EV & Robotics (TSLA)', ticker: 'TSLA' },
      { id: 'dave', name: 'Dave', entity_type: 'person', ticker: 'DAVE' },
    ];
    const privacy = {
      publicInstitutions: publicInstitutionNamesFromActors(actors),
      publicTickers: publicTickersFromActors(actors),
    };
    assert.equal(privacy.publicTickers.has('TSLA'), true);
    assert.equal(privacy.publicTickers.has('DAVE'), false);
    const extraTickers = publicTickersFromActors([
      { name: 'Coinbase', entity_type: 'organisation', ticker: 'coin', bio: 'Exchange (COIN)', tags: ['spot'] },
      { name: 'Example Authority', entity_type: 'regulator', tags: ['desk (SEC)'] },
      { name: 'Alex', entity_type: 'person', bio: 'Trader (ALEX)', ticker: 'ALEX' },
      { name: 'No Type' },
    ]);
    assert.equal(extraTickers.has('COIN'), true);
    assert.equal(extraTickers.has('SEC'), false);
    assert.equal(extraTickers.has('ALEX'), false);

    const allowed: V2ImportError[] = [];
    const allowedRows = parseMoversTab(
      [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Public filing',
        long_text: 'Tesla (TSLA) sold 2 BTC',
        type: 'announcement',
      }],
      allowed,
      privacy
    );
    assert.equal(allowed.length, 0, allowed.map((error) => error.message).join('; '));
    assert.equal(allowedRows.length, 1);

    for (const note of ['Tesla (DAVE) sold 2 BTC', 'Dave (TSLA) sold 2 BTC', 'Tesla (tsla) sold 2 BTC']) {
      const allowedThird: V2ImportError[] = [];
      const rows = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        allowedThird,
        privacy
      );
      assert.equal(allowedThird.length, 0, note);
      assert.equal(rows.length, 1, note);
    }

    const noActors: V2ImportError[] = [];
    const noActorRows = parseMoversTab(
      [{
        id: 'm1',
        start_at: '2026-12-01T10:00:00Z',
        short_text: 'Headline',
        long_text: 'Tesla (TSLA) sold 2 BTC',
        type: 'announcement',
      }],
      noActors
    );
    assert.equal(noActors.length, 0, noActors.map((error) => error.message).join('; '));
    assert.equal(noActorRows.length, 1);
  });

  it('reads bare actor tickers only and ignores staged, prefixed, or unset tickers', () => {
    const actors = [
      { id: 'coinbase', name: 'Coinbase', entity_type: 'organisation', ticker: 'COIN' },
      { id: 'tesla', name: 'Tesla', entity_type: 'organisation', ticker: 'TSLA' },
      { id: 'berkshire', name: 'Berkshire Hathaway', entity_type: 'organisation', ticker: 'BRK.B' },
      { id: 'listed', name: 'Listed Co', entity_type: 'organisation', 'ticker/exchange': 'NYSE: X' },
      { id: 'prefixed', name: 'Prefixed Co', entity_type: 'organisation', ticker: 'Nasdaq: PFXT' },
      { id: 'davebob', name: 'Dave Desk', entity_type: 'organisation', ticker: 'Dave: BOB' },
      { id: 'dip', name: 'Dip buyers (US)', entity_type: 'organisation', bio: 'US buyers (US)', role: 'Desk (US)', tags: ['US'] },
      { id: 'unset', name: 'Unset Co', entity_type: 'organisation' },
      { id: 'blank', name: 'Blank Co', entity_type: 'organisation', ticker: '' },
      { id: 'staged', name: 'Staged Exchange', entity_type: 'organisation', ticker: 'STGD', staging: 'review' },
      { id: 'deleted', name: 'Deleted Exchange', entity_type: 'organisation', ticker: 'DEL', staging: 'delete' },
      { id: 'dave', name: 'Dave', entity_type: 'person', ticker: 'DAVE' },
    ];
    const tickers = publicTickersFromActors(actors);
    assert.equal(tickers.has('COIN'), true);
    assert.equal(tickers.has('TSLA'), true);
    assert.equal(tickers.has('BRK.B'), true);
    assert.equal(tickers.has('X'), false);
    assert.equal(tickers.has('BOB'), false);
    assert.equal(tickers.has('US'), false);
    assert.equal(tickers.has('STGD'), false);
    assert.equal(tickers.has('DEL'), false);
    assert.equal(tickers.has('DAVE'), false);
    assert.equal(tickers.has('PFXT'), false);
    assert.equal(tickers.has('NASDAQ'), false);
    assert.equal(publicTickersFromActors([{ name: 'Coinbase', entity_type: 'organisation', ticker: null }]).size, 0);

    const privacy = {
      publicInstitutions: publicInstitutionNamesFromActors(actors),
      publicTickers: tickers,
    };
    for (const note of [
      'Coinbase (COIN) sold 2 BTC',
      'Tesla (TSLA) sold',
      'Tesla (TSLA) sold 2 BTC',
      'Berkshire Hathaway (BRK.B) sold 2 BTC',
    ]) {
      const allowed: V2ImportError[] = [];
      const allowedRows = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Public filing',
          long_text: note,
          type: 'announcement',
        }],
        allowed,
        privacy
      );
      assert.equal(allowed.length, 0, `${note}: ${allowed.map((error) => error.message).join('; ')}`);
      assert.equal(allowedRows.length, 1, note);
    }

    for (const note of [
      'Coinbase (BOB) sold 2 BTC',
      'Tesla (DAVE) sold 2 BTC',
      'Dip buyers (US) sold 2 BTC',
      'Unset Co (UNSET) sold 2 BTC',
      'Blank Co (BLNK) sold 2 BTC',
      'Staged Exchange (STGD) sold 2 BTC',
      'Prefixed Co (PFXT) sold 2 BTC',
    ]) {
      const blocked: V2ImportError[] = [];
      const rows = parseMoversTab(
        [{
          id: 'm1',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'Headline',
          long_text: note,
          type: 'announcement',
        }],
        blocked,
        privacy
      );
      assert.equal(blocked.length, 0, note);
      assert.equal(rows.length, 1, note);
    }
  });

  it('allows a joined subject only when every part is a public institution (#128)', () => {
    const allowed = [
      'Tesla and Coinbase sold 2 BTC',
      'BlackRock and Fidelity bought 100 BTC',
      'Fidelity and BlackRock bought 100 BTC',
      'Tesla & Coinbase sold 2 BTC',
    ];
    for (const note of allowed) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Public filing', long_text: note, type: 'announcement' }],
        errors
      );
      assert.equal(errors.length, 0, note);
      assert.equal(movers.length, 1, note);
    }

    for (const note of [
      'Dave and Tesla sold 2 BTC',
      'Dave & Tesla sold 2 BTC',
      'Tesla and Dave sold 2 BTC',
    ]) {
      const errors: V2ImportError[] = [];
      const movers = parseMoversTab(
        [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Headline', long_text: note, type: 'announcement' }],
        errors
      );
      assert.equal(errors.length, 0, note);
      assert.equal(movers.length, 1, note);
      assert.equal(
        evaluatePrivacyContent(note).warnings.some((warning) => warning.rule === 'named-person-trade'),
        true,
        note
      );
    }

    const sources = 'Sources say Tesla sold 2 BTC';
    const sourceErrors: V2ImportError[] = [];
    const sourceMovers = parseMoversTab(
      [{ id: 'm1', start_at: '2026-12-01T10:00:00Z', short_text: 'Headline', long_text: sources, type: 'announcement' }],
      sourceErrors
    );
    assert.equal(sourceErrors.length, 0, sources);
    assert.equal(sourceMovers.length, 1, sources);
    assert.equal(evaluatePrivacyContent(sources).warnings.length, 0, sources);
  });

  it('checks repeated have filler in linear time (#128)', () => {
    const text = `${'have '.repeat(40000)}sold 2 BTC`;
    const started = Date.now();
    const violation = isPrivacyViolatingContent(text);
    const elapsed = Date.now() - started;
    assert.equal(violation !== null, true);
    assert.ok(elapsed < 1000, `privacy guard took ${elapsed} ms`);
  });

  it('checks nested-bracket privacy scans grow linearly (#129)', () => {
    const privacy = {
      publicTickers: new Set(['TSLA']),
    };
    const nested = (count: number) => `${'[]'.repeat(count)} Tesla sold 2 BTC`;
    const repeatedTickers = (count: number) =>
      `Tesla ${'(TSLA) '.repeat(count)}sold 2 BTC`;

    const measure = (text: string) => {
      isPrivacyViolatingContent(text, privacy);
      const started = process.hrtime.bigint();
      isPrivacyViolatingContent(text, privacy);
      return Number(process.hrtime.bigint() - started);
    };

    const nestedSmall = measure(nested(10000));
    const nestedLarge = measure(nested(40000));
    assert.ok(
      nestedLarge < nestedSmall * 8 + 5_000_000,
      `nested brackets grew from ${nestedSmall} ns to ${nestedLarge} ns`
    );

    const tickerSmall = measure(repeatedTickers(2000));
    const tickerLarge = measure(repeatedTickers(8000));
    assert.ok(
      tickerLarge < tickerSmall * 8 + 5_000_000,
      `repeated ticker brackets grew from ${tickerSmall} ns to ${tickerLarge} ns`
    );
  });

  it('fails closed on oversized or too-deep privacy input (#129)', () => {
    const oversized = `${'Tesla sold 2 BTC. '.repeat(8000)}`;
    assert.ok(oversized.length > 100_000);
    assert.match(
      isPrivacyViolatingContent(oversized) ?? '',
      /too long or complex to check/
    );
    assert.doesNotMatch(
      isPrivacyViolatingContent(oversized) ?? '',
      /personal portfolio\/trading data/
    );

    const tooDeep = `${'('.repeat(64)}Tesla${')'.repeat(64)} sold 2 BTC`;
    assert.match(
      isPrivacyViolatingContent(tooDeep) ?? '',
      /too long or complex to check/
    );
    assert.doesNotMatch(
      isPrivacyViolatingContent(tooDeep) ?? '',
      /personal portfolio\/trading data/
    );

    assert.equal(isPrivacyViolatingContent('Tesla sold 2 BTC'), null);
    assert.equal(isPrivacyViolatingContent('Tesla (TSLA) sold 2 BTC', {
      publicTickers: new Set(['TSLA']),
    }), null);
  });

  it('allows an actors-tab organisation, regulator, or named-person trade headline (#138)', async () => {
    const store = await memoryStore();
    const headline = 'Strategy (MSTR) 8-K: bought 500 BTC for about $24.1M';
    const result = await importV2Tabs(store, {
      actors: [
        { id: 'bitmine', name: 'BitMine', entity_type: 'organization' },
        { id: 'authority', name: 'Example Authority', entity_type: 'regulator' },
        { id: 'strategy', name: 'Strategy (MSTR)', entity_type: 'organisation', ticker: 'MSTR' },
        { id: 'alex', name: 'Alex', entity_type: 'person' },
      ],
      movers: [
        {
          id: 'm-bitmine',
          start_at: '2026-12-01T10:00:00Z',
          short_text: 'BitMine ETH buy',
          long_text: 'BitMine bought 10000 ETH',
          type: 'announcement',
        },
        {
          id: 'm-authority',
          start_at: '2026-12-01T11:00:00Z',
          short_text: 'Authority purchase',
          long_text: 'Example Authority bought 1000 BTC',
          type: 'announcement',
        },
        {
          id: 'mov-20261207-strategy-mstr-8-k',
          start_at: '2026-12-07T15:00:00Z',
          short_text: 'Strategy 8-K BTC buy',
          long_text: headline,
          type: 'announcement',
        },
        {
          id: 'm-alex',
          start_at: '2026-12-01T12:00:00Z',
          short_text: 'Personal name',
          long_text: 'Alex sold 50 shares',
          type: 'announcement',
        },
      ],
      sources: [{
        id: 'src-strategy-8k',
        target_id: 'mov-20261207-strategy-mstr-8-k',
        target_type: 'mover',
        url: 'https://example.com/strategy-8k',
        title: headline,
        source_type: 'filing',
      }],
    });
    assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
    assert.equal(result.success, true);
    assert.equal(result.counts.movers, 4);
    assert.equal(evaluatePrivacyContent('Alex sold 50 shares').warnings.some((warning) => warning.rule === 'named-person-trade'), true);
    assert.equal(evaluatePrivacyContent(headline).warnings.length, 0);
  });
});

describe('price_delta, price_delta_pct, and bounce_back', () => {
  it('reads the new columns and falls back to legacy pct_move', () => {
    const errors: V2ImportError[] = [];
    const moves = parsePriceMoveTab(
      [
        {
          id: 'pm1',
          ticker: 'BTC-USD',
          start_at: '2026-12-01T10:00:00Z',
          price_delta: '-1000',
          price_delta_pct: '-2.5',
          pct_move: '99',
          bounce_back: 'Yes',
        },
        {
          id: 'pm2',
          ticker: 'ETH-USD',
          start_at: '2026-12-01T11:00:00Z',
          pct_move: '-3.33',
          bounce_back: '',
        },
      ],
      errors
    );
    assert.equal(errors.length, 0);
    assert.equal(moves[0]!.price_delta, -1000);
    assert.equal(moves[0]!.price_delta_pct, -2.5);
    assert.equal(moves[0]!.bounce_back, 'yes');
    assert.equal(moves[1]!.price_delta, null);
    assert.equal(moves[1]!.price_delta_pct, -3.33);
    assert.equal(moves[1]!.bounce_back, null);
  });

  it('rejects bounce_back outside no, yes, and partial', () => {
    const errors: V2ImportError[] = [];
    const moves = parsePriceMoveTab(
      [{
        id: 'pm1',
        ticker: 'BTC-USD',
        start_at: '2026-12-01T10:00:00Z',
        bounce_back: 'maybe',
      }],
      errors
    );
    assert.equal(moves.length, 0);
    assert.match(errors[0]!.message, /bounce_back/);
    assert.match(errors[0]!.message, /no, yes, partial/);
  });

  it('accepts partial bounce_back', () => {
    const errors: V2ImportError[] = [];
    const moves = parsePriceMoveTab(
      [{
        id: 'pm1',
        ticker: 'BTC-USD',
        start_at: '2026-12-01T10:00:00Z',
        bounce_back: 'partial',
        price_delta_pct: '0',
      }],
      errors
    );
    assert.equal(errors.length, 0);
    assert.equal(moves[0]!.bounce_back, 'partial');
    assert.equal(moves[0]!.price_delta_pct, 0);
  });
});

describe('fetchV2SheetTabs and importV2Sheet dryRun', () => {
  const sheetId = 'abcdefghij';

  function fakeFetch(
    handler: (url: string) => {
      ok: boolean;
      status: number;
      url?: string;
      headers?: { get(name: string): string | null };
      text: () => Promise<string>;
    }
  ): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return handler(url) as unknown as Response;
    }) as typeof fetch;
  }

  it('rejects sheet ids that could redirect the fetch', async () => {
    let calls = 0;
    const fetchImpl = fakeFetch(() => {
      calls += 1;
      return { ok: true, status: 200, text: async () => 'id\n' };
    });
    await assert.rejects(fetchV2SheetTabs('../etc/passwd', fetchImpl), V2SheetInputError);
    await assert.rejects(fetchV2SheetTabs('short', fetchImpl), V2SheetInputError);
    await assert.rejects(fetchV2SheetTabs('has space!!', fetchImpl), V2SheetInputError);
    await assert.rejects(fetchV2SheetTabs('a'.repeat(129), fetchImpl), V2SheetInputError);
    assert.equal(calls, 0);
  });

  it('fetches all seven tabs from docs.google.com', async () => {
    const calls: string[] = [];
    const fetchImpl = fakeFetch((url) => {
      calls.push(url);
      const tab = new URL(url).searchParams.get('sheet');
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'text/csv' },
        text: async () => `id\n${tab}-row\n`,
      };
    });
    const tabs = await fetchV2SheetTabs(sheetId, fetchImpl);
    assert.deepEqual(calls, V2_TAB_NAMES.map((tab) => v2SheetTabUrl(sheetId, tab)));
    assert.equal(tabs.movers.includes('movers-row'), true);
    assert.equal(tabs.sources.includes('sources-row'), true);
  });

  it('rejects non-200, HTML sign-in, off-site redirects, and network errors', async () => {
    await assert.rejects(
      fetchV2SheetTabs(sheetId, fakeFetch(() => ({ ok: false, status: 403, text: async () => 'no' }))),
      /HTTP 403/
    );
    await assert.rejects(
      fetchV2SheetTabs(
        sheetId,
        fakeFetch(() => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          text: async () => '<html>sign in</html>',
        }))
      ),
      /HTML sign-in page.*separate spreadsheet that holds only the public v2 tabs/s
    );
    await assert.rejects(
      fetchV2SheetTabs(
        sheetId,
        fakeFetch(() => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/plain' },
          text: async () => '<!DOCTYPE html><html>accounts.google.com</html>',
        }))
      ),
      /HTML sign-in/
    );
    await assert.rejects(
      fetchV2SheetTabs(
        sheetId,
        fakeFetch(() => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/plain' },
          text: async () => 'preface <html>please sign in</html>',
        }))
      ),
      /HTML sign-in/
    );
    await assert.rejects(
      fetchV2SheetTabs(
        sheetId,
        fakeFetch(() => ({
          ok: true,
          status: 200,
          url: 'https://accounts.google.com/ServiceLogin',
          headers: { get: () => 'text/html' },
          text: async () => '<html>sign in</html>',
        }))
      ),
      /redirected away/
    );
    await assert.rejects(
      fetchV2SheetTabs(sheetId, fakeFetch(() => {
        throw new Error('socket hang up');
      })),
      /socket hang up/
    );
  });

  it('accepts a plain-text body that merely mentions html without a sign-in page', async () => {
    const tabs = await fetchV2SheetTabs(
      sheetId,
      fakeFetch(() => ({
        ok: true,
        status: 200,
        url: 'https://docs.google.com/spreadsheets/d/abcdefghij/gviz/tq',
        headers: { get: () => 'text/plain' },
        text: async () => 'id,note\nm1,see <html> fragment in a quote\n',
      }))
    );
    assert.equal(tabs.movers.includes('fragment'), true);
  });

  it('dry-run parses and validates without writing', async () => {
    const store = await memoryStore();
    const csv = [
      'id,start_at,short_text,long_text,type,perceived_impact_pathway',
      'm1,2026-12-01T10:00:00Z,Headline,Public details,announcement,rates channel',
    ].join('\n');
    const dry = await importV2Sheet(store, { tabs: { movers: csv }, dryRun: true });
    assert.equal(dry.success, true);
    assert.equal(dry.counts.movers, 1);
    assert.equal(await store.getTableCount('movers'), 0);

    const written = await importV2Sheet(store, { tabs: { movers: csv }, dryRun: false });
    assert.equal(written.success, true);
    assert.equal(await store.getTableCount('movers'), 1);
    const rows = await store.getMovers(10);
    assert.equal(rows[0]!.perceived_impact_pathway, 'rates channel');
  });

  it('fetches a sheet during dry-run and still does not write', async () => {
    const store = await memoryStore();
    const fetchImpl = fakeFetch((url) => {
      const tab = new URL(url).searchParams.get('sheet');
      const csv = tab === 'movers'
        ? 'id,start_at,short_text,long_text,type\nm1,2026-12-01T10:00:00Z,Headline,Details,announcement\n'
        : 'id\n';
      return { ok: true, status: 200, url, headers: { get: () => 'text/csv' }, text: async () => csv };
    });
    const dry = await importV2Sheet(store, { sheetId, dryRun: true, fetchImpl });
    assert.equal(dry.success, true);
    assert.equal(dry.counts.movers, 1);
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('rejects a sheet row with personal holdings before any write', async () => {
    const store = await memoryStore();
    const csv = [
      'id,start_at,short_text,long_text,type',
      'm1,2026-12-01T10:00:00Z,Headline,my portfolio update,announcement',
    ].join('\n');
    const result = await importV2Sheet(store, { tabs: { movers: csv } });
    assert.equal(result.success, false);
    assert.match(result.errors[0]!.message, /personal portfolio\/trading data/);
    assert.equal(await store.getTableCount('movers'), 0);
  });

  it('requires sheetId or tabs', async () => {
    const store = await memoryStore();
    await assert.rejects(importV2Sheet(store, {}), /Provide sheetId or tabs/);
  });
});
