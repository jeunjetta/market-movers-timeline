# Design Choices & Architecture Decisions (ADRs)

## System Overview

```
Browser (React 19 SPA)
  ├─ src/App.tsx                        — Workspace shell (Compare / Timeline / Network / Ledger)
  ├─ src/components/MarketTimeline.tsx  — Coinbase BTC chart, 1h/24h histogram, lenses, search, feed
  ├─ src/components/CausalGraphView.tsx — Interactive SVG architectural-card knowledge graph
  ├─ src/components/EventDetailPanel.tsx— Event dossier, local +/-5d BTC window, compare & link tools
  ├─ src/components/EventsLedgerView.tsx— Full sortable/filterable spreadsheet ledger
  └─ src/components/ResearchAndAddModal.tsx — Online Gemini research and manual event proposals
          │  REST (/api/market/*) + Live SSE (/api/market/stream)
          ▼
Node Full-Stack Server (server.ts → server/index.ts)
  ├─ server/site-dataset.ts       — Public timeline read: live v3 rows only (`/api/market/graph`, SSE init)
  ├─ server/seed-market-data.ts   — Category normalisation for research, plus the retired seed workbook parser
  ├─ server/sheet-csv.ts          — CSV parse used by the v3 loader and reset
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
- **Decision**: The public timeline is read from live v3 rows. `GET /api/market/stream` sends `init` on connect and `update` when a shared 60s re-read changes the dataset fingerprint. The JSON file store, spreadsheet watcher, and Auto-Sync Feed are removed (#123).
- **Consequences**: Open browser sessions pick up a published v3 reload on the next stream poll. Visitor proposals stay in `pending_submissions` and do not change the published timeline.

### ADR-008: MotherDuck / DuckDB Persistence Layer
- **Context**: The in-memory price cache and JSON file store (`data/market_graph.json`) do not scale for historical price bars or survive Cloud Run restarts. A durable, queryable store is needed for closed price bars, catalysts, verifications, and the causal knowledge graph.
- **Decision**:
  1. **Cloud database**: MotherDuck Cloud with database name `md:market-movers-db`. Local and test runs default to `:memory:` DuckDB; opt into local file persistence with `DUCKDB_PATH`.
  2. **Environment variable handling**: an explicit `DUCKDB_PATH` always wins. Cloud Run (`K_SERVICE`) with `MOTHERDUCK_TOKEN` (from env or Google Secret Manager) selects MotherDuck Cloud; `MOTHERDUCK_DB` overrides the database name (default `market-movers-db`). Local and CI runs default to `:memory:` and fail if a token-only config would open prod, unless `MMT_ALLOW_PROD=1`. **The token is never logged, serialized, or exposed in `/api/health` or client bundles**—all error messages pass through `redactSecrets()`. Startup logs the resolved backend and database name.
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
- **Amendment (#177)**: The selected-event text block above the chart is removed. The event list lives in a resizable side panel (bottom sheet on a narrow screen). The panel width is stored in `localStorage`. Collapsed rows stay on one line: US Eastern time · ticker · short text. Search and Filters apply to that list. Chart markers keep short text only. A marker tap selects the nearest dot centre within 44px, using the pointer-up point so a retargeted touch click does not take a neighbour. While a ticker's bars are still loading, the chart shows a loading state; the empty-state message appears only after the fetch completes with zero bars.
- **Amendment (#64)**: Opening a compact row wraps the verbatim short title even when long text is the same string. Related and led-up-to titles wrap instead of clipping.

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
- **Decision**: The landing chart is TradingView Lightweight Charts `5.4.0`, committed as the standalone production ESM build at `public/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs`, with the Apache-2.0 `LICENSE` and `NOTICE`. The browser loads that file from this origin. Price comes from `GET /api/market/prices` and stored bars: hourly bars where they exist in the visible range, otherwise daily. When two hourly prints share a UTC hour, the chart keeps the print nearest that hour. Times stay UTC in storage and display in US Eastern. Point events are markers labelled with short text; range events (`end_at` after `start_at`) are see-through data-colour bands. The chart chrome uses the dark gunmetal background with blue-grey grid and text and a blue price line. `price_move` rows stay annotations. When BTC is plotted with another series, both rebase to percent change from the window start on one shared % axis; otherwise the chart plots the selected ticker (BTC-USD on a plain load). Selecting an event (Ledger click, `?event=` deep link, or catalyst click) switches the chart to that event's own ticker; a non-BTC event also overlays BTC-USD. The chart header holds a BTC overlay toggle, on by default for a non-BTC event and hidden while the charted asset is BTC. An event with no ticker keeps the current chart. Clearing the selection or the search returns to the default series. On the default BTC Asset, a whole-query ticker search (`NVDA`, `ETH-USD`, `ETH`, `NET`, `SOL`) sets that ticker, including when the same letters also match an unrelated event title. Search auto-select does not start event-following. A non-default Filters Asset locks the series, including after a later search or clear, and an explicit Asset change overrides a followed `?event=` ticker. Clearing the search restores the Asset filter series and the landing window. Dataset BTC quotes are a fallback only for BTC-USD; any other ticker with no bars shows an empty state and never draws fabricated prices. Price requests send integer epoch milliseconds so a zoom cannot 400 the feed. A slim header above the plot holds the ticker search and toggles for SMA 50, EMA 20, SMA 200, and volume. Each SMA is the mean of loaded daily closes and stays disabled until that many daily bars exist. EMA 20 is seeded with the SMA of the first 20 daily closes. Volume is a muted histogram in a pane below price, drawn only from real upstream candle volume. Indicator lines and the histogram use data colours, not chrome. Chart header state (`ticker`, `indicators`, `overlay`, and Filters `range` when it is not `all`) persists in the URL with `?event=`. A shared link reproduces the view, and back/forward restore it. Filters Asset still overrides a followed `?event=` ticker. Key catalyst rows and the chart readout show the charted asset's price and 24h change only when the event is about that asset or has a causal edge to an event that is; a stock mover on the BTC chart keeps its row and drops the BTC price pill. Turning SMA 200 on or off re-applies the catalyst marker dots. The default visible range is the page-load window from ADR-013: today ±7 US Eastern days, or that same span centred on a deep-linked event that falls outside it.
- **Consequences**: The chart supports drag pan, wheel and pinch zoom, and a crosshair. Attribution is the library logo plus a visible TradingView link. The unused SVG path math can leave the timeline chrome in place for the separate declutter change (#143).

### ADR-016: Movers `is_forecast` and per-citation source labels
- **Context**: #139 adds sheet movers column Q as `is_forecast`. Past scheduled rows such as Oracle and Micron kept showing `SCHEDULED:` movers text after the date passed, even when `verified` already held the outcome. Separately, collapsing sources to one row per URL made the site show the lowest-numbered source row's title on every event that cited that URL.
- **Decision**: `movers.is_forecast` is `BOOLEAN NOT NULL DEFAULT false`. The v3 loader reads header `is_forecast` (sheet column Q) with the same true/false/yes/no/1/0 parsing as `is_commentary`. The public `/api/v3/movers` read and the timeline dataset expose the flag. The UI shows a small Expected badge only while `start_at` is still ahead of now. Display copy: a future forecast keeps movers `short_text` / `long_text`; a past forecast (`start_at` <= now) with a live verified row shows that row's `short_text` / `long_text` (verified columns G/H) and no badge; a past forecast with no verified row shows `Outcome pending` and no badge. Non-forecast movers stay unchanged. Movers text is not rewritten. Each event's source label is the `cites.context_title` from its own sheet source row (`target_id` pointing at that event). That source row's `sources.title` is used only when the citation title is blank. After #175, each sheet source id keeps its own row even when URLs match.
- **Consequences**: Existing databases pick the column up with `ADD COLUMN IF NOT EXISTS`. A reset:v3 reload stores per-row titles on cites edges, and the mapper reads those titles. Per-citation labels come from `cites.context_title`.
- **Amendment (#175)**: Sources are keyed by sheet id. Duplicate URLs are allowed, so each sheet row keeps its own id and label. The next `reset:v3` applies the schema without `UNIQUE` on `sources.url`. This change does not reload production.

### ADR-017: Selected event shows linked earlier causes
- **Context**: #176. Selecting a major event such as the 16 Dec 2026 BTC dip should show driver events even when they fall before the current chart window.
- **Decision**: A reader click, side-panel click, or `?event=` deep link computes `ledUpToEvents`. Causes are live events linked by `triggered_by` or `contributes_to` where the selected event is the effect. Either stored direction counts when the other event is earlier. A selected member of a live `event_groups` row also lists earlier live members of that group, which is how an umbrella or major event shows its member drivers. The chart window stretches to include those causes, with a 12-hour pad. Those events are marked on the chart and listed under **Led up to this** beneath the chart and in the event detail panel. The #178 resizable side panel and mobile bottom sheet stay in place. Landing auto-select and search auto-select do not stretch the window. Public reads still keep only `staging IS NULL` rows and hide an edge whose other end is not live. The site shows US Eastern; the API stays UTC.
- **Consequences**: `contributes_to` is a mover-to-mover edge type. `triggered_by` may run from `price_move` to `mover`, or from `mover` to `mover`. The live 16 Dec dip currently reaches its ETF-outflow drivers through event-group membership until the sheet adds the named causal edges.

### ADR-018: Phone ledger, graph touch, search markers, and title expansion
- **Context**: UAT #62, #63, and #64. Nav tabs already scroll. The ledger still hid Category on a phone until a sideways scroll. The network canvas panned with a mouse only. Search already moved the chart window, but markers still came from the unfiltered chart set. Compact rows stayed one line and opened only when long text differed from short text, so a truncated short title with matching long text could not be read on touch.
- **Decision**: Below 640px the ledger stacks into labelled cards so Category stays on screen; tablet and desktop keep the table. The network canvas pans with pointer or touch, pinch-zooms, and allows a higher zoom on a narrow canvas. A non-empty search plots matching events plus linked earlier causes. Collapsed compact rows stay one line. Opening a row wraps the verbatim short title, and long text when it differs. Related titles wrap instead of clipping. Movers text is not rewritten.
- **Consequences**: The #178 resizable side panel, bottom sheet, compact collapsed rows, and pointer-up tap hit-test stay in place. Chart header SMA and ticker controls are unchanged.

### ADR-019: Chart header indicators and URL state
- **Context**: #172 asks for SMA 50, EMA 20, a volume histogram, and URL persistence on the landing chart header, after ticker search and SMA 200 already shipped.
- **Decision**: SMA 50 and SMA 200 are the arithmetic mean of the last N loaded daily closes. EMA 20 uses `k = 2 / (20 + 1)`, seeded with the SMA of the first 20 daily closes. Volume comes from Coinbase and Yahoo candles (`v` on `/api/market/prices`) and optional `price_bars.volume`. FRED yields have no volume. The Volume toggle is hidden when every loaded bar has null or zero volume, and it stays available when at least one bar has a non-zero volume. The histogram sits in a Lightweight Charts pane below price and uses muted blue-grey data colours. SMA and EMA stay drawn while a percent overlay is on, rebased to the same percent axis as the primary series. The query string stores `ticker`, `indicators` (`sma50`, `ema20`, `sma200`, `volume`), `overlay` (`1`/`0` when the BTC overlay toggle is visible), and `range` when Filters Range is not `all`. `?event=` is unchanged. Reader changes `pushState`; landing auto-select still `replaceState`. A landing entry that does not follow the auto-selected event records the chart ticker, including `BTC-USD`, so Back restores that series instead of the event ticker. Back/forward read the query string. A URL `ticker` that differs from the deep-linked event ticker does not follow that event, which is how Filters Asset keeps overriding `?event=` after reload. A history ticker with no price bars falls back to the selected event ticker, or to BTC-USD.
- **Consequences**: Existing databases add `price_bars.volume` with `ADD COLUMN IF NOT EXISTS`. Historical stored bars without volume hide the Volume toggle until a later upstream fetch writes a non-zero volume. There is no volume backfill.

### ADR-020: Future chart markers, today line, and cluster chips
- **Context**: #2 asks the landing plot to show future events without treating a forecast as a fixed outcome. QC on PR #178 asked for a cluster chip when event dots sit closer than about 3px.
- **Decision**: The default window already runs about seven US Eastern days past today. Events whose start is after the page-load clock plot on the chart whatever their severity, including medium and low rows that Key Movers hides once they are in the past. A `?event=` deep link, and the selected event, always plot even when that row is quiet. A future non-forecast event uses a hollow marker. A future forecast (`is_forecast` and `start_at` still ahead of the page-load clock) uses a hollow dashed marker and an Expected label; movers short text stays verbatim. A passed forecast keeps ADR-016 copy: verified text when a live verified row exists, otherwise `Outcome pending`, with no Expected label. A Today line marks the page-load clock. The price line stops at the last bar at or before that clock. A flat dashed carry-forward of that last close may run across the future span so those markers still sit on a line; it never draws a projected price path. Event dots closer than about 3px render as one cluster chip with a count. Tapping the chip opens a short list; picking a row selects that event. Isolated dots keep the #178 pointer-up nearest-centre hit-test. A non-empty search still plots matching events plus linked earlier causes (ADR-018). Marker centres stay inside the plot so a close at the edge of the price scale remains tappable.
- **Consequences**: Chart data colours may stay teal or blue on the dark plot. Cluster chips, the Today line, and the Expected badge use gunmetal chrome tokens. A search that matches no events shows an empty state; clearing the search restores the live chart (#76).

### ADR-021: Event time alignment to price reactions
- Date: 24 Dec 2026. Status: Accepted (applied to existing rows on 24 Dec 2026; applies to future rows). Requested by Karin (via Shiny Coin). Owner: Market Hound (timeline event data lead).

- **Context**:
  Some events were plotted at times that didn't line up with the price move they explain. This happens when the source gives only a vague time: a date only, "morning", "before the US open", an approximate time, or a 00:00Z placeholder. Exact source times and fixed official release times must not be moved to fit the chart.

- **Decision**:
  1. Vague source time: shift the mover's start_at by up to 2 hours (never more) to the start of the related price reaction. Find the reaction through triggered_by links from price_move, and check it against price data: Coinbase candles for crypto, and intraday charts for US shares (including pre-market and after-hours trading).
  2. Exact source time: keep it. For example, the SEC DeFi staff statement stays at 2026-12-16T22:35:00Z.
  3. Scheduled releases keep their official times and are never shifted: FOMC statement 2:00 PM ET, FOMC press conference 2:30 PM ET, and CPI, PCE and jobs data 8:30 AM ET. Convert to UTC with daylight saving in mind (EDT is UTC-4 until 1 Nov 2026, EST is UTC-5 after that).
  4. start_at stays ISO text ending in Z.
  5. Append (don't overwrite) the original source time and the shift to staging_note. If end_at has to move to stay at or after start_at, move it and note that too.
  6. Never edit movers short_text or long_text.
  7. Leave a row as is when the gap is more than 2h or there's no clear price reaction, and record the reason.
  8. UTC-day crypto summaries keep 00:00Z.

- **Consequences**:
  - Vague-time events sit closer to the move they explain, while exact and scheduled times stay faithful to their sources.
  - Every shift is recorded in staging_note, so it can be checked or undone.
  - US share events that reacted in pre-market trading may now start before the 14:30Z open, but they stay on the same US date.
  - Applied 24 Dec to rows 224 FIS, 265 DXCM and 268 JBL. Rows 236 CARS (2026-12-21T13:00:00Z) and 269 DRI (2026-12-18T12:00:00Z) were first shifted, then reverted to their exact release times after review. Row 273 SIF keeps 12:55Z because the news was public before the SEC filing at 12:58:11Z. No crypto row or scheduled release needed a change.

- **Who verifies**:
  - Nobody verifies their own entries. Shiny Coin verifies crypto rows and Qant Savant verifies shares rows.

### ADR-022: Preserve `price_bars.volume` on reset and skip blank sheet rows
- **Context**: #201. `npm run reset:v3` rebuilds editorial tables and restores `price_bars`, but the backup SELECT and restore INSERT omitted `volume`, so every reload wiped stored candle volume. Blank sheet rows could also fail required-field checks.
- **Decision**: Snapshot `price_bars` including `volume`, keyed by `(ticker, interval, ts_ms)`, and restore those values after the rebuild. A non-null existing volume is never overwritten with null or 0. Databases that lack a `volume` column restore with null volume. The v3 sheet loader skips a row when every meaningful field is empty or whitespace; default-false `is_commentary` / `is_forecast` do not keep a row. The skip count is logged and shown on `--dry-run`. `--sheet-id`, `--dry-run`, and `--i-really-mean-prod` are unchanged. No schema change.
- **Consequences**: A sheet reload keeps chart volume already stored on `price_bars`. Blank CSV rows no longer fail the load. Partial rows with any meaningful field still fail required-field checks.

### ADR-023: Incremental v3 sheet sync
- **Context**: #204. Daily sheet updates currently require a full `reset:v3` rebuild, which drops and recreates editorial tables and restores `price_bars` afterwards.
- **Decision**: Add `npm run sync:v3`. It reuses the reset sheet source, parsing, privacy guard, and blank-row skip. Rows are matched by sheet id and compared field-by-field. Only new or changed rows are written. Unchanged rows stay untouched. `staging=delete` rows are soft-retired; touching edges are marked `delete` (D4, D10, D14), including a live sheet edge whose other end is already retired. A later identical sync leaves those retired rows unchanged. `reset:v3` still rejects a live edge that points at a deleted node. The command never drops or recreates tables and never writes `price_bars` or `pending_submissions`. Writes run in one transaction so a failure leaves the database unchanged. `--dry-run` reports per-table inserted / updated / unchanged / retired / skipped-blank counts. MotherDuck requires `--i-really-mean-prod`. Local and CI never open prod from `MOTHERDUCK_TOKEN` alone (#135). No schema change.
- **Consequences**: Operators can apply sheet edits without rebuilding the database. Public reads still keep only `staging IS NULL` and hide an edge whose other end is not live.

### ADR-024: AI Studio branch re-import adjustments
- Date: 27 Dec 2026. Status: Accepted (kept in AI Studio workspace; note for PR review against `main`). Requested by Karin.

- **Context**:
  The repository was re-imported from `https://github.com/jeunjetta/market-movers-timeline/tree/ai-studio` into a fresh AI Studio project so future changes can go through GitHub PRs to `main` (after swapping/deleting `main` prevented relinking the original AI Studio project). This codebase is shared across multiple environments and agents—AI Studio, Cloud Run, dev PCs, and Karin's physical Linux PC at home—which may use npm or Bun and switch between local DuckDB (`DUCKDB_PATH`), in-memory DuckDB, and MotherDuck (`MOTHERDUCK_TOKEN`).

