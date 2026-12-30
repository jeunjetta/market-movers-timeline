# Deployment & GitHub Source-of-Truth Runbook

**Canonical Repository:** `https://github.com/jeunjetta/market-movers-timeline`

## GitHub as Source of Truth (AI Studio + Bot PRs + Cloud Run)
1. **Branch & PR Flow:** Keep `main` protected and always merge changes (human edits, AI Studio syncs, or Grok bot PRs) via Pull Request. `.github/workflows/ci.yml` automatically runs `npm run typecheck`, `npm run lint`, `npm run test:coverage`, `npm run build`, Playwright, and `docker build .` on every PR and on pushes to `main`.
2. **Syncing AI Studio → GitHub:** After editing in AI Studio, use AI Studio's top-bar **GitHub Sync / Push** button to commit workspace changes to `jeunjetta/market-movers-timeline` (the sandbox shell itself does not hold your GitHub token).
3. **Syncing GitHub → Cloud Run (Automated via `cloudbuild.yaml` — Canonical Prod Deploy Path):** Production deploys go exclusively through GitHub PRs → `main` → Cloud Build (`/cloudbuild.yaml`) → Cloud Run `marketmoverstimeline` in `asia-southeast1` (do **not** use AI Studio Publish for live production). `ENVIRONMENT=prod` is configured on Cloud Run `marketmoverstimeline` so production connects to MotherDuck `market-movers-db` (see ADR-025 / #193). If `K_SERVICE` is set and `ENVIRONMENT` is unset, the server logs a clear error and exits non-zero.
4. **Pulling Bot PRs back into AI Studio:** After merging a Grok bot PR on GitHub, pull/sync from GitHub in AI Studio before making new edits here so both stay in lockstep.

---

Choose the workflow based on whether you are **only updating market data** or **changing application code**.

| What Changed? | Rebuild / Redeploy Needed? | Recommended Path |
| --- | --- | --- |
| New daily rows in the public v3 spreadsheet | **No** code rebuild; run `sync:v3` or `reset:v3` after Karin says go | **Path A1: v3 sheet reload** |
| Adding 1–5 events or researching breaking news | **No** (queued for review) | **Path A2: In-App Add / Research** |
| Replacing the bundled master spreadsheet permanently on Cloud Run | **Yes** (bakes updated file into image) | **Path A3: Bundled Seed Update** |
| Any UI, chart, server, or logic change (`.ts`/`.tsx`/`.css`) | **Yes** | **Path B: Code Update Deployment** |

> **Important Cloud Run Persistence Note (\*):**
> Cloud Run containers use an **ephemeral local filesystem**. The live timeline reads MotherDuck. Visitor proposals, comments, and link suggestions go to `pending_submissions` and do not change the published timeline. Use **Path A1 (`reset:v3`)** for published sheet updates.

---

## Path A: Data-Only Updates

### Option A1 — v3 sheet reload (`npm run reset:v3`)
1. Keep `V2_SHEET_ID` pointed at a **separate** spreadsheet that holds only the public tabs (`movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`) and no personal rows (#1).
2. Preview with `npm run reset:v3 -- --sheet-id <SHEET_ID> --dry-run`.
3. Rebuild production only after Karin says go, using Option A5 below.
4. Open browsers pick up the new rows on the next SSE poll of `/api/market/stream`.
   - *Tip*: Coinbase BTC-USD candles refresh automatically without a sheet reload.

### Option A2 — Quick In-App Addition (queued for review)
1. Click **+ Add Event** in the top bar:
   - **Research Online**: Ask about a breaking event → Gemini searches the web → review extracted date, impact, actors, and causal links → **Propose**. Signed-in visitors queue a row in `pending_submissions`; the published timeline does not change until a moderator approves it.
   - **Manual Entry**: Enter event details + optional BTC price / 1h / 24h moves + causal links, then **Submit for review**.
2. Visitor proposals do not change the published timeline.

### Option A3 — Retired bundled JSON seed
The public site no longer boots from `data/market_graph.json`. Published events come from the v3 database. Use Option A5 to reload the sheet.

### Option A4 — Retired v2 sheet import
`npm run import:v2` and `POST /api/v2/import` are removed (#123). `GET /api/v2/movers` and `POST /api/v2/import` return HTTP 404. Reload the seven public tabs with `npm run reset:v3` (Option A5). After a successful v3 read, `GET /api/health?deep=1` includes `db.counts`.

### Option A5 — v3 reset-and-rebuild (`npm run reset:v3`)

Applies `db/schema-v3.sql`, loads the seven v2 tabs with the v3 loader, restores `price_bars` (including `volume`) and `pending_submissions`, and fails if post-load checks fail. Blank sheet rows are skipped and the skip count is printed, including on `--dry-run`. Default target is `:memory:`. A local file is rebuilt into a temp file and replaced only after those checks pass; a failed run leaves the original file unchanged. MotherDuck (`md:market-movers-db` or `motherduck:market-movers-db`) is refused unless `--i-really-mean-prod` is passed; the token is read only from `MOTHERDUCK_TOKEN`. The MotherDuck path clones prod to a timestamped backup database, builds and validates a local temporary DuckDB file (same schema, loader, and checks), copies that file into a temp MotherDuck database, swaps only after checks pass, and restores prod from the backup if any step fails. `price_bars` and `pending_submissions` still come from the current prod DB. The backup database is kept and its name is printed; remove it manually later. Do not run the prod rebuild until Karin says go (#92).

```bash
npm run reset:v3 -- --dir <folder> --dry-run
npm run reset:v3 -- --sheet-id <SHEET_ID> --dry-run
npm run reset:v3 -- --dir <folder> --db ./data/market_movers.duckdb
npm run reset:v3 -- --dir <folder> --pending-csv pending.csv --no-price-bars

# Production MotherDuck. Only after Karin says go. MOTHERDUCK_TOKEN must already be in the environment.
env -u DUCKDB_PATH npm run reset:v3 -- --sheet-id <SHEET_ID> --db md:market-movers-db --i-really-mean-prod
```

### Option A7 — v3 incremental sheet sync (`npm run sync:v3`)

Upserts new or changed rows from the same seven public tabs as `reset:v3` into an existing v3 database. Parsing, the privacy guard, and blank-row skip are shared with the reset loader. Unchanged rows stay untouched. `staging=delete` rows are soft-retired and touching edges are marked `delete`, including a live sheet edge whose other end is already retired. A later identical sync leaves those retired rows unchanged. The command never drops or recreates tables and never writes `price_bars` or `pending_submissions`. `--dry-run` prints per-table inserted / updated / unchanged / retired / skipped-blank counts without writing. A failed write rolls back. Default `--db` is `DUCKDB_PATH`, otherwise `:memory:`. MotherDuck requires `--i-really-mean-prod`. Do not run a production sync until Karin says go.

```bash
npm run sync:v3 -- --dir <folder> --dry-run
npm run sync:v3 -- --sheet-id <SHEET_ID> --dry-run
npm run sync:v3 -- --dir <folder> --db ./data/market_movers.duckdb

# Production MotherDuck. Only after Karin says go. MOTHERDUCK_TOKEN must already be in the environment.
env -u DUCKDB_PATH npm run sync:v3 -- --sheet-id <SHEET_ID> --db md:market-movers-db --i-really-mean-prod
```

### Option A6 — stored daily BTC-USD bar backfill (`npm run backfill:bars`)

Inserts missing closed Coinbase `1d` BTC-USD candles into `price_bars` from 2026-09-01 UTC through the last completed UTC day. Today's open candle is not stored, because a row is never rewritten. Existing rows, `1h` bars, `6h` bars, and other symbols stay as they are. A second run inserts 0.

`DUCKDB_PATH`, when set, selects that local file (or `:memory:`) and `MOTHERDUCK_TOKEN` is not used. With `DUCKDB_PATH` unset, `MOTHERDUCK_TOKEN` selects MotherDuck, and the script refuses to connect unless `--prod` is passed. The token is never printed. `--dry-run` prints `fetched`, `inserted`, and `skipped` without writing.

```bash
# Preview production. MOTHERDUCK_TOKEN must already be in the environment.
env -u DUCKDB_PATH npm run backfill:bars -- --prod --dry-run

# Write missing daily bars to production.
env -u DUCKDB_PATH npm run backfill:bars -- --prod
```

### Option A8 — Dev & Test MotherDuck clones (`npm run db:clone` / `npm run db:clones`) (#193)

Production MotherDuck (`market-movers-db`) is allowed **only** when `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`). Non-production environments (`dev`, `test`, `pre-prod`) never touch `market-movers-db`.

```bash
# 1. Create a zero-copy timestamped MotherDuck clone (named market-movers-db-YYYYMMDD-HHMMSS[-<tag>])
npm run db:clone -- --tag dev
npm run db:clone -- --tag test
npm run db:clone -- --tag test --dry-run

# 2. Or snapshot production to a local .duckdb file for offline dev/testing
npm run db:clone -- --to ./data/dev.duckdb

# 3. List timestamped clones (newest first)
npm run db:clones

# 4. Safely prune old clones (requires an explicit --keep <N> or --older-than <days> flag every time)
npm run db:clones -- --prune --keep 5 --dry-run
npm run db:clones -- --prune --older-than 14 --dry-run
npm run db:clones -- --prune --keep 5
```

- Test bots should run `npm run db:clone -- --tag test`, point `MOTHERDUCK_DB` at the printed clone name, and record `environment` from `GET /api/health` plus `db.database` from `GET /api/health?deep=1` in test reports so developers can reproduce bugs against the exact snapshot.
- If `MOTHERDUCK_TOKEN` is set in non-prod without `MOTHERDUCK_DB` or `DUCKDB_PATH`, startup auto-selects the newest timestamped clone (or falls back to `:memory:`), logs a warning, and shows a dismissible non-prod banner with a 1-click **Copy `MOTHERDUCK_DB=<name>`** button.
- `market-movers-db` and `*_backup_*` databases are never overwritten or deleted by `db:clone` or `db:clones`.

### Visitor auth (Clerk)

Public `GET` routes and the timeline stay open with no login wall. `POST`, `PATCH`, and `DELETE` under `/api/market/*` require a verified Clerk session. Proposals, comments, and causal-link suggestions are stored in `pending_submissions` with the verified user id, email, name, and optional category. They do not change the published timeline. Retired JSON import, sync, and reset routes return HTTP 404.

In the [Clerk dashboard](https://dashboard.clerk.com), enable Google, GitHub, and email + password for the application. The header uses Clerk's modal for those methods. The signed-in category menu writes `unsafeMetadata.category`. An email-alert opt-in is not part of this version.

| Variable | Where it lives | Notes |
| --- | --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Build env and/or Cloud Run runtime env | Public `pk_…` key. Vite inlines it when it is present at `npm run build`. If the image was built without it, set it on the Cloud Run service; the browser reads `GET /api/auth/config`. |
| `CLERK_PUBLISHABLE_KEY` | Cloud Run runtime env (optional) | Same public key, used only when the Vite variable is unset. |
| `CLERK_SECRET_KEY` | Secret Manager → Cloud Run | Server-only `sk_…` key. Never commit it, pass it with `--set-env-vars`, log it, or return it. `/api/health?deep=1` exposes only `authConfigured: true/false`. |

```bash
gcloud run deploy <YOUR_SERVICE_NAME> \
  --source . \
  --project <YOUR_GCP_PROJECT_ID> \
  --region <SUPPORTED_REGION_EG_asia-southeast1> \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,VITE_CLERK_PUBLISHABLE_KEY=<pk_...>" \
  --update-secrets "GEMINI_API_KEY=<YOUR_SECRET_NAME>:latest,CLERK_SECRET_KEY=<YOUR_CLERK_SECRET>:latest"
```

Local `npm run dev`, `npm run test:e2e`, and the `verify` job start with both keys unset. The chart still loads. Protected writes return HTTP 401 until a key is configured. The unit suite uses an in-process auth stub that production ignores, including when `AUTH_TEST_STUB=1` is set. `npm run test:e2e:clerk` is the exception. That step runs when repository secrets `CLERK_PUBLISHABLE_KEY_TEST` and `CLERK_SECRET_KEY_TEST` are both development keys. When they are missing, it prints `skipped: Clerk test secrets not set` and does not open Clerk. It does not print the keys or write them into the repo or the Cloud Run service.

---

## Path B: Code Updates (UI, Logic, Dependencies, Config)

### 1. Pre-Deploy Verification (Required Before Every Code Deploy)
Run from the repo root:
```bash
npm run typecheck
npm run lint
npm run test:coverage
npm run build
```
- Confirm `npm run build` succeeds cleanly (produces `dist/`).
- Spot-check locally via `npm run dev` on port `3000`:
  - `GET /api/health` returns HTTP 200 with `ok: true`, `status: "ok"`, `environment`, and `buildVersion`. It does not read the v3 dataset or MotherDuck.
  - `GET /api/health?deep=1` returns HTTP 200 with `ok: true`, `datasetSource: "v3"`, and the expected `marketEventsCount`. A failed v3 read returns HTTP 503 with `ok: false` and `status: degraded`.
  - Chart, Search + `Zoom`, `Reset`, Network Graph modes, and `+ Add Event` all work cleanly.

### 2. Deploy to Cloud Run

#### Option B1 — GitHub PR → `main` → Cloud Build (Production)
1. Confirm `ENVIRONMENT=prod` is set on Cloud Run service `marketmoverstimeline` (`asia-southeast1`) before merging PRs containing #193. The server refuses to start on Cloud Run when `ENVIRONMENT` is unset.
2. Push/sync changes to a branch on GitHub, open a PR against `main`, wait for CI (`verify` + `e2e`) and review, then merge to `main`.
3. Cloud Build (`cloudbuild.yaml`) builds `Dockerfile` and deploys to `marketmoverstimeline` while preserving existing Cloud Run env vars and Secret Manager mounts.

#### Option B2 — Manual CLI (`gcloud`, emergency or staging)
The root `Dockerfile` builds `dist/` and starts `npm start` (`tsx server.ts`) on `PORT=8080` (`NODE_ENV=production`).
```bash
gcloud run deploy <YOUR_SERVICE_NAME> \
  --source . \
  --project <YOUR_GCP_PROJECT_ID> \
  --region <SUPPORTED_REGION_EG_asia-southeast1> \
  --allow-unauthenticated \
  --set-env-vars "ENVIRONMENT=prod,NODE_ENV=production,VITE_CLERK_PUBLISHABLE_KEY=<pk_...>" \
  --update-secrets "GEMINI_API_KEY=<YOUR_SECRET_NAME>:latest,CLERK_SECRET_KEY=<YOUR_CLERK_SECRET>:latest,MOTHERDUCK_TOKEN=<YOUR_MD_SECRET>:latest"
```
*(Never commit `.env` or API keys to Git.)*

### 3. Post-Deploy Smoke Check
1. Open `https://<your-custom-domain>/api/health` — verify HTTP 200, `ok: true`, `status: "ok"`, `environment`, and `buildVersion`. This liveness check does not read the v3 dataset or MotherDuck.
2. Open `https://<your-custom-domain>/api/health?deep=1` — verify HTTP 200, `ok: true`, `datasetSource: "v3"`, `hasApiKey: true`, and `marketEventsCount > 0`. A failed v3 read returns HTTP 503 with `ok: false` and `status: degraded`. Metsuke post-deploy smoke checks and reload checks read these dataset-count fields.
3. Open the app in a browser (and on tablet/mobile) and verify:
   - Live Coinbase BTC curve renders full-width on load (`Real Coinbase candles (...)`).
   - Filtering + **Zoom** + **Reset** works cleanly.
   - Published events come from the v3 database. A sheet reload uses `npm run reset:v3` after Karin says go.
4. Open `https://<your-custom-domain>/api/health?deep=1` and check the `db` block (DuckDB / MotherDuck price-bar store, issue #47):
   - `db.backend` is `motherduck` when `MOTHERDUCK_TOKEN` is mounted from Secret Manager (`duckdb-memory` / `duckdb-local` otherwise) and `db.connected` is `true`.
   - `db.barCount` grows after `/api/market/prices` requests; `db.error` appears only when `connected` is `false` and never contains the token. A failed connection never takes the site down: prices keep working from the in-memory cache and the connection is retried after about a minute.
   - The first MotherDuck connection after a cold start downloads the `motherduck` DuckDB extension (needs outbound internet from Cloud Run). The `Dockerfile` uses `node:22-bookworm-slim` (glibc), which `@duckdb/node-api` supports natively.
   - When the v3 read succeeds, `db.counts` lists live row counts for `movers`, `verified`, `price_move`, `event_groups`, `actors`, `edges`, and `sources`. A failed count query leaves the rest of `/api/health?deep=1` intact.
   - `POST /api/v2/import` returns HTTP 404.
