-- r5 (19 Dec 2026, Karin): ZERO foreign keys in the whole database.
-- Referential integrity is enforced by loader/validation script checks, not by FKs:
--   * every created_by / updated_by / verified_by value exists in actors.id
--   * every verified.id_mover exists in movers.id
--   * every edges.from_id / to_id exists in the table named by its *_type
-- (r4 had removed the audit-column FKs; r5 also removes verified.id_mover -> movers(id), and adds
--  idx_movers_start_at and idx_movers_end_at on movers, which are safe now that movers is not an FK parent.)
-- actors.created_by is NOT NULL.
-- Market Movers Timeline: DRAFT r5 schema for the wipe-and-rebuild (19 Dec 2026). NOT APPLIED.
-- Starts from r2 and applies Karin's decisions of 19 Dec (see v3-decisions.md):
--   D1  every name is public, bots and humans alike: agents are real actor rows
--       (act-market-hound "Market Hound", act-shiny-coin "Shiny Coin") tagged 'agent'; is_public dropped.
--   D2A blank created_by -> act-system-import ("System import", tag 'system'); created_by NOT NULL everywhere.
--   D3A id_verifier dropped.  D5A tags VARCHAR[] on actors, entity_type kept.  D6A context on cites edges.
--   D7A sources.publisher.  D8A all importer edge types.  D9A event_groups start/end NOT NULL.
--   NEW staging + staging_note on every table except price_bars, just before the audit block.
--       NULL = live. Sheet mark_for_delete = DELETE -> staging = 'delete' (rows kept, soft delete).
--       Public reads filter staging IS NULL. The sheet's price_move column N "staging" (scratch) is not loaded.
-- Data checked against the newest export on the box: /workspace/sc27/final.xlsx (19 Dec 06:10 AEDT).
--
-- Agreed changes kept: (a) one edges table replaces links; sources are nodes; new 'cites' edge type
-- (b) the same six audit columns, same names, at the end of every table
-- (c) actors merged with registered users via tags + clerk_user_id
-- (d) foreign keys on every non-polymorphic reference -- SUPERSEDED in r5: no foreign keys at all
-- (e) price_move.start_at NOT NULL, end_at nullable
--
-- DuckDB / MotherDuck constraints that shape this DDL (tested locally with DuckDB 2.0.1):
--  * r5 declares no foreign keys, so none of the DuckDB FK limits apply: parent rows can be updated or
--    deleted freely, and secondary indexes on parent tables are fine (duckdb/duckdb#20246 only bites
--    referenced parent tables). The cost is that orphans are possible, so the loader validation must run.
--  * MotherDuck: "Constraints in MotherDuck work the same as in DuckDB" (MotherDuck docs, Constraints).
--  * ART indexes: only single-column indexes are used for index scans, and only for selective point
--    lookups or small joins (MotherDuck docs, CREATE INDEX). PRIMARY KEY / UNIQUE columns are
--    indexed automatically. At a few hundred to a few thousand rows, extra indexes give little, so
--    only the ones below are added.
--  * Lambda expressions are not allowed in CHECK constraints, so list checks use list_intersect.

-- ---------------------------------------------------------------------------
-- Audit block (identical at the end of every table below):
--   created_by  VARCHAR   -- actor id (no FK; checked by the loader)
--   updated_by   VARCHAR
--   verified_by VARCHAR
--   created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
--   updated_at   TIMESTAMPTZ
--   verified_at TIMESTAMPTZ
-- Staging block (every table except price_bars), directly before the audit block:
--   staging       VARCHAR  NULL = live; 'new', 'review', 'edit', 'delete', 'archive'
--   staging_note  VARCHAR  free note, flag or link to a comment for whoever checks the row
-- created_by is NOT NULL (D2A): blank sheet values are loaded as act-system-import.
-- ---------------------------------------------------------------------------

