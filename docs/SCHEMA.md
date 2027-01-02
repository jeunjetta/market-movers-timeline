# Market Movers Timeline — DuckDB / MotherDuck Schema

Production-ready DDL for the Market Movers Timeline persistence layer. The schema is designed for MotherDuck Cloud (`md:market-movers-db`) with full compatibility for local DuckDB (`:memory:` or file-backed via `DUCKDB_PATH`).

**v3 columns:** plain-English intent, allowed values, and required flags for every v3 column are in [`docs/COLUMNS.md`](./COLUMNS.md). The v3 DDL is [`db/schema-v3.sql`](../db/schema-v3.sql).

---

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ENVIRONMENT` | No | `dev` (`test` when `NODE_ENV=test`) | Explicit runtime environment: `dev`, `test`, `pre-prod`, or `prod`. Cloud Run (`K_SERVICE` set) refuses to start when this is unset. Production MotherDuck (`market-movers-db`) is allowed **only** when `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`). `K_SERVICE` alone never grants prod access. Reported on `GET /api/health`. |
| `MOTHERDUCK_TOKEN` | No | — | MotherDuck Cloud API token. In `prod`, connects to `md:<MOTHERDUCK_DB>` (default `market-movers-db`). Outside `prod`, connects to explicit non-prod `MOTHERDUCK_DB` or auto-selects the newest timestamped clone (`market-movers-db-YYYYMMDD-HHMMSS[-<tag>]`), falling back to `:memory:` with a warning. **Never logged, serialized, or exposed in `/api/health` or client bundles** (see `server/duckdb-store.ts` `redactSecrets`). |
| `MOTHERDUCK_DB` | No | `market-movers-db` (prod) / auto-select clone (non-prod) | MotherDuck database name (plain name, no `md:` prefix). Outside `prod`, set to a timestamped clone created with `npm run db:clone` (pointing to `market-movers-db` outside `prod` throws). |
| `DUCKDB_PATH` | No | `:memory:` | Local DuckDB file path, `:memory:`, or `md:<clone>`. When set, it always wins over `MOTHERDUCK_TOKEN`. `md:market-movers-db` is refused outside `prod`. |
| `MMT_ALLOW_PROD` | No | — | Set to `1` only when a CLI process outside `ENVIRONMENT=prod` must reach production MotherDuck (`market-movers-db`). |
| `V2_SHEET_ID` | No | — | Google Sheet id used by `npm run reset:v3` and `npm run sync:v3` when `--sheet-id` is omitted. Must be a separate public spreadsheet; see the sharing rule below. |
| `VITE_CLERK_PUBLISHABLE_KEY` | No | — | Public Clerk publishable key (`pk_…`). Safe for the browser. Read at Vite build time and, on Cloud Run, from the process environment via `GET /api/auth/config`. |
| `CLERK_PUBLISHABLE_KEY` | No | — | Optional runtime alias for the same publishable key when the Vite build did not inline it. Never a secret key. |
| `CLERK_SECRET_KEY` | No | — | Server-only Clerk secret (`sk_…`). Required to verify visitor session tokens. On Cloud Run, mount it from Secret Manager. Never logged, never returned by `/api/health` or `/api/auth/config`, and never bundled into the client. When it is unset, protected visitor writes fail closed with HTTP 401. |

**Backend selection order (#135, #193):**
1. Validate `ENVIRONMENT` (`dev`, `test`, `pre-prod`, `prod`; defaults to `test` when `NODE_ENV=test`, else `dev`; invalid values throw). On Cloud Run (`K_SERVICE` set), a missing `ENVIRONMENT` throws and the server exits non-zero.
2. `DUCKDB_PATH` set to a local file → that file. `:memory:` → in-memory DuckDB. `md:` / `motherduck:` → MotherDuck (non-prod clones allowed; `market-movers-db` requires `ENVIRONMENT=prod` or `MMT_ALLOW_PROD=1`).
3. Else `MOTHERDUCK_TOKEN` + explicit `MOTHERDUCK_DB` → MotherDuck `md:<MOTHERDUCK_DB>` (`market-movers-db` requires `ENVIRONMENT=prod` or `MMT_ALLOW_PROD=1`).
4. Else `MOTHERDUCK_TOKEN` set and (`ENVIRONMENT=prod` or `MMT_ALLOW_PROD=1`) → MotherDuck production (`md:market-movers-db`).
5. Else `MOTHERDUCK_TOKEN` set in non-prod → auto-select the newest timestamped clone (`market-movers-db-YYYYMMDD-HHMMSS[-<tag>]`), falling back to `:memory:` if none exists, logging a warning and reporting `db.autoSelected: true` on `/api/health`.
6. Otherwise → in-memory DuckDB (`:memory:`).

**Dev & test cloning (#193):**
- `npm run db:clone -- [--tag <label>] [--to <path.duckdb | md:name>] [--dry-run]` clones `market-movers-db` into a timestamped zero-copy MotherDuck clone or local `.duckdb` file (never overwrites `market-movers-db`).
- `npm run db:clones` lists timestamped clones newest-first; `--prune` requires an explicit `--keep <N>` or `--older-than <days>` flag, supports `--dry-run`, and never touches `market-movers-db` or `*_backup_*`.

**`V2_SHEET_ID` sharing (issue #1):** `npm run reset:v3` and `npm run sync:v3` download tabs from `https://docs.google.com/spreadsheets/d/<sheetId>/gviz/tq?tqx=out:csv&sheet=<tab>`. That URL works only when the spreadsheet is shared publicly, and a public share exposes **every** tab in the file, not only the seven tabs the loader reads (`movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`). Point `V2_SHEET_ID` at a **separate** spreadsheet that holds only those public tabs and no personal rows or other tabs. Do not publish a workbook that also contains personal trading data.