- **Decision**:
  No application code, server routes, DuckDB/MotherDuck logic (`server.ts`, `server/duckdb-store.ts`, `server/config.ts`), or styles were modified during import. Two workspace-level adjustments were made for AI Studio's Node.js 22 / npm runtime:
  1. **Removed `bun.lock`**: AI Studio installs and builds with `npm` only (`package-lock.json`); `bun.lock` was removed under AI Studio's default import normalization to avoid competing lockfiles.
  2. **Updated `vite.config.ts`**:
     - `resolve.dedupe: ['react', 'react-dom']` — prevents duplicate React instances across pre-bundled dependency chunks when HMR is disabled.
     - `server.watch: process.env.DISABLE_HMR === 'true' ? null : {}` — turns off Vite file watching whenever AI Studio sets `DISABLE_HMR=true`, while keeping normal watching (`{}`) on local dev/Linux PCs where `DISABLE_HMR` is unset.
     - `server.host: '0.0.0.0'` — binds Vite to all interfaces on port `3000` for AI Studio's reverse proxy.

- **Consequences**:
  - Local DuckDB, in-memory DuckDB, and MotherDuck switching are completely unaffected.
  - Kept as-is in the AI Studio workspace per Karin's instruction on 27 Dec 2026.
  - **Notes for other bots / PR reviews against `main`**:
    - `npm` ignores `bun.lock` when `package-lock.json` is present, so deleting `bun.lock` is not required for AI Studio to run; avoid merging its deletion into `main` if other bots or machines depend on `bun.lock`.
    - `server.ts` already handles `HOST` / `--host` binding in middleware mode for `npm run dev`; adding `host: '0.0.0.0'` in `vite.config.ts` exposes `npm run vite:dev` to the LAN on dev/home Linux PCs, so review whether to keep or omit that line before merging to `main`.
    - `resolve.dedupe` and the `DISABLE_HMR`-gated `watch` setting are safe across all environments.

