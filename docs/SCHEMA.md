# Market Movers Timeline — DuckDB / MotherDuck Schema

Production-ready DDL for the Market Movers Timeline persistence layer. The schema is designed for MotherDuck Cloud (`md:market-movers-db`) with full compatibility for local DuckDB (`:memory:` or file-backed via `DUCKDB_PATH`).

---

## Table Definitions

### `price_bars` (Implemented)

Closed OHLC price bars from Coinbase Exchange, Yahoo Finance, or FRED. This table is already implemented in `server/duckdb-store.ts`.

```sql
CREATE TABLE IF NOT EXISTS price_bars (
  ticker        VARCHAR NOT NULL,
  "interval"    VARCHAR NOT NULL,       -- '1h', '6h', '1d', etc.
  ts_ms         BIGINT NOT NULL,        -- Bar open timestamp (Unix ms)
  close         DOUBLE NOT NULL,
  source        VARCHAR NOT NULL,       -- 'coinbase', 'yahoo', 'fred', 'sheet'
  fetched_at    BIGINT NOT NULL,        -- When the bar was fetched (Unix ms)
  PRIMARY KEY (ticker, "interval", ts_ms)
);
```

---

### `movers`

Catalysts, claims, and market-moving events. Each row is a discrete piece of information that may have caused or correlated with a price reaction.

```sql
CREATE TABLE IF NOT EXISTS movers (
  id              VARCHAR PRIMARY KEY,
  content_hash    VARCHAR,                            -- Optional deduplication hash
  start_at        TIMESTAMPTZ NOT NULL,               -- When the event started / was announced
  start_variance  INTEGER,                            -- Signed uncertainty (± seconds)
  end_at          TIMESTAMPTZ,                        -- Optional end time for duration events
  end_variance    INTEGER,                            -- Signed uncertainty (± seconds)
  short_text      VARCHAR NOT NULL,                   -- Headline / short label (≤80 chars)
  long_text       VARCHAR NOT NULL,                   -- Full description / summary
  type            VARCHAR NOT NULL,                   -- 'announcement', 'rumor', 'data_release', 'speech', etc.
  person          VARCHAR,                            -- Primary person involved (if any)
  person_cred     VARCHAR,                            -- Credibility note for the person
  org             VARCHAR,                            -- Primary organization involved (if any)
  num_views       INTEGER,                            -- Engagement metric (optional)
  potential_impact VARCHAR,                           -- 'high', 'medium', 'low', 'unknown'
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_movers_start_at ON movers (start_at);
CREATE INDEX IF NOT EXISTS idx_movers_type ON movers (type);
```

---

### `verified`

Append-only fact-check history. Each verification is immutable; updates create new rows.

```sql
CREATE TABLE IF NOT EXISTS verified (
  id_mover       VARCHAR NOT NULL,                    -- FK to movers.id (app-enforced)
  id_verifier    VARCHAR NOT NULL,                    -- Verifier identifier (e.g., 'analyst_01')
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by    VARCHAR NOT NULL,                    -- Display name or system ID
  confidence     SMALLINT NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  conclusion     VARCHAR NOT NULL,                    -- 'confirmed', 'refuted', 'inconclusive', 'pending'
  short_text     VARCHAR NOT NULL,                    -- Brief verdict (≤120 chars)
  long_text      VARCHAR NOT NULL,                    -- Full reasoning / evidence summary
  other_motive   VARCHAR,                             -- Notes on potential bias or alternative explanations
  PRIMARY KEY (id_mover, id_verifier, created_at)
);

CREATE INDEX IF NOT EXISTS idx_verified_mover ON verified (id_mover);
```

---

### `price_move`

Distinct market price reaction nodes representing a measured move in a ticker.

