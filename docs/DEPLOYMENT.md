# Deployment & GitHub Source-of-Truth Runbook

**Canonical Repository:** `https://github.com/jeunjetta/market-movers-timeline`

## GitHub as Source of Truth (AI Studio + Bot PRs + Cloud Run)
1. **Branch & PR Flow:** Keep `main` protected and always merge changes (human edits, AI Studio syncs, or Grok bot PRs) via Pull Request. `.github/workflows/ci.yml` automatically runs `npm run typecheck`, `npm run lint`, `npm run test:coverage`, and `npm run build` on every PR and on pushes to `main`.
2. **Syncing AI Studio → GitHub:** After editing in AI Studio, use AI Studio's top-bar **GitHub Sync / Push** button to commit workspace changes to `jeunjetta/market-movers-timeline` (the sandbox shell itself does not hold your GitHub token).
3. **Syncing GitHub → Cloud Run (Automated via `cloudbuild.yaml`):** In Google Cloud Console → **Cloud Build → Triggers → Create trigger**, connect `jeunjetta/market-movers-timeline` (`^main$` branch) with **Cloud Build configuration file (`/cloudbuild.yaml`)**. It auto-creates the Artifact Registry repo if needed, builds `/Dockerfile`, and deploys straight to the existing `marketmoverstimeline` service in `asia-southeast1` (clearing AI Studio's `/bin/sh` command override so `Dockerfile`'s `npm start` runs, while preserving `GEMINI_API_KEY` and both `marketmoverstimeline.com` / `marketmoverstimeline.ai.studio` domain mappings).
4. **Pulling Bot PRs back into AI Studio:** After merging a Grok bot PR on GitHub, pull/sync from GitHub in AI Studio before making new edits here so both stay in lockstep.

---

Choose the workflow based on whether you are **only updating market data** or **changing application code**.

| What Changed? | Rebuild / Redeploy Needed? | Recommended Path |
| --- | --- | --- |
| New daily rows in Google Sheets / hosted CSV | **No** (if Auto-Sync Feed is linked) | **Path A1: Live Auto-Sync Feed** |
| Adding 1–5 events or researching breaking news | **No** (instant live update via UI)* | **Path A2: In-App Add / Research** |
| Replacing the bundled master spreadsheet permanently on Cloud Run | **Yes** (bakes updated file into image) | **Path A3: Bundled Seed Update** |
| Any UI, chart, server, or logic change (`.ts`/`.tsx`/`.css`) | **Yes** | **Path B: Code Update Deployment** |

> **Important Cloud Run Persistence Note (\*):**
> Cloud Run containers use an **ephemeral local filesystem**. Runtime writes to `data/market_graph.json` (from `+ Add Event`, file upload, or adding links) update all open browsers immediately via SSE, **but will reset to the baked-in seed spreadsheet when the Cloud Run instance scales to zero or restarts**. Until durable storage (Firestore/GCS) is added (see `docs/TASKS.md`), use **Path A1 (Live Auto-Sync Feed)** for daily updates or **Path A3** to make spreadsheet updates permanent across restarts.

---

## Path A: Data-Only Updates

### Option A1 — Live Auto-Sync Feed (Best for Daily Spreadsheet Updates, Zero Redeploys)
1. In Google Sheets, click **File → Share → Publish to web**, choose your events sheet and **Comma-separated values (.csv)**, and copy the published `https://...output=csv` URL.
2. Open the live MarketMoversTimeline app → click **+ Add Event** → switch to the **Live Data Sync** tab.
3. Paste the CSV URL into **Auto-Sync Feed URL**, set refresh interval (e.g., `60` minutes), and click **Save & Sync Now**.
4. **Daily workflow going forward**: Just add rows to your Google Sheet. The server polls automatically, merges new rows (deduplicated by `date + shortLabel`), and pushes updates live to connected browsers over `/api/market/stream`.
   - *Tip*: Coinbase BTC-USD candles refresh automatically every 30 minutes without any action needed.

### Option A2 — Quick In-App Addition or CSV/XLSX Upload (Immediate, Ephemeral on Cloud Run)
1. Click **+ Add Event** in the top bar:
   - **Research Online**: Ask about a breaking event → Gemini searches the web → review extracted date, impact, actors, and causal links → click **Add to Timeline & Graph**.
   - **Manual Entry**: Enter event details + optional BTC price / 1h / 24h moves + causal links.
   - **Import Spreadsheet**: Upload a `.csv`, `.xlsx`, or `.json` file in **Merge** (keeps existing events/links) or **Replace** mode.
2. Changes broadcast immediately to all open browser tabs via SSE.

### Option A3 — Permanently Bake an Updated Master Spreadsheet into Cloud Run
Use this if you do not use a live Google Sheet URL and want your new spreadsheet to survive Cloud Run cold starts:
1. Replace the seed file in the repo:
   `public/assets/aistudio/Crypto_and_Stock_Market_event_timeline___players_22e005c6`