### ADR-025: Explicit `ENVIRONMENT` guard and timestamped MotherDuck dev/test clones (#193)
- Date: 27 Dec 2026. Status: Accepted. Approved by Karin via issue #193 design review.

- **Context**:
  Previously (`#135`), `server/duckdb-store.ts` treated the presence of `K_SERVICE` (set automatically by Google Cloud Run) as the signal for production MotherDuck access (`market-movers-db`). Because AI Studio previews also run on Cloud Run (`K_SERVICE=ais-dev-...`), AI Studio preview sessions connected directly to the live production database whenever `MOTHERDUCK_TOKEN` was configured. In addition, developers and test bots needed a repeatable way to snapshot production data into isolated dev/test databases (either on MotherDuck or locally) and log the exact database tested for bug reproduction.

- **Decision**:
  1. **Explicit `ENVIRONMENT` variable (`server/environment.ts`)**: Recognizes `dev`, `test`, `pre-prod`, and `prod` (defaults to `test` when `NODE_ENV=test`, else `dev`; fails loudly on unrecognized values). When Cloud Run sets `K_SERVICE` and `ENVIRONMENT` is unset, the server logs a clear error and exits non-zero. Production MotherDuck (`market-movers-db`) is allowed **strictly** when `ENVIRONMENT=prod` (or explicit CLI `MMT_ALLOW_PROD=1`). `K_SERVICE` alone never grants production access.
  2. **Timestamped clone naming (`server/motherduck-clones.ts`)**: Clones follow `market-movers-db-YYYYMMDD-HHMMSS` with an optional `-<tag>` suffix (e.g. `-dev`, `-test`). The UTC timestamp records when the production snapshot was cut so test bots can report both `environment` and `db.database` from `GET /api/health` and developers can point `MOTHERDUCK_DB` at the exact same clone to reproduce issues.
  3. **Non-prod resolution & auto-select (`server/duckdb-store.ts`)**:
     - Explicit `DUCKDB_PATH` (local `.duckdb` file, `:memory:`, or `md:<clone>`) always wins; `md:market-movers-db` is refused outside prod.
     - Explicit non-prod `MOTHERDUCK_DB=<clone>` connects directly to that clone; `MOTHERDUCK_DB=market-movers-db` is refused outside prod.
     - When `ENVIRONMENT` is non-prod with `MOTHERDUCK_TOKEN` set and neither `MOTHERDUCK_DB` nor `DUCKDB_PATH` is set, startup inspects MotherDuck (`SHOW DATABASES`) and auto-selects the newest timestamped clone (falling back to `:memory:` if none exists), logs a warning, sets `db.autoSelected: true` + `db.warning` on `/api/health`, and surfaces a dismissible dark-chrome UI banner (non-prod only) with a 1-click **Copy `MOTHERDUCK_DB=<name>`** button.
  4. **Clone & prune CLIs (`scripts/db-clone.ts`, `scripts/db-clones.ts`)**:
     - `npm run db:clone -- [--tag <label>] [--to <file.duckdb | md:name>] [--dry-run]` creates a zero-copy MotherDuck clone (`CREATE DATABASE ... FROM ...`) or a local `.duckdb` snapshot via DuckDB hybrid `ATTACH` + `COPY FROM DATABASE`. Hard-refuses `market-movers-db` as target.
     - `npm run db:clones` lists timestamped clones newest-first; `--prune` **requires** an explicit `--keep <N>` or `--older-than <days>` rule every time, supports `--dry-run`, and never touches `market-movers-db` or `*_backup_*` databases.
  5. **Production deployment path**: Production deploys go exclusively via GitHub PRs → `main` → Cloud Build (`cloudbuild.yaml`) → Cloud Run `marketmoverstimeline` (not AI Studio Publish). `ENVIRONMENT=prod` is set on Cloud Run `marketmoverstimeline`. The server refuses to start on Cloud Run when `ENVIRONMENT` is unset. Clone creation stays on `npm run db:clone`; there is no unauthenticated HTTP clone route.

