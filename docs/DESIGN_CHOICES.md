# Design Choices & Architecture Decisions (ADRs)

## System Overview

```
Browser (React 19 SPA)
  ├─ src/App.tsx                        — Workspace shell (Compare / Timeline / Network / Ledger)
  ├─ src/components/MarketTimeline.tsx  — Coinbase BTC chart, 1h/24h histogram, lenses, search, feed
  ├─ src/components/CausalGraphView.tsx — Interactive SVG architectural-card knowledge graph
  ├─ src/components/EventDetailPanel.tsx— Event dossier, local +/-5d BTC window, compare & link tools
  ├─ src/components/EventsLedgerView.tsx— Full sortable/filterable spreadsheet ledger
  └─ src/components/ResearchAndAddModal.tsx — Online Gemini research, manual entry, CSV/XLSX import, feed sync
          │  REST (/api/market/*) + Live SSE (/api/market/stream)
          ▼
Node Full-Stack Server (server.ts → server/index.ts)
  ├─ server/site-dataset.ts       — Public timeline read: live v3 rows only (`/api/market/graph`, SSE init)
  ├─ server/market-graph-store.ts — Operator JSON file (import, sync, reset). Not the public read.
  ├─ server/seed-market-data.ts   — Multi-sheet XLSX/CSV ingestion, canonical entity profiles & causal edges
  ├─ server/btc-price-feed.ts     — Real Coinbase Exchange BTC-USD candle fetcher + disk cache
  └─ server/market-research.ts    — Gemini web-grounded event research & extraction
```

---

## Architecture Decision Records

**Recording rule.** Every data-definition or calculation decision is recorded in this file as an ADR, the same way as the records below.

### ADR-001: Dark Gunmetal Chrome Palette
- **Context**: The finance timeline template used loud orange/yellow styling; later Karin asked for darker, richer chrome with no green or teal in page chrome.
- **Decision**: Page chrome sits on one blue-grey scale: canvas `#1E242C`, surfaces `#252C36` / `#2A313B`, light text, steel indigo primary buttons (`#2546A6`) with lighter and darker tints, and crimson `#BE123C` kept as-is. Chrome tokens live in `src/lib/chrome-palette.ts` and `src/index.css`. No orange or yellow anywhere. Charts and data series (price lines, up/down moves, markers, edge types) may use any colours that read on the dark background, including green. `tabular-nums` stays on prices, percentages, and dates.
- **Consequences**: Chrome stays free of green and teal. Data palettes stay independent and are contrast-checked against the dark surfaces. Triggered and competes edges, the loss token, and category swatches keep crimson `#BE123C`. Network negative metrics use `#FDA4AF` because `#BE123C` on `#252C36` is 2.24:1; `#BE123C` remains the chrome loss token. Category labels use chrome ink so the restored crimson swatches stay readable. Selected catalyst number badges pick gunmetal `#1E242C` or white from the category fill so the numeral stays at least 4.5:1. Disabled controls use muted text on the raised surface instead of opacity, so those pairs also stay at 4.5:1.

### ADR-002: Real Continuous Coinbase Exchange BTC-USD Candles
- **Context**: Plotting BTC solely from sparse event-row prices produced jagged approximations that hid true drawdown trajectories.
- **Decision**: Fetch real continuous candles directly from `https://api.exchange.coinbase.com/products/BTC-USD/candles` (`6h` granularity from Sep 1, 2026 to 14 days ago; `1h` granularity for the latest 14 days), cache to `data/btc_candles_cache.json`, refresh every 30 minutes, and merge with exact event-row spreadsheet quotes.
- **Consequences**: Accurate hourly precision during sharp shocks (e.g., Dec 1–7 cryptography selloff) with graceful offline fallback to cached candles or spreadsheet quotes if Coinbase is unreachable.

