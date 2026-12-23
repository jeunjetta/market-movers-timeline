# Project Tasks — Completed & Outstanding

## Completed

### Data Ingestion & Real Market Feed

- [x] Multi-sheet spreadsheet ingestion (`server/seed-market-data.ts`, `server/market-graph-store.ts`) parsing all 193 rows (`Sep 2026 – Jan 2028`) and exact `1h`/`24h` moves (`raw: false`).
- [x] Canonical entity graph model: 66 `EntityProfile` entries (People, Organisations, Regulators, Market Groups), 32 `EntityRelation` links, and 23 curated causal event edges.
- [x] Real continuous Coinbase Exchange BTC-USD candle feed (`server/btc-price-feed.ts`): `6h` quarter candles + `1h` recent 14-day candles, disk cache (`data/btc_candles_cache.json`), 30-min refresh, and spreadsheet quote blending.
- [x] Live SSE sync (`GET /api/market/stream`), `fs.watch` file reload, CSV/XLSX/JSON upload (Merge/Replace), and remote Auto-Sync Feed URL polling.
- [x] Gemini online event research (`POST /api/market/research`) with Google Search grounding and 1-click add-to-graph with causal link suggestions.
- [x] Multi-ticker cached price feed (#38): curated ticker registry (`GET /api/market/tickers`), `GET /api/market/prices` (Coinbase / Yahoo Finance / FRED `DGS10` fallback, single-flight cache, 24 h stale-on-error), and pure carry-forward % / point-delta rebase helpers (`src/lib/price-normalization.ts`). Chart wiring follows in #40/#41.
- [x] **Stored daily BTC-USD backfill (#136)**: `npm run backfill:bars` inserts missing Coinbase `1d` candles from 2026-09-01 UTC through the last closed UTC day into `price_bars`. A second run inserts 0. Finer bars and other symbols stay unchanged. `DUCKDB_PATH` overrides `MOTHERDUCK_TOKEN`. MotherDuck requires `--prod`.

### Timeline, Graph & UI

- [x] Dark gunmetal chrome theme (blue-grey surfaces, steel indigo `#2546A6`, crimson `#BE123C`; no green or teal in chrome; no orange or yellow).
- [x] Dual synchronized views: **Compare** (split Timeline + Network), **Timeline** (Chart + Vertical Feed), **Network** (Focused / People & Orgs / Causal Chains), and **Ledger** (searchable full table).
- [x] Signal-over-noise filtering (**Key Movers** default, **Major Shocks**, **All Rows**), **Storyline Lenses** with 4-step **Crux Summaries**, and synonym-expanded semantic search.
- [x] Tablet/mobile-safe chart layout: zero-overlap numbered catalyst pins (`1`–`6`), full-sentence readout bar, clickable full-sentence legend, and enlarged architectural graph cards with visible dates.
- [x] **Landing price chart (#150)**: Replace the SVG price chart with vendored TradingView Lightweight Charts 5.4.0. Drag, wheel and pinch zoom, crosshair, ET labels, short-text markers, and range bands. Default window stays today ±7 US Eastern days.
- [x] **Chart follows search and ticker (#171)**: The landing chart fetches the selected or searched ticker, updates the heading and series label, restores BTC on clear, and shows an empty state when that asset has no bars. A non-default Asset keeps its series after a later search. Selecting an event switches the chart to that event's ticker; a non-BTC event overlays BTC-USD as percent change from the window start. The chart header toggle turns that overlay off and on, and stays hidden on BTC. An event with no ticker keeps the current series.
- [ ] **Chart header and indicators (#172)**: Slim header above the plot now holds the ticker search and a 200-day SMA toggle, computed from loaded daily bars and disabled under 200 bars. Still open: SMA 50, EMA 20, volume, and URL persistence.
- [x] **Short text on cards and charts (#148)**: Event cards, the feed, the selected-event banner, chart markers and tooltips, and network labels show `short_text`. A card, row, or banner expands inline to `long_text`. The ledger and detail panel keep the long text.
- [x] **Forecast flag and source labels (#139)**: `movers.is_forecast` loads from sheet column Q. A future forecast shows an Expected badge. A past forecast with a verified row shows the verified outcome and no badge; a past forecast with none shows Outcome pending and no badge. Each event shows its own source-row label, falling back to the URL-shared title only when that citation has none.
- [x] Chart zoom & preset fixes: auto-select event on `Zoom (N)`, dedicated scheduled-window canvas with **Back to Live BTC** banner, non-squished presets, 1-tap **Reset** button, unambiguous axis dates, and non-clipping edge ticks.
- [x] **Landing window follow-up (#149 / #157)**: A `?event=` deep link outside today ±7 ET centres that same span on the linked event. A plain `/` load selects the latest event inside the window, or none when the window is empty.
- [x] **Declutter landing controls (#143)**: Title, network, then chart. Range, event type, and asset sit in one unboxed `Filters ▾` menu. The page-load clock stays frozen. A plain `/` selects the latest event at or before that clock, else the earliest upcoming event, else nothing.
- [x] **Network landing window (#166)**: The Knowledge & Causal Network uses the same today ±7 ET window and selected event as the chart. A plain `/` never defaults to Sep/Oct ECB rows. The view fits visible cards, and short labels wrap to the card width.
- [x] **Selection re-centres chart and network**: Clicking an event in the Ledger, network, or chart updates `?event=` and moves both windows onto that event without a reload.
- [x] Dynamic `liveCutoffMs` & rolling presets derived from the latest real Coinbase candle timestamp, plus `Esc` key close on the `+ Add Event` modal.
- [x] **US Eastern display (#106)**: ET is the default; the ET/UTC/Sydney toggle stays. Chart axes (`formatAxisDate`) and graph date nodes use the US Eastern calendar day. Ledger CSV follows the selected zone (default ET) and keeps a UTC column. Public APIs still return UTC ISO. Sydney labels use `Australia/Sydney`, so the abbreviation is AEST or AEDT for that instant.
- [x] **v3 dataset map (#103)**: `mapV3ToDataset` turns live v3 rows into the timeline dataset. Severity is `potential_impact`, category is `movers.type`, and event groups stay a separate filter. The public read uses this map (#107).
- [x] **v3 read flag (#104)**: `MMT_READ_V3` selected the site dataset in `server/site-dataset.ts`. Removed in #107.
- [x] **v3 read cutover (#107)**: `/api/market/graph`, the SSE init payload, and `/api/health` read live v3 rows only. A failed v3 read returns HTTP 503 and does not fall back to JSON. `GET /api/v2/movers` is gone (HTTP 404). `submitter_email` and `staging_note` stay off public routes. Operator JSON writes (import, sync, reset) and `POST /api/v2/import` remain until #123.
- [x] **v3 public names (#105)**: The timeline dataset carries creator display names and the latest verification (verifier name, conclusion, confidence). Earlier checks are expandable and do not repeat the latest check. A tied `verified_at` uses the higher id in both the mapper and the store lookup. Null or email-like names show as `Unknown`. Clerk ids and emails stay off the UI.
- [x] GitHub Actions CI workflow (`.github/workflows/ci.yml`) checking `typecheck`, `lint`, unit tests with coverage, `build`, Playwright tablet/mobile UI regression (`npm run test:e2e`), and the Clerk comment sign-in modal (`npm run test:e2e:clerk`) on all PRs and pushes to `main`.
- [x] **v2 sheet import (`npm run import:v2`)**: Loads the seven public tabs into DuckDB (`server/v2-sheet-importer.ts`, `scripts/import-v2-sheet.ts`). `POST /api/v2/import` stays disabled (HTTP 503) until `V2_IMPORT_ADMIN_TOKEN` is set; on Cloud Run that token comes from Secret Manager. `GET /api/health` includes `db.v2Counts`. The sheet must be a separate public spreadsheet with only those tabs (issue #1). Runbook: `docs/DEPLOYMENT.md` Option A4.
- [x] **Clerk visitor auth (#48)**: Public `GET` routes stay open. `POST`/`PATCH`/`DELETE /api/market/*` require a verified Clerk session (`server/auth.ts`). Event proposals, comments, and causal-link suggestions are stored in `pending_submissions` with verified user id, email, name, and optional category, and do not change the published timeline. Import, sync, and reset require `publicMetadata.role = operator`. `CLERK_SECRET_KEY` is Secret Manager only and is not returned by `/api/health` (`authConfigured` only). The header shows Sign in / Sign up, or a user button plus one category menu, when `VITE_CLERK_PUBLISHABLE_KEY` is set. Unset keys leave local dev and CI on the anonymous chart.
- [x] **Comment sign-in (#65)**: On an event, **Sign in to continue** opens the Clerk sign-in modal and sends Google / GitHub back to that same event (`?event=`). The draft is kept in `sessionStorage` keyed by event id, restored after sign-in, and cleared after a successful post (`src/lib/comment-draft.ts`). `npm run test:e2e:clerk` clicks that button and expects the Clerk modal when `CLERK_PUBLISHABLE_KEY_TEST` and `CLERK_SECRET_KEY_TEST` are both set, and otherwise skips.

---

## Outstanding Backlog

### P0 — Automated Testing (High Priority)

- [x] **Unit tests for ingestion (`tests/market-seed.test.ts`)**: Verify `parseEventsSheetRows` handles `%` strings (`raw: false`), avoids matching prior-close price headers for `1h`/`24h`, and parses multi-sheet player/edge workbooks.
- [x] **Unit tests for analytics (`tests/graph-analytics.test.ts`)**: Cover `matchesEventSearch` synonym expansion (`cryptography`, `RSI`, `RSA`, `quantum`, `AI hack`), `isEventMatchingSignal` thresholds, `formatAxisDate` edge spans (no `"Feb 7, 21"` ambiguity), `traceCausalChain`, and `discoverPotentialRelationships`.
- [x] **Unit tests for store & price merge (`tests/market-store.test.ts`)**: Cover `addEvent`, `deleteEvent`, `addEdge`, `addEntityRelation`, CSV/XLSX merge vs replace deduplication, and `mergeRealCandlesWithSheetPrices` fallback behavior.
- [x] **Playwright UI & responsive regression tests (`tests/market-ui.spec.ts`)**: Run against the built production server at tablet (`720×900`) and mobile (`390×844`) to verify zero overlapping pin/legend labels, search + `Zoom (1)` on the scheduled Cloudflare event, `Reset` restoration, the Last updated header, and all 3 Network graph modes. The ECharts 6 `?chart=v2` spike (`tests/chart-v2.spec.ts`) adds touch-zoom, ET-tick, docked-card and accessible-mirror checks at both viewports (see `docs/ECHARTS_V2_SPIKE.md`).

### P1 — Production Persistence & Daily Operations

- [ ] **DuckDB (in progress) / MotherDuck price-bar store (#47, tracer bullet)**: `server/duckdb-store.ts` persists closed price bars and serves closed historical windows without calling Coinbase / Yahoo / FRED; `/api/health` reports `db` and, when the query succeeds, `db.v2Counts`. The seven v2 tables load through `npm run import:v2` (Option A4 in `docs/DEPLOYMENT.md`). Public live v3 reads are served at `/api/v3/movers`, `/api/v3/event-groups`, `/api/v3/edges`, `/api/v3/sources`, `/api/v3/price-moves`, `/api/v3/verified`, and `/api/v3/movers/:id/verification` (UTC ISO times, display names only). Still to do under #47: delta fetch of the open tail, `events` / `causal_links` / `pending_submissions` tables (after #36) and the ADR.
- [ ] **Durable storage for Cloud Run**: Persist `market_graph.json` mutations to Firestore or Google Cloud Storage (GCS) so events added via the UI or uploaded spreadsheets survive Cloud Run scale-to-zero restarts.
- [ ] **Environment-configured default feed URL**: Add optional `MARKET_FEED_URL` and `MARKET_FEED_REFRESH_MINUTES` env vars so new Cloud Run revisions auto-sync from a live Google Sheet CSV on cold start without manual reconfiguration.

### P2 — Security, Polish & Codebase Hygiene

- [x] **Protect write endpoints for public hosting (#48)**: Clerk session checks on `POST`/`PATCH`/`DELETE /api/market/*`. Anonymous requests return HTTP 401. Visitor submissions go to `pending_submissions`. Import, sync, and reset stay available to operator accounts. `GET` routes stay public.
- [x] **Remove legacy starter-template files**: Clean up unused `sam-2025-year-in-money` template code (`contracts/`, `pipeline/`, `story/`, `src/ask/`, `src/chapters/`, legacy `tests/*.test.ts`, root `PLAN.md`/`DECISIONS.md`/`PROGRESS.md`, and unused `/api/ask`, `/api/ingest/*`, `/api/agent/*` routes in `server/index.ts`), and update `package.json` `name`/`description`.
- [ ] **Export snapshot**: Add 1-click export of the current filtered timeline/graph as CSV or JSON backup directly from the Ledger/Sync UI.