---

## Privacy Guardrail (P0, aligned with issue #1)

**Personal portfolio data must NEVER be loaded into these tables or served via `/api/market/graph`.**

The following data types are strictly prohibited from ingestion into `movers`, `links`, `price_move`, `verified`, `sources`, `pending_submissions`, or any table that feeds the public API:

- Personal trades, holdings, or positions
- Stop-loss levels or limit orders
- Personal notes or private commentary
- Wallet addresses or account identifiers

If a spreadsheet or import file contains rows with personal contact, wallet, key, seed-phrase, bank, or first-person money data, those rows must be filtered out before ingestion. The privacy guard in `server/privacy-guard.ts` rejects a row before any DuckDB write when a cell contains an email address (including fullwidth `＠`), a crypto wallet address, a private key, a 12/15/18/21/24-word BIP39 seed phrase, a Luhn-valid 13–19 digit card number (URL-typed fields `url` and `source_urls` skip this digit-run check, except a query parameter whose value is itself a card number), an IBAN-like account string (spaces and hyphens allowed; ISO country code, country length, and mod-97 checksum; URLs are scanned with the rest of the text), or first-person money wording such as `I bought 2 BTC` or `my IBKR`. Text is NFKC-normalised and zero-width characters are stripped before matching. Name-based trade wording, including a bare owner name and third-person possessives, and third-person stops pass. Input longer than 100,000 characters, or with bracket nesting deeper than 32, is rejected as too long or complex to check. See `AGENTS.md` for the full privacy policy.

---

## Variance Fields (`start_variance` / `end_variance`)

Several tables (`movers`, `price_move`) include `start_variance` and `end_variance` columns to express timestamp uncertainty. These are **signed integers representing seconds**:

| Value | Meaning |
|-------|---------|
| `0` | Exact timestamp — the event occurred precisely at `start_at` / `end_at`. |
| Positive `N` | Symmetric uncertainty window of `±N` seconds around the timestamp. Example: `300` (5 minutes) means the event occurred somewhere within 5 minutes before or after the recorded timestamp. |
| Negative `-N` | Earlier-skewed offset window. The event occurred between `N` seconds *before* the timestamp and the timestamp itself. Example: `-300` means the event happened sometime in the 5 minutes leading up to `start_at`, not after. |

**Import shorthand:** The v3 loader (`server/v3-sheet-loader.ts`) accepts human-readable duration strings during ingestion:
- `30s`, `5m`, `1h`, `1d`, `2w` — seconds, minutes, hours, days, weeks
- Optional sign prefix: `±1h`, `+5m`, `-30s`
- Plain integers are treated as seconds

The `parseVarianceSeconds()` helper in `server/duckdb-store.ts` performs this conversion, strictly rejecting malformed input.

---

## v3 staging and audit columns