-- (c) People, orgs, regulators, verifiers, agents and signed-in site users in one table.
CREATE TABLE actors (
  id             VARCHAR PRIMARY KEY,           -- act-...
  name           VARCHAR NOT NULL CHECK (length(trim(name)) > 0),
  entity_type    VARCHAR NOT NULL               -- kept: current importer and idx_actors_type use it
                 CHECK (entity_type IN ('person','organisation','regulator','verifier','system')),
  tags           VARCHAR[] NOT NULL DEFAULT []  -- e.g. ['registered_user'], ['agent']; (D5A)
                 CHECK (len(list_intersect(tags, ['registered_user','operator','agent','system'])) = len(tags)),
  clerk_user_id  VARCHAR UNIQUE,                -- Clerk user id (user_...), only for registered users
  credibility    VARCHAR CHECK (credibility IS NULL OR credibility IN ('high','medium','low','unknown')),
  bio            VARCHAR,
  ticker         VARCHAR,                       -- optional bare ticker, e.g. COIN, TSLA, BRK.B
  -- staging + audit
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  -- r4: no FK on audit columns, so act-system-import can be created_by itself and NOT NULL holds here too.
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

CREATE TABLE movers (
  id                       VARCHAR PRIMARY KEY,
  content_hash             VARCHAR,
  start_at                 TIMESTAMPTZ NOT NULL,
  start_variance           INTEGER CHECK (start_variance IS NULL OR start_variance >= 0),  -- seconds
  end_at                   TIMESTAMPTZ,
  end_variance             INTEGER CHECK (end_variance IS NULL OR end_variance >= 0),
  short_text               VARCHAR NOT NULL CHECK (length(trim(short_text)) > 0),
  long_text                VARCHAR NOT NULL CHECK (length(trim(long_text)) > 0),
  type                     VARCHAR NOT NULL CHECK (length(trim(type)) > 0),
  num_views                BIGINT CHECK (num_views IS NULL OR num_views >= 0),
  potential_impact         VARCHAR CHECK (potential_impact IS NULL OR potential_impact IN ('high','medium','low','unknown')),
  perceived_impact_pathway VARCHAR,
  who_benefits             VARCHAR,              -- who comes out ahead; not the pathway (#120)
  is_commentary            BOOLEAN NOT NULL DEFAULT false,  -- opinion/commentary, not a market event (#120)
  is_forecast              BOOLEAN NOT NULL DEFAULT false,  -- scheduled forecast; sheet movers column Q (#139)
  CHECK (end_at IS NULL OR end_at >= start_at),
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- (e) start_at required, end_at optional. Sheet mark_for_delete maps to staging; the scratch column N
-- "staging" and the old temp column are not loaded. price_delta / price_delta_pct come from sheet formulas.
-- end_at is nullable as agreed, but all 175 current rows have one.
CREATE TABLE price_move (
  id              VARCHAR PRIMARY KEY,
  ticker          VARCHAR NOT NULL CHECK (length(trim(ticker)) > 0),
  start_at        TIMESTAMPTZ NOT NULL,
  start_variance  INTEGER CHECK (start_variance IS NULL OR start_variance >= 0),
  end_at          TIMESTAMPTZ,
  end_variance    INTEGER CHECK (end_variance IS NULL OR end_variance >= 0),
  price_before    DOUBLE,
  price_after     DOUBLE,
  price_delta     DOUBLE,
  price_delta_pct DOUBLE,
  bounce_back     VARCHAR CHECK (bounce_back IS NULL OR bounce_back IN ('yes','partial','no')),
  CHECK (end_at IS NULL OR end_at >= start_at),
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- start_at/end_at are NOT NULL here: all 17 current groups have both, and a group view needs a span.
CREATE TABLE event_groups (
  id         VARCHAR PRIMARY KEY,
  short_text VARCHAR NOT NULL CHECK (length(trim(short_text)) > 0),
  long_text  VARCHAR,
  group_type VARCHAR,
  start_at   TIMESTAMPTZ NOT NULL,
  end_at     TIMESTAMPTZ NOT NULL,
  CHECK (end_at >= start_at),
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- (a) Sources are nodes: one row per sheet source id. Duplicate URLs are allowed so each
-- sheet row keeps its own id and label (#175). Old target_id/target_type move to edges as
-- type = 'cites'. Per-citation title and published_at also live on the cites edge.
CREATE TABLE sources (
  id           VARCHAR PRIMARY KEY,
  url          VARCHAR NOT NULL CHECK (url LIKE 'https://%' OR url LIKE 'http://%'),
  publisher    VARCHAR,                          -- domain, e.g. 'coindesk.com' (Market Hound's optional column)
  source_type  VARCHAR CHECK (source_type IS NULL OR source_type IN
                 ('article','tweet','filing','video','press_release','report','blog','forum','data_feed')),
  title        VARCHAR,
  published_at TIMESTAMPTZ,
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- Verification of a mover. Own surrogate id; old created_at -> verified_at, old verified_by/id_verifier
-- -> verified_by (an actor id). id_verifier is dropped (D3A).
-- History stays append-only: several rows per mover are allowed; "latest" = max(verified_at) per mover.
CREATE TABLE verified (
  id           VARCHAR PRIMARY KEY,              -- ver-<id_mover> for the current single row per mover
  id_mover     VARCHAR NOT NULL,              -- mover id; no FK (r5), checked by loader validation
  confidence   SMALLINT NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  conclusion   VARCHAR NOT NULL CHECK (conclusion IN ('confirmed','refuted','inconclusive','pending')),
  short_text   VARCHAR NOT NULL CHECK (length(trim(short_text)) > 0),
  long_text    VARCHAR NOT NULL CHECK (length(trim(long_text)) > 0),
  other_motive VARCHAR,
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR,
  verified_by VARCHAR NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id_mover, verified_by, verified_at)
);

-- (a) One edges table for every connection, including citations.
-- from_id/to_id are polymorphic (they point at different tables), so they cannot have FKs.
-- CHECKs pin node kinds, edge types and the allowed (from_type, type, to_type) shapes instead.
-- The loader must check that every from_id/to_id exists, and must delete edges before deleting nodes.
CREATE TABLE edges (
  id            VARCHAR PRIMARY KEY,
  from_id       VARCHAR NOT NULL,
  from_type     VARCHAR NOT NULL CHECK (from_type IN ('mover','price_move','event_group','actor','verified','source')),
  to_id         VARCHAR NOT NULL,
  to_type       VARCHAR NOT NULL CHECK (to_type   IN ('mover','price_move','event_group','actor','verified','source')),
  type          VARCHAR NOT NULL CHECK (type IN
                  ('triggered_by','contributes_to','in_response_to','in_anticipation_of','member_of','involves',
                   'friend_of','motivated_by','cites','other')),
  skew          VARCHAR CHECK (skew IS NULL OR skew IN ('positive','negative','neutral','mixed')),
  confidence    SMALLINT CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),
  context_title VARCHAR,                         -- cites only: per-citation title from the old sources row
  context_at    TIMESTAMPTZ,                     -- cites only: per-citation time from the old sources row
  CHECK (from_id <> to_id OR from_type <> to_type),
  CHECK (
       (type = 'cites'              AND to_type = 'source')
    OR (type = 'member_of'          AND from_type IN ('mover','price_move') AND to_type = 'event_group')
    OR (type = 'involves'           AND from_type IN ('mover','event_group') AND to_type = 'actor')
    OR (type = 'triggered_by'       AND (
          (from_type = 'price_move' AND to_type = 'mover')
          OR (from_type = 'mover' AND to_type = 'mover')
        ))
    OR (type = 'contributes_to'     AND from_type = 'mover' AND to_type = 'mover')
    OR (type = 'in_anticipation_of' AND from_type IN ('mover','price_move') AND to_type = 'mover')
    OR (type IN ('in_response_to','friend_of','motivated_by','other'))
  ),
  CHECK (type = 'cites' OR (context_title IS NULL AND context_at IS NULL)),
  UNIQUE (from_id, from_type, to_id, to_type, type),
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  created_by VARCHAR NOT NULL, updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- Visitor proposals written by the site through Clerk (server/visitor-submissions.ts).
-- Every column the current code reads or writes is kept with the same name and type, so the
-- current INSERT/SELECT keeps working. The audit block is appended; created_at moves into it.
-- submitter_id stays the Clerk user id (text). It is not an FK: the actors row for a new user
-- may not exist yet. Join it with actors.clerk_user_id. created_by may hold that actor id.
-- created_by DEFAULT 'act-system-import' so the current visitor INSERT (which omits
-- created_by) still succeeds after the v3 rebuild. reviewed_by / reviewed_at stay as
-- the moderation record.
CREATE TABLE pending_submissions (
  id                 VARCHAR PRIMARY KEY,
  submitter_id       VARCHAR NOT NULL,           -- Clerk user id
  submitted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  status             VARCHAR NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by        VARCHAR,
  reviewed_at        TIMESTAMPTZ,
  rejection_reason   VARCHAR,
  short_text         VARCHAR NOT NULL,
  long_text          VARCHAR NOT NULL,
  type               VARCHAR NOT NULL,
  start_at           TIMESTAMPTZ NOT NULL,
  source_urls        VARCHAR[],
  submitter_email    VARCHAR,
  submitter_name     VARCHAR,
  submitter_category VARCHAR,
  submission_kind    VARCHAR CHECK (submission_kind IS NULL OR submission_kind IN
                       ('event','event_update','event_delete','comment','comment_update','comment_delete',
                        'causal_link','causal_link_update','causal_link_delete',
                        'entity_relation','entity_relation_update','entity_relation_delete')),
  payload_json       VARCHAR,
  staging      VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')),  -- NULL = live
  staging_note VARCHAR,
  -- DEFAULT keeps the current visitor INSERT working after rebuild: that statement
  -- does not name created_by. The loader seeds act-system-import before any restore.
  created_by VARCHAR NOT NULL DEFAULT 'act-system-import', updated_by VARCHAR, verified_by VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, verified_at TIMESTAMPTZ
);

-- price_bars (raw candles: ticker, interval, ts_ms, close, source, fetched_at) is machine-loaded
-- market data, not editorial content, and is left unchanged (no audit block).

-- Indexes (single-column, for point lookups; PK/UNIQUE indexes already exist automatically)
-- r5: movers start_at / end_at indexes restored. They were left out in r2-r4 because of DuckDB bug
-- duckdb/duckdb#20246 (a secondary index on a referenced parent broke UPDATEs of that parent). With no
-- foreign keys in r5 that no longer applies.
CREATE INDEX idx_movers_start_at        ON movers (start_at);          -- movers by time range
CREATE INDEX idx_movers_end_at          ON movers (end_at);
CREATE INDEX idx_price_move_start       ON price_move (start_at);      -- price events by time range
CREATE INDEX idx_verified_mover         ON verified (id_mover);        -- verifications of one mover
CREATE INDEX idx_edges_from             ON edges (from_id);            -- outgoing edges / cites of a node
CREATE INDEX idx_edges_to               ON edges (to_id);              -- group members, movers of a price_move, actors' movers
CREATE INDEX idx_pending_status         ON pending_submissions (status);
CREATE INDEX idx_pending_submitter      ON pending_submissions (submitter_id);
-- staging: no index. Almost every row is NULL (live), so a filter staging IS NULL is not selective and
-- DuckDB would scan anyway; the tables are a few hundred to a few thousand rows.

-- ---------------------------------------------------------------------------
-- LOAD ORDER (parents before children)
--   0. Create tables in the order above.
--   1. actors: act-system-import ("System import", entity_type 'system', tags ['system']) first, with
--      created_by = act-system-import (created_by is NOT NULL; D12); then the agent rows
--      act-market-hound ("Market Hound") and act-shiny-coin ("Shiny Coin"), tags ['agent']; then the
--      sheet actors. created_by: "Market Hound" -> act-market-hound, "Shiny Coin" -> act-shiny-coin,
--      blank -> act-system-import.
--   2. movers
--   3. event_groups
--   4. price_move        (mark_for_delete = DELETE -> staging = 'delete'; row kept; scratch column N ignored)
--   5. sources           (one row per sheet source id; duplicate URLs allowed)
--   6. verified
--   7. edges             (all old links, DELETE -> staging = 'delete', plus 387 cites edges from old sources)
--   8. pending_submissions (copy from the live table if any rows exist; not in the sheet)
--   9. Validate (replaces FKs): every audit *_by id exists in actors; every verified.id_mover exists
--      in movers; every edges.from_id/to_id exists in the table named by its *_type.
--
-- WIPE ORDER (children before parents; run each statement in autocommit, NOT inside one BEGIN..COMMIT)
--   1. pending_submissions
--   2. edges
--   3. verified
--   4. sources
--   5. price_move
--   6. event_groups
--   7. movers
--   8. actors
--   (r5 has no foreign keys, so the order no longer matters for correctness.)
--   Recommended for a rebuild: drop EVERY object dynamically, then recreate (see r4-work/reset_rebuild.py).
--
-- LOADER NOTE: with no foreign keys, the current store's DELETE + INSERT upsert by id works again,
-- but it can leave orphans, so edits should be followed by the validation checks.
-- ---------------------------------------------------------------------------