### ADR-003: Exact Spreadsheet Ingestion (`raw: false` + Header Exclusion)
- **Context**: SheetJS (`xlsx`) defaults to `raw: true`, turning `-13.90%` into `-0.139`, and naive substring header matching (`'1h'`) accidentally matched `'BTC price at the time (prior 1h close)'`.
- **Decision**: Parse sheets with `{ defval: '', raw: false }` and explicit `exclude` header filters (`exclude: ['price', 'coinbase']`). Support multi-sheet workbooks (Events sheet, Players/Entities sheet, Edges sheet) with deduplication on `date|shortLabel`.
- **Consequences**: Exact `1h` and `24h` move percentages match the user's spreadsheet to two decimals; dropping in updated spreadsheets works without manual pre-formatting.

### ADR-004: Zero-Overlap Tablet-First Timeline Chart
- **Context**: Inline SVG text callouts overlapped and truncated to 3–4 words on split-screen tablets and smaller devices.
- **Decision**: Replace inline SVG text boxes with collision-free numbered catalyst pins (`1`–`6`, enforced ≥38px apart), paired with:
  1. A full-sentence live readout bar directly above the chart, and
  2. A clickable full-sentence **Key Catalysts** list directly beneath the SVG.
  For windows with zero historical BTC points (future scheduled events), replace the empty dollar grid with a hatched scheduled timeline track, auto-select the matched event on `Zoom`, and show a 1-tap **Back to Live BTC** banner.
- **Consequences**: Complete readability on phones, split-screen tablets, and wide monitors with zero clipped text.

### ADR-005: Architectural Card Knowledge Graph
- **Context**: Force-directed circular blobs created unreadable hairballs and looked informal.
- **Decision**: Render crisp architectural cards (`244×80` / `264×88` for events with dates in the card header, `226×70` for entities, `216×66` for dates) across three clean structured modes: **Focused Neighborhood**, **People & Orgs**, and **Causal Chains**, plus pan/zoom and click-to-inspect.
- **Consequences**: Dates, actors, and causal arrows remain legible without overlapping nodes; easy to trace upstream triggers and downstream cascades.

### ADR-006: Signal-Over-Noise Filtering & Semantic Search
- **Context**: Raw spreadsheets contain ~193 rows including running commentary/rumors that visually clutter the BTC curve; natural queries like `"cryptography"` or `"RSI"` missed rows phrased as `"PQC"`, `"lattice"`, or `"P=BQP"`.
- **Decision**: Default to **Key Movers** mode (hides commentary unless accompanied by ≥5% 24h or ≥2% 1h move) with 1-click toggles for **Major Shocks** and **All Rows**. Add **Storyline Lenses** with 4-step **Crux Summaries** and synonym-expanded search (`SEARCH_SYNONYM_GROUPS`).
- **Consequences**: Users immediately see what moved the market and can isolate specific narratives (e.g., the Dec 1–5 Cryptography & AI scare) in one click.

### ADR-007: Live Real-Time Updates via SSE & File Watchers
- **Context**: Dataset is updated frequently (daily spreadsheet edits, manual additions, AI research additions, or auto-sync feeds).
- **Decision**: `MarketGraphStore` persists to `data/market_graph.json`, watches both `market_graph.json` and the attached spreadsheet with `fs.watch`, polls optional remote feed URLs, and broadcasts updates over Server-Sent Events (`GET /api/market/stream`).
- **Consequences**: Open browser sessions update live without refreshing. *(Trade-off on Cloud Run: local disk is ephemeral across container restarts; see `docs/DEPLOYMENT.md` and `docs/TASKS.md`.)*