Live DDL is [`db/schema-v3.sql`](../db/schema-v3.sql). Column intent is also in [`docs/COLUMNS.md`](./COLUMNS.md). The v2 `CREATE TABLE` blocks later in this file are the older store shape; public reads use v3.

Every editorial table ends with the same staging block and six audit columns: `actors`, `movers`, `price_move`, `event_groups`, `sources`, `verified`, `edges`, and `pending_submissions`. `price_bars` has neither block.

### Staging

Placed just before the audit block.

| Column | Type | Meaning |
| --- | --- | --- |
| `staging` | `VARCHAR` | `NULL` means live. Allowed non-null values: `new`, `review`, `edit`, `delete`, `archive`. Soft delete keeps the row and sets `staging='delete'`. |
| `staging_note` | `VARCHAR` | Free note, flag, or comment link for whoever checks the row. Never served on public routes. |

Public reads keep only `staging IS NULL`. There is no index on `staging`: almost every row is live, so the filter is not selective.

### Audit (six columns)

`*_by` values are `actors.id`. Blank `created_by` loads as `act-system-import`. Names such as "Market Hound" resolve to actor ids. D15 named the edit columns `updated_by` / `updated_at`.

| Column | Type | Meaning |
| --- | --- | --- |
| `created_by` | `VARCHAR NOT NULL` | Actor who created the row. |
| `updated_by` | `VARCHAR` | Actor who last edited the row. |
| `verified_by` | `VARCHAR` | Actor who checked the row. Required on `verified`. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | Created time, UTC. |
| `updated_at` | `TIMESTAMPTZ` | Last edit time, UTC. |
| `verified_at` | `TIMESTAMPTZ` | Check time, UTC. Required on `verified`. |

### Keys and deletes

The v3 database has **zero foreign keys** (D12). The loader checks that every `created_by` / `updated_by` / `verified_by` exists in `actors`, every `verified.id_mover` exists in `movers`, and every `edges.from_id` / `to_id` exists in the table named by its `*_type`.

Deletes always cascade to edges, soft or hard (D14). Setting a node to `staging='delete'` also marks its edges `delete`. Hard-deleting a node removes its edges. A live edge is hidden when either end is not live.