```sql
CREATE TABLE IF NOT EXISTS price_move (
  id              VARCHAR PRIMARY KEY,
  ticker          VARCHAR NOT NULL,                   -- e.g., 'BTC-USD', 'ETH-USD', 'DXY'
  start_at        TIMESTAMPTZ NOT NULL,
  start_variance  INTEGER,                            -- ± seconds uncertainty
  end_at          TIMESTAMPTZ,
  end_variance    INTEGER,
  price_before    DOUBLE,                             -- Price at start_at
  price_after     DOUBLE,                             -- Price at end_at (or latest)
  pct_move        DOUBLE,                             -- Percentage change
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_price_move_ticker ON price_move (ticker);
CREATE INDEX IF NOT EXISTS idx_price_move_start ON price_move (start_at);
```

---

### `event_groups`

Named clusters or multi-asset events. Membership is expressed via `links` with `type = 'member_of'`, not list columns.

```sql
CREATE TABLE IF NOT EXISTS event_groups (
  id              VARCHAR PRIMARY KEY,
  short_text      VARCHAR NOT NULL,                   -- Group name / headline
  long_text       VARCHAR,                            -- Description
  group_type      VARCHAR,                            -- 'narrative', 'sector', 'correlation', etc.
  start_at        TIMESTAMPTZ,                        -- Earliest event in the group
  end_at          TIMESTAMPTZ,                        -- Latest event in the group
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

### `actors`

Lightweight node table for people, organizations, or verifiers referenced elsewhere.

```sql
CREATE TABLE IF NOT EXISTS actors (
  id              VARCHAR PRIMARY KEY,
  name            VARCHAR NOT NULL,
  entity_type     VARCHAR NOT NULL,                   -- 'person', 'organisation', 'regulator', 'verifier'
  credibility     VARCHAR,                            -- 'high', 'medium', 'low', 'unknown'
  bio             VARCHAR,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actors_type ON actors (entity_type);
```

---

### `links`

Polymorphic directed edges connecting any two nodes (movers, price_move, event_groups, actors).

```sql
CREATE TABLE IF NOT EXISTS links (
  id              VARCHAR PRIMARY KEY,
  from_id         VARCHAR NOT NULL,                   -- Source node ID
  from_type       VARCHAR NOT NULL,                   -- 'mover', 'price_move', 'event_group', 'actor'
  to_id           VARCHAR NOT NULL,                   -- Target node ID
  to_type         VARCHAR NOT NULL,                   -- 'mover', 'price_move', 'event_group', 'actor'
  type            VARCHAR NOT NULL,                   -- Relationship type (see below)
  skew            VARCHAR,                            -- 'positive', 'negative', 'neutral', 'mixed'
  confidence      SMALLINT CHECK (confidence BETWEEN 0 AND 100),
  created_by      VARCHAR,                            -- Who created this link
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_links_from ON links (from_id, from_type);
CREATE INDEX IF NOT EXISTS idx_links_to ON links (to_id, to_type);
CREATE INDEX IF NOT EXISTS idx_links_type ON links (type);
```

**Link types:**
- `triggered_by` — A was caused by B
- `in_response_to` — A is a reaction to B
- `in_anticipation_of` — A occurred expecting B
- `member_of` — A belongs to group B
- `friend_of` — A and B are allies / collaborators
- `motivated_by` — A's actions were driven by B

---

### `sources`

Child table for unlimited source URLs attached to `movers` or `verified` rows.

```sql
CREATE TABLE IF NOT EXISTS sources (
  id              VARCHAR PRIMARY KEY,
  target_id       VARCHAR NOT NULL,                   -- FK to movers.id or verified composite key
  target_type     VARCHAR NOT NULL,                   -- 'mover', 'verified'
  url             VARCHAR NOT NULL,
  source_type     VARCHAR,                            -- 'article', 'tweet', 'filing', 'video', etc.
  title           VARCHAR,
  published_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sources_target ON sources (target_id, target_type);
```

---

### `pending_submissions`

Moderation queue for community-submitted events (requires Clerk auth, see #48).

```sql
CREATE TABLE IF NOT EXISTS pending_submissions (
  id              VARCHAR PRIMARY KEY,
  submitter_id    VARCHAR NOT NULL,                   -- Clerk user ID
  submitted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  status          VARCHAR NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
  reviewed_by     VARCHAR,                            -- Moderator ID
  reviewed_at     TIMESTAMPTZ,
  rejection_reason VARCHAR,
  -- Proposed mover fields (denormalized for review)
  short_text      VARCHAR NOT NULL,
  long_text       VARCHAR NOT NULL,
  type            VARCHAR NOT NULL,
  start_at        TIMESTAMPTZ NOT NULL,
  source_urls     VARCHAR[],                          -- Array of source URLs
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_submissions (status);
CREATE INDEX IF NOT EXISTS idx_pending_submitter ON pending_submissions (submitter_id);
```

---

## Example Queries

### 1. Latest Verification per Mover (using `QUALIFY ROW_NUMBER()`)

Retrieve the most recent verification for each mover, filtering to only confirmed or refuted conclusions.

```sql
SELECT
  v.id_mover,
  v.id_verifier,
  v.created_at,
  v.confidence,
  v.conclusion,
  v.short_text
FROM verified v
WHERE v.conclusion IN ('confirmed', 'refuted')
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY v.id_mover
  ORDER BY v.created_at DESC
) = 1
ORDER BY v.created_at DESC
LIMIT 50;
```

### 2. Multi-Hop Causal Chain Traversal (using `WITH RECURSIVE`)

Find all movers that transitively triggered a given price move, up to 5 hops.

```sql
WITH RECURSIVE causal_chain AS (
  -- Base case: direct triggers of the target price move
  SELECT
    l.from_id AS mover_id,
    l.to_id AS target_id,
    1 AS depth,
    ARRAY[l.from_id] AS path
  FROM links l
  WHERE l.to_id = 'pm-btc-20261205-crash'
    AND l.to_type = 'price_move'
    AND l.from_type = 'mover'
    AND l.type = 'triggered_by'

  UNION ALL

  -- Recursive case: upstream movers
  SELECT
    l.from_id,
    cc.mover_id,
    cc.depth + 1,
    cc.path || l.from_id
  FROM causal_chain cc
  JOIN links l
    ON l.to_id = cc.mover_id
   AND l.to_type = 'mover'
   AND l.from_type = 'mover'
   AND l.type IN ('triggered_by', 'in_response_to')
  WHERE cc.depth < 5
    AND NOT l.from_id = ANY(cc.path)  -- Prevent cycles
)
SELECT DISTINCT
  m.id,
  m.short_text,
  m.start_at,
  cc.depth
FROM causal_chain cc
JOIN movers m ON m.id = cc.mover_id
ORDER BY cc.depth, m.start_at;
```

### 3. Joining `price_move` with `price_bars` for Detailed Analysis

Enrich a price move record with the actual bar-level data around its time window.

```sql
SELECT
  pm.id AS move_id,
  pm.ticker,
  pm.pct_move,
  pm.start_at,
  pm.end_at,
  pb.ts_ms,
  pb.close,
  pb.source
FROM price_move pm
JOIN price_bars pb
  ON pb.ticker = pm.ticker
 AND pb."interval" = '1h'
 AND pb.ts_ms BETWEEN
       (EXTRACT(EPOCH FROM pm.start_at) * 1000)::BIGINT - 3600000
   AND (EXTRACT(EPOCH FROM COALESCE(pm.end_at, pm.start_at)) * 1000)::BIGINT + 3600000
WHERE pm.id = 'pm-btc-20261205-crash'
ORDER BY pb.ts_ms;
```

---

## Notes

- **Logical Foreign Keys**: DuckDB supports `FOREIGN KEY` constraints, but MotherDuck Cloud performance is better with app-enforced referential integrity. All FK relationships are enforced by application code and integration tests.
- **Graph Compatibility**: The vertex/edge layout (`movers`, `price_move`, `actors`, `event_groups` as vertices; `links` as edges) is 100% compatible with DuckPGQ for local graph queries.
- **Time Zone**: All `TIMESTAMPTZ` columns store UTC. Display conversion to US Eastern is handled at the application layer.