### ADR-008: MotherDuck / DuckDB Persistence Layer
- **Context**: The in-memory price cache and JSON file store (`data/market_graph.json`) do not scale for historical price bars or survive Cloud Run restarts. A durable, queryable store is needed for closed price bars, catalysts, verifications, and the causal knowledge graph.
- **Decision**:
  1. **Cloud database**: MotherDuck Cloud with database name `md:market-movers-db`. Local and test runs default to `:memory:` DuckDB; opt into local file persistence with `DUCKDB_PATH`.
  2. **Environment variable handling**: `MOTHERDUCK_TOKEN` (from env or Google Secret Manager) selects MotherDuck Cloud; `MOTHERDUCK_DB` overrides the database name (default `market-movers-db`); `DUCKDB_PATH` selects local file when no token is set. **The token is never logged, serialized, or exposed in `/api/health` or client bundles**—all error messages pass through `redactSecrets()`.
  3. **OLAP batch-write design**: A single Read-Write Duckling connection handles all writes. Inserts use batched `UNNEST` / `INSERT ... SELECT` for efficiency. A v2 reload replaces `verified` rows for each incoming `id_mover` in one transaction, then inserts the sheet rows, so a new `created_at` does not leave the old row beside it.
  4. **Logical foreign keys**: Referential integrity is enforced by application code and integration tests rather than strict DuckDB `FOREIGN KEY` constraints, improving MotherDuck Cloud write throughput.
  5. **Graph query strategy**: Use `WITH RECURSIVE` CTEs with `list_contains()` cycle protection for multi-hop traversals on MotherDuck Cloud. The vertex/edge table layout (`movers`, `price_move`, `actors`, `event_groups` as vertices; `links` as directed edges) is 100% compatible with DuckPGQ for local graph queries, but DuckPGQ (a community extension) does not run server-side on MotherDuck Cloud.
  6. **Cloud-supported extensions**: Leverage `fts` (full-text search on `short_text`/`long_text`), `json` (structured metadata), `parquet` (bulk export/import), and `excel` (spreadsheet ingestion) which are available on MotherDuck Cloud.
  7. **Delta-fetch for `price_bars`**: Subsequent fetches only request bars newer than the latest stored timestamp per ticker, falling back gracefully to full fetch if the DB is empty or disconnected.