`sources` is one row per sheet source id. Duplicate URLs are allowed. Citations are `cites` edges with `context_title` and `context_at`. The `links` tab loads into `edges`.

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
  volume        DOUBLE,                 -- Optional candle volume; null when the feed omitted it
  source        VARCHAR NOT NULL,       -- 'coinbase', 'yahoo', 'fred', 'hyperliquid', 'sheet'
  fetched_at    BIGINT NOT NULL,        -- When the bar was fetched (Unix ms)
  PRIMARY KEY (ticker, "interval", ts_ms)
);
```

`npm run reset:v3` snapshots `price_bars` before the rebuild, including `volume` keyed by `(ticker, interval, ts_ms)`, and restores those rows afterwards. A non-null stored volume is never overwritten with null or 0. Older databases without a `volume` column restore with null volume.

---

### `movers`

Catalysts, claims, and market-moving events. Each row is a discrete piece of information that may have caused or correlated with a price reaction.

**Actor normalization (Refs #47):** Person and organization details are stored in the `actors` table and linked to movers via `links` (using `from_type`/`to_type = 'actor'`). This avoids redundant denormalized columns and allows multiple actors per mover with typed relationships.

```sql
CREATE TABLE IF NOT EXISTS movers (
  id              VARCHAR PRIMARY KEY,
  content_hash    VARCHAR,                            -- Optional deduplication hash
  start_at        TIMESTAMPTZ NOT NULL,               -- When the event started / was announced
  start_variance  INTEGER,                            -- ± seconds uncertainty (importers accept shorthand: "30s", "5m", "1h", "1d", "2w")
  end_at          TIMESTAMPTZ,                        -- Optional end time for duration events
  end_variance    INTEGER,                            -- ± seconds uncertainty (importers accept shorthand: "30s", "5m", "1h", "1d", "2w")
  short_text      VARCHAR NOT NULL,                   -- Headline / short label (≤80 chars)
  long_text       VARCHAR NOT NULL,                   -- Full description / summary
  type            VARCHAR NOT NULL,                   -- 'announcement', 'rumor', 'data_release', 'speech', etc.
  num_views       INTEGER,                            -- Engagement metric (optional)
  potential_impact VARCHAR,                           -- 'high', 'medium', 'low', 'unknown'
  perceived_impact_pathway VARCHAR,                   -- How the mover is believed to reach the price
  is_forecast     BOOLEAN NOT NULL DEFAULT FALSE,     -- Scheduled forecast; sheet movers column Q (#139)
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_movers_start_at ON movers (start_at);
CREATE INDEX IF NOT EXISTS idx_movers_type ON movers (type);
```

---

### `verified`

Fact-check rows for a mover. A v2 reload deletes the existing `verified` rows for each incoming `id_mover`, then inserts the sheet rows in the same transaction. The primary key still includes `created_at`, so the delete is what keeps a corrected timestamp from duplicating the row.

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
  price_after     DOUBLE,                             -- Price at end_at
  price_delta     DOUBLE,                             -- Absolute price change
  price_delta_pct DOUBLE,                             -- Percentage change (legacy sheets may label this pct_move)
  bounce_back     VARCHAR,                            -- 'no', 'yes', or 'partial' (nullable)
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
- `involves` — A (mover or event) involves actor B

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
  submitter_email VARCHAR,                            -- Verified Clerk email (not the request body)
  submitter_name  VARCHAR,                            -- Verified Clerk name
  submitter_category VARCHAR,                         -- Optional profile category from unsafeMetadata
  submission_kind VARCHAR,                            -- event, comment, causal_link, entity_relation, and their edits or removals
  payload_json    VARCHAR,                            -- Proposal body with attribution fields stripped
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Visitor proposals, comments, and causal-link suggestions land here.
-- They do not update movers, links, or the published timeline.
-- submitter_email, submitter_name, and submitter_category come from the verified Clerk session.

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

**Edge convention:** `triggered_by` means "A was caused by B" where `from_id = A` (effect) and `to_id = B` (cause). To find movers that triggered a price move, we look for edges where the price move is the effect (`from_id`) pointing to its causes (`to_id`).

```sql
WITH RECURSIVE causal_chain AS (
  -- Base case: direct causes of the target price move
  -- Edge direction: price_move --triggered_by--> mover (price move was caused by mover)
  SELECT
    l.to_id AS mover_id,
    l.from_id AS effect_id,
    1 AS depth,
    [l.to_id] AS path
  FROM links l
  WHERE l.from_id = 'pm-btc-20261205-crash'
    AND l.from_type = 'price_move'
    AND l.to_type = 'mover'
    AND l.type = 'triggered_by'

  UNION ALL

  -- Recursive case: upstream causes of each mover
  -- Edge direction: mover --triggered_by--> upstream_mover
  SELECT
    l.to_id,
    cc.mover_id,
    cc.depth + 1,
    list_append(cc.path, l.to_id)
  FROM causal_chain cc
  JOIN links l
    ON l.from_id = cc.mover_id
   AND l.from_type = 'mover'
   AND l.to_type = 'mover'
   AND l.type IN ('triggered_by', 'in_response_to')
  WHERE cc.depth < 5
    AND NOT list_contains(cc.path, l.to_id)  -- Prevent cycles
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
  pm.price_delta_pct,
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

- **Zero foreign keys (v3, D12)**: `db/schema-v3.sql` declares no `FOREIGN KEY` constraints. The loader validates every reference. See the v3 staging and audit section above.
- **Cascade to edges (D14)**: A soft or hard delete of a node also deletes or stages its edges.
- **Graph Compatibility**: The vertex/edge layout (`movers`, `price_move`, `actors`, `event_groups` as vertices; v3 `edges` as edges) is 100% compatible with DuckPGQ for local graph queries.
- **Time Zone**: All `TIMESTAMPTZ` columns store UTC. Display conversion to US Eastern (with `ET` label, i.e., `EST`/`EDT` as applicable) is handled at the application layer per `AGENTS.md`.
- **Table Naming**: v3 uses `movers` (not `events`) and `edges` (not `links`). The older store used `links`. The DuckDB schema is the source of truth for persistence.
- **Token Security**: `MOTHERDUCK_TOKEN` is read exclusively from environment variables or Secret Manager, held only in private class fields, and is never logged, serialized, returned in health checks, or exposed to client bundles. All error messages pass through `redactSecrets()` before logging.
