# Handoff — Market Movers Timeline

Snapshot for the next agent or reviewer. GitHub `main` is the source of truth. This file describes the live site plus the work on the PR that closes #123, #47, #48, and #27. #2, #76, #172, #134, #135, and #88 are already on `main`.

## Live site and data

- Public site: https://marketmoverstimeline.com/
- Health: https://marketmoverstimeline.com/api/health (liveness). Dataset counts: https://marketmoverstimeline.com/api/health?deep=1
- Dataset: `datasetSource` is `v3`. MotherDuck database `market-movers-db`.
- Counts from `/api/health?deep=1` on 24 Dec 2026: 267 movers, 267 verified, 255 price moves, 22 event groups, 228 actors, 435 sources, 1547 edges. `price_bars` held 7814 closed bars. Live build `v1.0.0+00080-vkt`.
- Public reads keep only `staging IS NULL` and hide an edge whose other end is not live.
- Times in the API stay UTC ISO. Charts, axes, event times, and timestamps shown to readers use US Eastern, with `ET` next to the time.
- Privacy (P0, #1): Karin's trades, holdings, stop levels, and personal coin positions must never appear on the public site, in published sheets, or in any file served from it.

The live 16 Dec 2026 BTC dip (`mov-20261216-btc-dips-42450-lowest-since-5-dec`) is a member of `grp-dec-btc-slide-42450` with the ETF outflow `mov-20261217-us-spot-btc-etf-outflow-streak`. Live `triggered_by` edges today run from `price_move` to `mover`. Live data has no `contributes_to` edges yet. Until the sheet adds those causal links, selecting that dip reaches its member drivers through event-group membership.

## Architecture

- Client: React 19, Vite, Tailwind CSS v4, TypeScript. Landing chart is vendored Lightweight Charts 5.4.0.
- Server: Node HTTP + SSE (`server.ts`). Public dataset: `server/site-dataset.ts` maps live v3 rows with `mapV3ToDataset`.
- Store: DuckDB locally / in CI, MotherDuck in production (`server/duckdb-store.ts`). Schema: `db/schema-v3.sql`. Loader: `server/v3-sheet-loader.ts`.
- Chart window: today ±7 US Eastern days, or that span centred on a deep-linked event outside it. A reader selection also stretches the window to linked earlier causes (#176).
- Chart header: ticker search, BTC overlay toggle, SMA 50, EMA 20, SMA 200, and a volume histogram in a pane below price. SMA 50 needs 50 daily bars, EMA 20 needs 20, SMA 200 needs 200. Volume uses real Coinbase/Yahoo candle volume. The Volume toggle is hidden when every loaded bar has null or zero volume. SMA and EMA stay drawn when the BTC overlay is on, rebased to the same percent axis as the primary series. Indicator availability follows the primary series daily bars and stays put when the BTC overlay toggles. The URL stores `ticker`, `indicators`, `overlay`, Filters `range` when it is not `all`, and `?event=`. Back/forward restore that view. Unresolved search keystrokes do not enter history, and an unknown URL ticker falls back to the default series. Landing auto-select `replaceState`s the chart ticker, including BTC-USD, so Back from a search restores the original landing series. A history ticker with no bars falls back to the event ticker or BTC-USD. Filters Asset still overrides a followed `?event=` ticker.
- Event list: #178 is merged and live (build `00080-vkt`). A resizable side panel lists compact one-line rows (US Eastern time · ticker · short text). The panel width is remembered across reloads. A narrow screen uses a collapsible bottom sheet. A chart tap selects the nearest dot from the pointer-up point. Dots closer than about 3px render as a cluster chip. A non-empty search plots matching markers. The event detail panel still shows long text, sources, verification, and comments. A reader selection also lists earlier causes under **Led up to this**. Future events on the plot use a hollow marker; a future forecast adds Expected. A future start plots whatever its severity. A `?event=` deep link plots and selects that event even when Key Movers would hide it as a quiet row.
- Public routes: `GET /api/market/graph`, `GET /api/market/stream`, `GET /api/health`, `GET /api/v3/movers`, `/api/v3/event-groups`, `/api/v3/edges`, `/api/v3/sources`, `/api/v3/price-moves`, `/api/v3/verified`, `/api/v3/movers/:id/verification`, `GET /api/market/prices`, `GET /api/market/tickers`.
- `GET /api/v2/movers` and `POST /api/v2/import` return HTTP 404. Operator JSON writes (`/api/market/import`, sync, reset) are gone. Full sheet rebuilds use `npm run reset:v3`. Incremental sheet upserts use `npm run sync:v3`.

Sources are keyed by sheet id. Duplicate URLs are allowed (#175). `db/schema-v3.sql` no longer marks `sources.url` UNIQUE. Production still has the previous unique-URL rows until the next `reset:v3`. This handoff does not reload production.

## Sheet to MotherDuck reload

Do not run a production rebuild until Karin says go. Token values stay in the environment. Names only below.

`V2_SHEET_ID` must be a **separate** spreadsheet that holds only the public tabs (`movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`) and no personal rows. A public Google share exposes every tab (#1).

Export those seven tabs as CSV named `movers.csv`, `verified.csv`, `price_move.csv`, `event_groups.csv`, `actors.csv`, `links.csv`, and `sources.csv`, or pass the sheet id.

```bash
# Preview parsing and checks. Writes nothing.
npm run reset:v3 -- --dir <folder> --dry-run
npm run reset:v3 -- --sheet-id <SHEET_ID> --dry-run

# Local file. Rebuilds into a temp file and replaces the original only after checks pass.
npm run reset:v3 -- --dir <folder> --db ./data/market_movers.duckdb

# Production MotherDuck. Requires MOTHERDUCK_TOKEN in the environment.
# Unset DUCKDB_PATH so a local path cannot be confused with prod.
env -u DUCKDB_PATH npm run reset:v3 -- --sheet-id <SHEET_ID> --db md:market-movers-db --i-really-mean-prod
```

`--sheet-id` may be omitted when `V2_SHEET_ID` is set. MotherDuck targets (`md:…` or `motherduck:…`) are refused unless `--i-really-mean-prod` is passed. The token is read only from `MOTHERDUCK_TOKEN` and is never printed. The MotherDuck path clones prod to a timestamped backup, builds and validates a local DuckDB file, copies that file into a temp MotherDuck database, swaps only after checks pass, and restores prod from the backup if any step fails. `price_bars` (including `volume`) and `pending_submissions` still come from the current prod DB. A non-null stored volume is never overwritten with null or 0. Blank sheet rows are skipped and the skip count is printed on both a real run and `--dry-run`. The backup database is kept; its name is printed. Full runbook: `docs/DEPLOYMENT.md` Option A5.

## Incremental sheet sync

`npm run sync:v3` uses the same sheet source, parsing, privacy guard, and blank-row skip as `reset:v3`. It upserts only new or changed rows matched by sheet id, leaves unchanged rows untouched, and never drops or recreates tables. `price_bars` (including `volume`) and `pending_submissions` are not written. Rows marked `staging=delete` are soft-retired; touching edges are also marked `delete` so they are not public, even when the sheet leaves those edges live. A later identical sync leaves the retired rows unchanged. Each table prints inserted / updated / unchanged / retired / skipped-blank. `--dry-run` reports those counts without writing. A failed write rolls back. Default `--db` is `DUCKDB_PATH`, otherwise `:memory:`. MotherDuck still requires `--i-really-mean-prod`. Local and CI never open prod from `MOTHERDUCK_TOKEN` alone (#135). Do not run a production sync until Karin says go.

```bash
# Preview incremental changes. Writes nothing.
npm run sync:v3 -- --dir <folder> --dry-run
npm run sync:v3 -- --sheet-id <SHEET_ID> --dry-run

# Local file that already has the v3 tables.
npm run sync:v3 -- --dir <folder> --db ./data/market_movers.duckdb

# Production MotherDuck. Requires MOTHERDUCK_TOKEN. Only after Karin says go.
env -u DUCKDB_PATH npm run sync:v3 -- --sheet-id <SHEET_ID> --db md:market-movers-db --i-really-mean-prod
```

Daily closed BTC-USD bars: `docs/DEPLOYMENT.md` Option A6 (`npm run backfill:bars`). MotherDuck backfill requires `--prod`.

## Environment variable names

Never commit `.env` files or keys.

`ENVIRONMENT`, `GEMINI_API_KEY` (also `MODEL_API_KEY`, `API_KEY`), `PORT`, `HOST`, `NODE_ENV`, `APP_URL`, `DISABLE_HMR`, `MOTHERDUCK_TOKEN`, `MOTHERDUCK_DB`, `DUCKDB_PATH`, `MMT_ALLOW_PROD`, `V2_SHEET_ID`, `VITE_CLERK_PUBLISHABLE_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`.

Backend selection (#135, #193): an explicit `DUCKDB_PATH` always wins. Production MotherDuck (`market-movers-db`) is allowed strictly when `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`) — `K_SERVICE` alone never grants prod access because AI Studio previews also run on Cloud Run. When `K_SERVICE` is set and `ENVIRONMENT` is unset, the server logs a clear error and exits non-zero. Outside prod, point `MOTHERDUCK_DB` at a timestamped clone created with `npm run db:clone` (`market-movers-db-YYYYMMDD-HHMMSS[-<tag>]`) or snapshot locally with `npm run db:clone -- --to ./data/dev.duckdb`; if `MOTHERDUCK_TOKEN` is set without `MOTHERDUCK_DB` or `DUCKDB_PATH`, startup auto-selects the newest timestamped clone (falling back to `:memory:` if none exists) and warns in logs, `/api/health`, and a dismissible read-only non-prod UI banner. Cloning stays on the CLI; there is no HTTP clone route. List/prune clones with `npm run db:clones` (`--prune` requires `--keep` or `--older-than`). `/api/health` reports `environment` alongside `db.database`. Startup logs the active environment, resolved backend, and database name; the token is never printed. Public reads (#134) strip email addresses from served text, sources, and name fields; ordinary creator and verifier display names stay public. Stored rows stay verbatim.

## CI, QC, and merge

- CI (`.github/workflows/ci.yml`): `verify` runs `typecheck`, `lint`, `test:coverage`, and `build`. `e2e` runs Playwright (`npm run test:e2e`) and the Clerk e2e step. `docker-build` runs `docker build .` with the repo Dockerfile and `.dockerignore` (no push, no secrets, no deploy). `npm run build` typechecks `tsconfig.build.json` (production sources only). `npm run typecheck` still typechecks Playwright configs and tests.
- Coverage gates: at least 90% lines, 80% branches, 88% functions on `server/**` and `src/lib/**`.
- Audit Metsuke QCs the PR. Big Boss merges. No agent merges from this handoff's authoring PR unless that process has already changed on `main`.
- `AGENTS.md` still records the earlier rule that Big Boss reviews and Karin merges. Follow the process Karin has currently assigned.

## Open GitHub issues by priority

Labels on many issues are empty. Priority below follows the labels that exist, then the remaining open work.

### P0

- #1 Keep Karin's personal trades, holdings and stop levels off the public site.

### P1

- #2 Show future events on the plot, flagged as scheduled or predicted. Merged on `main` via PR #183: future events use a hollow marker, future forecasts add a dashed ring and an Expected label, a Today line marks now, and the price line stops at the last real close with a flat dashed carry-forward.
- #9 Research Online fails: Gemini API key quota exhausted.

### Chart, UAT, and public site

- #172 Chart header remainder: SMA 50, EMA 20, volume, and URL persistence. Merged on `main` via PR #181.
- #173 Wishlist: hidden feedback mode, click any element to leave a note.
- #177 is closed. PR #178 merged the resizable side panel, compact rows, and pointer-up tap hit-test, and that layout is live on build `00080-vkt`.
- #62 / #63 / #64 are addressed on `main` via PR #182: phone ledger stacks, the network pans and pinch-zooms, search plots matching markers, and compact rows open to wrap the verbatim short title. Vague stored titles stay a data fix; the UI does not rewrite movers text.
- #76 e2e: search with no matches. Merged on `main` via PR #183.
- QC after #182 at 360px: signed-out header keeps Add Event on screen, and tapping the first chart dot selects that event. Marker centres stay inside the plot so a bottom-edge close remains tappable.
- #78 SEO follow-ups after #77.

### Data, privacy, and v3 cleanup

- #107 is closed. The site already reads v3 only. The remainder is #123.
- #123 Remove `MMT_READ_V3` flag and v2/JSON read path after v3 cutover. Closed by the current PR once merged: JSON writes, `import:v2`, and `POST /api/v2/import` are removed.
- #134 Strip email addresses from served verified data (`/api/v3/verified`). Closed by the current PR once merged.
- #135 Local runs must never touch prod: `DUCKDB_PATH` should win over `MOTHERDUCK_TOKEN`. Closed by the current PR once merged.
- #147 Later: evaluate TradingView MCP / open-source repo as a finer-grained price source. Parked.
- #175 Loader merges sources by URL, losing per-event labels. Closed by the current PR once merged. Production reload is a later go.
- #176 Selected event: show its linked earlier causes even outside the chart window. Closed by the current PR once merged.
- #86 v2 importer follow-ups from #85 QC.
- #88 Docs: record 19 Dec rebuild schema decisions. Closed by the current PR once merged: `docs/SCHEMA.md` now documents the v3 `staging` / `staging_note` block, the six audit columns, zero foreign keys, and cascade-to-edges (D14).

### Persistence, auth, and older backlog

- #47 DuckDB / MotherDuck persistence layer. Closed by the current PR once merged: closed bars stay in DuckDB / MotherDuck, the open tail is fetched as a delta, and `/api/health` reports `db.counts`.
- #48 Clerk visitor auth. Closed by the current PR once merged: public reads stay open, visitor writes queue in `pending_submissions`, and unauthenticated mutations return HTTP 401.
- #27 Add authentication to mutating `/api/market/*` endpoints. Closed by the current PR once merged. The retired JSON import, sync, and reset routes return HTTP 404.
- #20 Durable storage for in-app events (and later likes/comments).
- #19 Sync source URL resets on Cloud Run restart: persist it.
- #17 Admin columns (Added by / Checked by / Added-updated NY time) and a four-eyes gate on data push.
- #36 Schema v17 and sheet importer. Largely superseded by v3; confirm before closing.
- #37 Dataset backfill: Short Descriptions, Event Roles, Groups, and Cloudflare CEO rows.
- #40 Interactive Chart v2: zoom detail, inline expand card, Group spans and future events.
- #41 Multi-ticker overlay picker, benchmark toggles and ticker-anchored events.
- #42 Chart v2 cutover, legacy SVG retirement and architecture docs (ADR-008/009).
- #31 Track P0 test suite (#28/#29) behaviour changes and follow-up guards.
- #21 Blog section the team can post to.
- #12 Add a README.md. README exists; close after a docs check.
- #11 Remove the leftover "Sam's 2025 in money" template. Template leftovers are already removed; close after a repo check.

## Backlog notes

- After #175 merges, a later `reset:v3` is required before production stores one source row per sheet id. Do not reload prod as part of the code PR.
- After #176 merges, add sheet `triggered_by` or `contributes_to` links for the 16 Dec dip drivers if group membership is not the intended public cause list.