- **Consequences**: Historical price bars are durable and queryable without hitting upstream APIs. The schema supports future features (community submissions after Clerk auth #48, multi-ticker correlation analysis) while remaining compatible with local DuckPGQ graph algorithms. See `docs/SCHEMA.md` for full DDL, environment variable reference, and example queries.

### ADR-010: v3 rows mapped onto the timeline dataset
- **Context**: The site dataset still comes from the spreadsheet JSON feed. T5 (#103) adds a pure mapper so live v3 rows can become that dataset. Karin confirmed Code Ninja's field map.
- **Decision**: `src/lib/v3-dataset-map.ts` maps live rows only. Severity is `movers.potential_impact` (`high` / `medium` / `low` / `unknown`); a null value becomes `unknown` and the UI hides that badge. Severity is never derived from a price percent. Category is `movers.type` as-is. `event_groups` stay a separate grouping filter. Moves are `price_delta_pct` of live `price_move` rows linked by `triggered_by`, plus BTC 1h and 24h percents from `price_bars` at the mover time; missing bars stay null and the UI hides empty values. `whoBenefits` is its own field from `movers.who_benefits`, not `perceived_impact_pathway` plus `skew` (#120). `isCommentary` comes from `movers.is_commentary`. The UI shows `whoBenefits` next to `perceived_impact_pathway`; `skew` on live `involves` edges stays an extra signal. Status is the latest live `verified.conclusion`, or `unverified`. Creator and verifier display names are public (D1, #105); a null or email-like name becomes `Unknown`, never an id or email. The latest live check shows verifier name, conclusion and confidence. Earlier live checks are expandable and do not repeat the latest check. When two live checks share `verified_at`, the higher id is latest, in both the mapper and the store lookup. Verification times stay UTC on the API and display in US Eastern. Sydney labels use `Australia/Sydney` and the abbreviation Intl returns for that instant.
- **Consequences**: The mapper does no I/O. `/api/market/graph`, the SSE init payload, and `/api/health` always serve this mapped dataset (#107). A failed v3 read returns HTTP 503 and does not fall back to the JSON file. `MMT_READ_V3` is no longer read. Event spot prices and 1h/24h moves read stored `BTC-USD` bars merged per UTC day: hourly bars when that day has them, otherwise 6-hour, otherwise daily. A day keeps one interval, so a daily bar is not drawn beside hourly bars. Bars after the read clock are dropped, and an event after that clock is not a chart point. A database that only has daily bars still prices events. The chart curve blends those points with the Coinbase `6h`/`1h` series (ADR-002). Coinbase staying down leaves the stored-bar points in place.
- **Amendment (#107)**: Code Ninja overrode the empty `entityRelations` list, then overruled the type map. A live mover-to-mover edge is a graph edge and a live actor-to-actor edge is an entity relation. Both keep the v3 `type` unchanged as `type` and as `label` (`in_response_to` stays `in_response_to`, `other` stays `other`). A negative skew does not change the type. A live actor-to-mover edge adds the actor to that event's `entities`, which is the involves link the network view draws. An edge is omitted when either end is not live. `other` and any v3 type without its own stroke use neutral slate (`#475569`). Event ids stay the v3 mover ids; old `evt-` links are not redirected. One shared poller re-reads v3 every 60 seconds and the SSE stream sends `update` only when that payload changes. The poller stops when no client is connected.

### ADR-015: Short text on cards, charts, and the network
- **Context**: Karin asked in #148 to cut long mover copy off the chart, the selected-event banner, the event cards, the feed, and the network graph.
- **Decision**: Those surfaces show `movers.short_text` verbatim. Chart markers and tooltips, and network labels and tooltips, stay on that short text. A card, feed row, or selected-event banner click, tap, Enter, or Space expands the verbatim `long_text` inline (`aria-expanded`). The ledger table and the event detail panel keep the long text. If `short_text` is missing, the short label is `long_text` truncated at a word boundary with an ellipsis. Movers text is not rewritten.
- **Consequences**: The landing chart, its markers, and its tooltips stay compact. Readers expand a banner or row, or open the detail panel, for the full sentence.

### ADR-013: Landing chart window and default event
- **Context**: #149 / #157 set the landing chart to the US Eastern calendar day ±7 days. Audit Metsuke's QC of #157 found two follow-ups: a `?event=` deep link stretched that window instead of centring it, and a plain `/` load still auto-selected the 3 Dec NSA event even when that row sat outside the window.
- **Decision**: The default window is `defaultChartWindow(now)`: 00:00 ET seven Eastern days back through 23:59:59 ET seven Eastern days ahead, frozen at page load. When a `?event=` id resolves to an event outside that window, `chartWindowIncludingEvent` replaces it with `defaultChartWindow(eventMs)`, so the linked event's Eastern day sits in the middle of a matching ±7 day span. An event already inside the landing window leaves the window unchanged. A plain `/` load with no `?event=` selects `defaultLandingEventId`: the latest event at or before the page-load clock inside the default window, else the earliest upcoming event in that window, else no selection. The landing page reads as title, network, then chart. Range, event type, and asset sit in one unboxed `Filters ▾` menu on the right of the chart header.
- **Consequences**: Deep links stay on a ~15-day chart centred on the linked event. The details panel and network focus match the dates on the landing chart. Tests freeze the clock and cover empty windows, latest-past selection, and v3 `mov-` ids.
- **Amendment (#166)**: The Knowledge & Causal Network uses that same landing window and selected event. A plain `/` never falls back to the earliest high-severity row (the Sep 10 / Oct 29 2026 ECB events). If Key Movers hides the latest past event, the network still centres on that selected row. A `?event=` deep link centres both the chart and the network on the linked event. The network viewBox fits the visible cards so the canvas is not a large empty dotted field, and card titles wrap to the card width before they truncate.
- **Amendment (selection re-centres both views)**: Selecting an event from the Ledger, the network, or the chart updates `?event=` and runs `selectionChartWindow` for both the chart and the network. An event already inside the page-load today ±7 ET span leaves that window unchanged. An event outside it centres the same ±7 day span on the selected event without a reload. The chart no longer stays on the original landing window after an in-app click.

### ADR-012: Actors `ticker`
- **Context**: The privacy guard needs a stable public ticker for organisation and regulator actors (#81). The working actors sheet now has an optional `ticker` column. Code Ninja approved adding that column to the v3 schema.
- **Decision**: `actors.ticker` is optional `VARCHAR`. Store a bare ticker such as `COIN`, `TSLA`, or `BRK.B`, with no exchange prefix. Blank or missing values load as NULL. The privacy guard reads tickers only from this field on live organisation and regulator rows. The v2 importer uses the same field when it is present and otherwise collects no tickers.
- **Consequences**: Existing v3 databases pick the column up with `ADD COLUMN IF NOT EXISTS`. Exchange-prefixed values such as `Nasdaq: COIN` are stored if present and are not treated as tickers.

### ADR-011: Movers `who_benefits` and `is_commentary`
- **Context**: #103 mapped UI `whoBenefits` from `perceived_impact_pathway` plus `involves` skew, and dropped `isCommentary` because v3 had no source. Karin decided on 20 Dec 2026 (#120) to restore both as mover columns.
- **Decision**: `movers.who_benefits` is optional plain text: who comes out ahead, distinct from `perceived_impact_pathway`. The timeline dataset `whoBenefits` comes from this column. The UI shows it next to the pathway; `skew` on `involves` edges stays an extra signal. `movers.is_commentary` is `BOOLEAN NOT NULL DEFAULT false` and marks opinion or commentary. The UI shows a small Commentary badge and a filter to show or hide those movers. The sheet loader reads headers `who_benefits` and `is_commentary`; blank becomes NULL / false; `true`/`false`/`yes`/`no`/`1`/`0` are accepted case-insensitively.
- **Consequences**: Market Hound adds both columns to the movers tab after merge. Existing databases pick the columns up with `ADD COLUMN IF NOT EXISTS`.

### ADR-009: How `price_move` Columns Are Calculated
- **Context**: `price_move` stores a measured move in a ticker (see `docs/SCHEMA.md`), but the docs did not fix how its price columns are derived, how a point-in-time row sets its bounds, how timestamps are written in the source Google Sheet, or how a row is withdrawn. Karin approved the rules below on 19 Dec 2026. This record does not replace ADR-002. ADR-002 still governs the live chart's Coinbase `6h` and `1h` candles.
- **Decision**:
  1. **`price_before` and `price_after`.** `price_before` is the price at `start_at`. `price_after` is the price at `end_at`. Crypto (BTC) uses the Coinbase 1-minute candle at that timestamp. Where `price_before` was taken from an hourly candle, the hourly open is used for `price_after` too, so the two stay consistent. Equities (for example NVDA) use Yahoo Finance 5-minute candles.
  2. **Deltas.** `price_delta = price_after - price_before`. `price_delta_pct = price_delta / price_before * 100`.
  3. **`bounce_back`.** Values are `'yes'`, `'partial'`, or `'no'`. Look at the same length of time as the move (`end_at - start_at`) immediately after `end_at`, and measure how much of the move was retraced. `'yes'` means at least 50% retraced. `'partial'` means 25% to under 50%. `'no'` means under 25%.
  4. **Point-in-time rows.** A point-in-time event (a trigger, or a market close price) uses the same timestamp for `start_at` and `end_at`. `start_at` is required. `end_at` may be null.
  5. **Sheet timestamps.** Timestamps in the source Google Sheet are kept as plain ISO 8601 UTC text ending in `Z`, not spreadsheet datetime serials, because the CSV importer expects text.
  6. **Rows to remove.** The 19 Dec 2026 rebuild (decision D10) replaced the `mark_for_delete` column with `staging='delete'` for soft deletes. Records are marked with `staging='delete'` rather than deleted.
- **Consequences**: Sheet authors and later calculations use this ADR for those columns. `price_after` is the price at `end_at`. The retrace rule fixes the window and the 50% / 25% thresholds. It does not say which print inside that window is the retrace, what to do when `end_at` is null or the move has zero length, or what to do when `price_before` is 0.

### ADR-014: Landing price chart uses vendored Lightweight Charts
- **Context**: The hand-rolled SVG chart was hard to pan and zoom, and Karin asked for a proper financial chart (#150). Tech lead Code Ninja required a vendored library with no new npm dependency and no `bun.lock` change.
- **Decision**: The landing chart is TradingView Lightweight Charts `5.4.0`, committed as the standalone production ESM build at `public/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs`, with the Apache-2.0 `LICENSE` and `NOTICE`. The browser loads that file from this origin. Price comes from `GET /api/market/prices` and stored bars: hourly bars where they exist in the visible range, otherwise daily. When two hourly prints share a UTC hour, the chart keeps the print nearest that hour. Times stay UTC in storage and display in US Eastern. Point events are markers labelled with short text; range events (`end_at` after `start_at`) are see-through data-colour bands. The chart chrome uses the dark gunmetal background with blue-grey grid and text and a blue price line. `price_move` rows stay annotations. When BTC is plotted with another series, both rebase to percent change from the window start on one shared % axis; otherwise the chart plots the selected ticker (BTC-USD on a plain load). Selecting an event (Ledger click, `?event=` deep link, or catalyst click) switches the chart to that event's own ticker; a non-BTC event also overlays BTC-USD. The chart header holds a BTC overlay toggle, on by default for a non-BTC event and hidden while the charted asset is BTC. An event with no ticker keeps the current chart. Clearing the selection or the search returns to the default series. On the default BTC Asset, a whole-query ticker search (`NVDA`, `ETH-USD`, `ETH`) sets that ticker. A non-default Filters Asset locks the series, including after a later search or clear. Clearing the search restores the Asset filter series and the landing window. Dataset BTC quotes are a fallback only for BTC-USD; any other ticker with no bars shows an empty state and never draws fabricated prices. Price requests send integer epoch milliseconds so a zoom cannot 400 the feed. A slim header above the plot holds the ticker search and a 200-day SMA toggle. The SMA is the mean of loaded daily closes and is disabled until 200 daily bars exist. It is drawn as a data-colour line, not chrome. SMA 50, EMA 20, volume, and URL persistence stay in #172. Key catalyst rows and the chart readout show the charted asset's price and 24h change only when the event is about that asset or has a causal edge to an event that is; a stock mover on the BTC chart keeps its row and drops the BTC price pill. Turning SMA 200 on or off re-applies the catalyst marker dots. The default visible range is the page-load window from ADR-013: today ±7 US Eastern days, or that same span centred on a deep-linked event that falls outside it.
- **Consequences**: The chart supports drag pan, wheel and pinch zoom, and a crosshair. Attribution is the library logo plus a visible TradingView link. The unused SVG path math can leave the timeline chrome in place for the separate declutter change (#143).

### ADR-016: Movers `is_forecast` and per-citation source labels
- **Context**: #139 adds sheet movers column Q as `is_forecast`. Past scheduled rows such as Oracle and Micron kept showing `SCHEDULED:` movers text after the date passed, even when `verified` already held the outcome. Separately, collapsing sources to one row per URL made the site show the lowest-numbered source row's title on every event that cited that URL.
- **Decision**: `movers.is_forecast` is `BOOLEAN NOT NULL DEFAULT false`. The v3 loader reads header `is_forecast` (sheet column Q) with the same true/false/yes/no/1/0 parsing as `is_commentary`. The public `/api/v3/movers` read and the timeline dataset expose the flag. The UI shows a small Expected badge only while `start_at` is still ahead of now. Display copy: a future forecast keeps movers `short_text` / `long_text`; a past forecast (`start_at` <= now) with a live verified row shows that row's `short_text` / `long_text` (verified columns G/H) and no badge; a past forecast with no verified row shows `Outcome pending` and no badge. Non-forecast movers stay unchanged. Movers text is not rewritten. Each event's source label is the `cites.context_title` from its own sheet source row (`target_id` pointing at that event). The URL-shared `sources.title` is used only when that citation title is blank.
- **Consequences**: Existing databases pick the column up with `ADD COLUMN IF NOT EXISTS`. A reset:v3 reload stores per-row titles on cites edges, and the mapper reads those titles. Shared URLs keep one `sources` node.
