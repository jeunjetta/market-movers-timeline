# Market Movers Timeline: rebuild schema decisions (r5, 19 Dec 2026)

> Frozen log of the v3 schema rebuild (D1–D15). New data rules go in `docs/DESIGN_CHOICES.md` as ADRs.

Nothing has been applied to the live database, the sheet or the repo.
Final schema: v3-rebuild-draft-r5.sql (earlier: r3). Data checked against /workspace/sc27/final.xlsx (19 Dec 06:10 AEDT).

## Karin's decisions (recorded)

- **D1: show every name publicly, bots and humans alike.** Agents are real actor rows: keep act-market-hound "Market Hound", add act-shiny-coin "Shiny Coin", both tagged 'agent'. is_public is dropped (no code uses it). created_by / verified_by map to these actor ids: "Market Hound" -> act-market-hound, "Shiny Coin" -> act-shiny-coin.
- **D2 A:** blank created_by is filled with act-system-import ("System import", tag 'system'). created_by is NOT NULL on every table except actors (see open item 1).
- **D3 A:** id_verifier dropped. verified_by holds the verifier actor (act-market-hound on all 209 rows).
- **D4 (replaced):** rows are no longer dropped. mark_for_delete = DELETE becomes staging = 'delete' (soft delete).
- **D5 A:** tags VARCHAR[] on actors; entity_type kept.
- **D6 A:** context_title and context_at on cites edges.
- **D7 A:** sources.publisher added (domain from the URL).
- **D8 A:** all importer edge types plus cites, skew mixed, verified/source node kinds, shape CHECKs.
- **D9 A:** event_groups.start_at and end_at NOT NULL.
- **NEW staging columns:** on every table except price_bars, staging VARCHAR CHECK (staging IS NULL OR staging IN ('new','review','edit','delete','archive')) and staging_note VARCHAR, placed just before the six audit columns. NULL means live. Public reads filter staging IS NULL. No index on staging: almost all rows are NULL, so the filter is not selective. The sheet's price_move column N "staging" (Karin's scratch column) is not loaded.

## Formerly open for Karin (all resolved)

1. **RESOLVED by D12:** actors.created_by is NOT NULL. (Original question: actors.created_by cannot be NOT NULL.) The first actor row has no existing actor to point at, and DuckDB rejects a row that references itself on insert (tested). r3 leaves actors.created_by nullable; only act-system-import is NULL. Options:
   - A. **(recommended)** Accept actors.created_by nullable; it is NULL only on act-system-import.
   - B. Set act-system-import.created_by to another actor (e.g. the operator row), which then needs its own creator: a loop with no clean start.
2. **RESOLVED by D12:** agent/system actors use entity_type 'system'. (Original question: actor entity_type for the new rows.) act-shiny-coin and act-system-import were loaded with entity_type 'system' (allowed by the CHECK). Options: 'system' **(recommended)**, or 'organisation'.
3. **RESOLVED by D14:** deletes always cascade to edges, soft or hard. (Original question: soft-deleted price_move and public reads.) The one staging='delete' price_move (pm-20261207-btc-24h-4) has both its links marked delete too, so nothing dangles publicly today. Rule to confirm: when a node is set to staging='delete', its edges should be set to 'delete' as well. Options: yes, enforce in the loader/editor **(recommended)**; or public edge reads also exclude edges whose endpoints are not live.

## Technical note (no decision needed unless Karin objects)

- idx_movers_start_at from r2 is not created in r3. With it, DuckDB bug #20246 makes UPDATE of a mover fail with a foreign key error (verified references movers), so setting movers.staging or editing a mover would fail. Without it, staging updates succeed on every table (tested). start_at range filters are cheap at this size.

## Later decisions (19 Dec, recorded by Big Boss)

- **D10 (Karin, 6:23 AM):** clean slate. Rows marked DELETE were deleted from the sheet this once; from now on rows are marked staging='delete', never removed.
- **D11 (Karin, 6:25 AM):** no foreign keys on created_by / updated_by / verified_by. The loader checks those ids exist in actors.
- **D12 (Karin, 6:40-6:45 AM): ZERO foreign keys in the whole database.** The last one, verified.id_mover -> movers(id), is removed. The loader validates every reference: audit ids in actors, verified.id_mover in movers, edges.from_id/to_id in the table named by their *_type. movers gets idx_movers_start_at and idx_movers_end_at (safe now; supersedes the technical note above). actors.created_by is NOT NULL (open item 1 settled in r5). Agent/system actors use entity_type 'system' (open item 2 settled).
- **D13 (Karin, 6:39 AM):** reset script drops every object (tables, indexes, views, sequences, macros), recreates the schema from the final script and loads the sheet. Backs up and restores price_bars and pending_submissions.
- **D14 (Karin, 7:00 AM): deletes ALWAYS cascade to edges, soft or hard.** Setting a node to staging='delete' sets its edges to 'delete'; hard-deleting a node removes its edges. With no foreign keys, the loader and reset script do this themselves, with tests for both (open item 3 settled).
- **D15 (19 Dec 2026, Karin):** audit columns named updated_by/updated_at (not edited_*).
- **QC gates (Audit Metsuke, 6:55 AM), required before any reload:** the new loader keeps the P0 privacy guard from the current importer (#80, #83, #81 cases), with existing privacy tests carried over unchanged; tests show the loader rejects orphan edges and live edges pointing at a row marked delete (a load failure, not a warning).
- **Sheet tidy (Code Ninja, ~6:28 AM):** mark_for_delete removed; every tab ends with staging, staging_note (blank = live). staging_shinycoin_events tab kept as reference only, never loaded; its rogue record is left alone.
- **Repo plan:** ADR-010 in docs/DESIGN_CHOICES.md + SCHEMA.md/GLOSSARY.md updates; then schema DDL, new loader, reset script, prod rebuild on redboxie (Karin's go; done when verified = 209, price_move = 174, sources = 298, edges = 1,352), as sub-issues of #47.

## Later decisions (24 Dec 2026)

- **Sources keyed by sheet id (#175, Code Ninja):** the v3 loader no longer collapses `sources` by URL. Each sheet source row keeps its own id and label. Duplicate URLs are allowed. `db/schema-v3.sql` drops `UNIQUE` on `sources.url`. Production is not reloaded in that change; the next `reset:v3` applies it.
- **Selected event causes (#176):** selecting an event lists earlier live causes linked by `triggered_by` or `contributes_to`, and earlier members of the event groups that contain it. The chart window stretches to include those events. See ADR-017.

## Later decisions (30 Dec 2026)

- **Preserve `price_bars.volume` on reset; skip blank sheet rows (#201, Code Ninja):** `reset:v3` snapshots and restores `price_bars.volume`. The loader skips blank rows and reports the skip count, including on `--dry-run`. See ADR-022. No schema change. Production is not reloaded in that change.
- **Incremental sheet sync (#204, Code Ninja):** `npm run sync:v3` upserts new or changed rows from the same public tabs as `reset:v3`. Unchanged rows stay untouched. `staging=delete` rows are soft-retired and touching edges are marked `delete`, including a live sheet edge whose other end is already retired. A later identical sync leaves those retired rows unchanged. The command never drops tables or writes `price_bars`. See ADR-023. No schema change. Production is not synced in that change.