2. Either delete `data/market_graph.json` (so it regenerates cleanly on boot) **or** bump `CURRENT_SCHEMA_VERSION` in `server/market-graph-store.ts` (e.g., `3` → `4`).
3. Verify locally (`npm run dev`, confirm event count at `GET /api/health`), then deploy using **Path B (Step 2)** below.

### Option A4 — v2 sheet import (`npm run import:v2`)

Loads the seven public v2 tabs (`movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`) into DuckDB. This does not replace Path A1; the live timeline feed and the v2 tables are separate.

**Privacy (#1):** the Google visualization CSV fetch works only when the spreadsheet is shared publicly, and that share exposes **every** tab. `V2_SHEET_ID` must be a **separate** spreadsheet that contains only those public tabs and no personal rows or other tabs. Do not point it at a workbook that also holds personal trading data.

```bash
# Preview parsing, privacy checks, and foreign keys without writing
npm run import:v2 -- --dry-run --sheet-id <SHEET_ID>

# Same, using V2_SHEET_ID from the environment
npm run import:v2 -- --dry-run

# Write into the configured DuckDB / MotherDuck database
npm run import:v2 -- --sheet-id <SHEET_ID>

# Import CSV files named movers.csv, verified.csv, price_move.csv, and so on
npm run import:v2 -- --dir <folder>
```

`POST /api/v2/import` is fail-closed. Leave `V2_IMPORT_ADMIN_TOKEN` unset and every request gets HTTP 503. To enable the endpoint on Cloud Run, mount that variable from **Secret Manager** (same pattern as `GEMINI_API_KEY` and `MOTHERDUCK_TOKEN`). Do not bake the token into the image or pass it with `--set-env-vars`. `GET /api/v2/movers` stays public and read-only. After a successful import, `GET /api/health` includes `db.v2Counts` for the seven tables when the count query succeeds.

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
  - `GET /api/health` returns `ok: true` and expected `marketEventsCount`.
  - Chart, Search + `Zoom`, `Reset`, Network Graph modes, and `+ Add Event` all work cleanly.

### 2. Deploy to Cloud Run

#### Option B1 — From AI Studio (Easiest)
1. Click **Publish / Deploy** in AI Studio.
2. **Critical**: Select the **same Google Cloud Project** and **same Cloud Run service & region** where your custom domain mapping is configured (e.g., `asia-southeast1` or another Domain-Mapping-supported region). Deploying to a different project or unsupported region will not update your custom-domain app.

#### Option B2 — From CLI (`gcloud`)
The root `Dockerfile` builds `dist/` and starts `npm start` (`tsx server.ts`) on `PORT=8080` (`NODE_ENV=production`).
```bash
gcloud run deploy <YOUR_SERVICE_NAME> \
  --source . \
  --project <YOUR_GCP_PROJECT_ID> \
  --region <SUPPORTED_REGION_EG_asia-southeast1> \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production" \
  --update-secrets "GEMINI_API_KEY=<YOUR_SECRET_NAME>:latest"
```
*(If using a plain env var instead of Secret Manager, pass `--set-env-vars "NODE_ENV=production,GEMINI_API_KEY=..."`. Never commit `.env` or API keys to Git.)*

To enable `POST /api/v2/import` on that service, add the admin token from Secret Manager. Omit it to keep the endpoint disabled (HTTP 503):

```bash
  --update-secrets "GEMINI_API_KEY=<YOUR_SECRET_NAME>:latest,V2_IMPORT_ADMIN_TOKEN=<YOUR_V2_IMPORT_SECRET>:latest"
```

### 3. Post-Deploy Smoke Check
1. Open `https://<your-custom-domain>/api/health` — verify `ok: true`, `hasApiKey: true`, and `marketEventsCount > 0`.
2. Open the app in a browser (and on tablet/mobile) and verify:
   - Live Coinbase BTC curve renders full-width on load (`Real Coinbase candles (...)`).
   - Filtering + **Zoom** + **Reset** works cleanly.
   - If you use an Auto-Sync Feed URL (Path A1), re-enter it in **Live Data Sync** after a fresh revision restart (until `MARKET_FEED_URL` env persistence is implemented).
3. Open `https://<your-custom-domain>/api/health` and check the `db` block (DuckDB / MotherDuck price-bar store, issue #47):
   - `db.backend` is `motherduck` when `MOTHERDUCK_TOKEN` is mounted from Secret Manager (`duckdb-memory` / `duckdb-local` otherwise) and `db.connected` is `true`.
   - `db.barCount` grows after `/api/market/prices` requests; `db.error` appears only when `connected` is `false` and never contains the token. A failed connection never takes the site down: prices keep working from the in-memory cache and the connection is retried after about a minute.
   - The first MotherDuck connection after a cold start downloads the `motherduck` DuckDB extension (needs outbound internet from Cloud Run). The `Dockerfile` uses `node:22-bookworm-slim` (glibc), which `@duckdb/node-api` supports natively.
   - When the v2 tables are present, `db.v2Counts` lists row counts for `movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, and `sources`. A failed count query leaves the rest of `/api/health` intact.
   - `POST /api/v2/import` returns HTTP 503 until `V2_IMPORT_ADMIN_TOKEN` is mounted from Secret Manager (Option A4).