- **Consequences**:
  - AI Studio previews, dev PCs, CI, and test bots can never accidentally mutate production MotherDuck.
  - Developers can freely choose between cloud MotherDuck clones (`MOTHERDUCK_DB=...`) and offline local DuckDB snapshots (`DUCKDB_PATH=./data/dev.duckdb`).
  - `GET /api/health` now exposes top-level `environment` alongside `db.database` for test-bot audit trails.

### ADR-026: Landing journeys from yes/no questions (#190)
- **Context**: After the #189 explainer, readers arrive with one of two jobs: they saw a big move and want the cause, or they want to check whether a predicted event moved prices.
- **Decision**: The explainer stays readable on first paint. The first scroll, wheel, touch move, or Start control then opens three yes/no questions in a near-full-screen box. The cause question appears only after the reader says they saw a big move. Wanting the cause selects the bottom-up journey and skips the unused prediction question. Checking a predicted event, without asking for the cause, selects the top-down journey. All other answers, and Skip, keep the default landing. The choice is stored in `localStorage` under `mmt-landing-journey`. Bottom-up asks the reader to paste or pick a time, treated as US Eastern; a pasted EST/EDT label is honoured. The chart window centres on that time once. An explicit `?event=` deep link keeps its selection. A reload of the landing auto-written `?event=` is not treated as a deep link, so the cause search can select the event nearest the chosen time. Causes reuse `ledUpToEvents` when the nearest event falls within ±6 hours. Movers in that window that share the nearest event's price-move sign are "moved together". Earlier movers are signed price moves in the 48 hours before that window, newest first. Opposite-sign moves in the same window "moved the other way". Top-down opens the Ledger filtered to forecast rows, with Show all events and Change answers. Questions do not wait for market data. Returning readers skip the questions on first paint and keep the default landing, so the layout does not jump and an old timestamp is not restored.
- **Consequences**: The default landing, chart URL state, and #189 explainer stay in place. Home reset keeps the remembered choice and clears the forecast filter.

