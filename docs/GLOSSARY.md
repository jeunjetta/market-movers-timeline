# Domain & Codebase Glossary

Canonical vocabulary for **MarketMoversTimeline**. Use these exact terms in UI copy, prompts, tests, and code so human intent and TypeScript symbols never drift.

## Core Graph & Data Concepts

| Term | Meaning | Code Symbol / Location |
| --- | --- | --- |
| **Market Event Node** | A dated market catalyst with optional Coinbase BTC price, `1h Δ`, `24h Δ`, severity (`high` / `medium` / `low` / `unknown`), category, entities, and source links. v3 movers map through `mapV3ToDataset`. Creator and verifier display names are public; a missing name shows as `Unknown`. | `MarketEventNode` (`src/types/market-graph.ts`) |
| **Verification check** | One live fact-check of a mover: verifier display name, conclusion, confidence, and UTC time. The latest check is shown; earlier checks are expandable. | `EventVerificationCheck`, `latestVerification`, `verificationHistory` (`src/types/market-graph.ts`) |
| **Date Node** | A calendar-day graph node (`date:YYYY-MM-DD`) connecting all events that occurred on the same date via `occurred_on` edges. | `DateGraphNode` (`src/lib/graph-analytics.ts`) |
| **Entity Node** | A person, organisation, regulator, or market group (`entity:<slug>`) connected to events (`involves`) and other entities. | `EntityGraphNode`, `EntityProfile` (`src/types/market-graph.ts`) |
| **Causal Edge** | Directed event-to-event relationship explaining market sequence: `triggered`, `amplified`, `preceded`, or `mitigated`. | `MarketGraphEdge` (`src/types/market-graph.ts`) |
| **Entity Relation** | Relationship between two entities: `affiliated_with`, `acquaintance_of`, `competes_with`, or `collaborates_with`. | `EntityRelation` (`src/types/market-graph.ts`) |
| **Discovered Link** | Unlinked pair of events sharing actors within 45 days surfaced heuristically for 1-click confirmation into a real Causal Edge. | `DiscoveredLink`, `discoverPotentialRelationships` (`src/lib/graph-analytics.ts`) |
| **Graph Dataset** | Canonical versioned payload served via `/api/market/graph` and the SSE `/api/market/stream` init event. It is the mapped live v3 rows only. | `MarketGraphDataset` (`server/site-dataset.ts`, `src/lib/v3-dataset-map.ts`) |

## Price & Time Series Concepts

| Term | Meaning | Code Symbol / Location |
| --- | --- | --- |
| **Live Coinbase Curve** | Continuous BTC/USD close history fetched directly from Coinbase Exchange (`6h` candles from Sep 1, 2026 + `1h` candles for the latest 14 days), cached to `data/btc_candles_cache.json`, refreshed every 30 min. | `fetchRealCoinbaseBtcHistory` (`server/btc-price-feed.ts`) |
| **1h Δ / 24h Δ** | Percentage BTC price move in the 1-hour or 24-hour window following an event, parsed from spreadsheet percentage columns (`raw: false`). | `btcMove1hPct`, `btcMove24hPct` (`server/seed-market-data.ts`) |
| **Now Cutoff** | Timestamp boundary separating occurred historical events (backed by real Coinbase candles) from future scheduled catalysts. | `NOW_CUTOFF_MS` (`src/components/MarketTimeline.tsx`) |
| **Scheduled / Future-Only Window** | Chart state when `visiblePrices.length === 0` (e.g., searching a window with no Coinbase candles); renders a hatched timeline track with a reset banner labelled from the page-load window instead of an empty dollar grid. | `isFutureOnlyWindow` (`src/components/MarketTimeline.tsx`) |
| **Default Chart Window** | Landing BTC chart span: the US Eastern calendar day seven days ago through seven days ahead, computed once from the page-load clock. A `?event=` deep link outside that span centres the same ±7 day window on the linked event. Selecting an event later from the Ledger, network, or chart uses the same rule and updates `?event=` without a reload. A plain `/` load selects the latest event at or before that clock inside the window, else the earliest upcoming event in the window, else nothing. The Knowledge & Causal Network uses the same window and selected event. | `defaultChartWindow`, `chartWindowIncludingEvent`, `selectionChartWindow`, `defaultLandingEventId` (`src/lib/chart-default-window.ts`), `networkChartWindow` (`src/lib/graph-window.ts`) |
| **Landing price chart** | Interactive BTC/USD chart on the landing page, drawn with vendored Lightweight Charts 5.4.0. Default window is today ±7 US Eastern days. Hourly stored bars are used where they exist, otherwise daily. Event markers and tooltips use short text. | `PriceChart` (`src/components/PriceChart.tsx`), `selectChartBars` (`src/lib/chart-bars.ts`) |

## Filtering, Search & UI Concepts

| Term | Meaning | Code Symbol / Location |
| --- | --- | --- |
| **Signal Mode** | Noise filter on the timeline: **Key Movers** (default; hides quiet low-impact rows), **Major Shocks** (high severity or ≥7% 24h move), or **All Rows** (unfiltered). | `SignalFilterMode`, `isEventMatchingSignal` (`src/lib/graph-analytics.ts`) |
| **Commentary Row** | A mover marked as opinion or commentary (`movers.is_commentary`). The timeline shows a Commentary badge and can hide those rows. | `isCommentary` (`src/types/market-graph.ts`) |
| **Forecast Row** | A mover marked as a scheduled forecast (`movers.is_forecast`). The timeline shows a Forecast badge. After `start_at`, a live verified row replaces the movers short/long text with the verified outcome; with no verified row the site shows `Outcome pending`. | `isForecast` (`src/types/market-graph.ts`) |
| **Event Group** | A v3 grouping of movers. It is a filter, not a category. Category stays `movers.type`. | `EventGroupMembership`, `eventGroups` (`src/lib/v3-dataset-map.ts`) |
| **Filters menu** | Unboxed `Filters ▾` control on the right of the chart header. It holds Range, Event type, and Asset. It opens from the keyboard and closes on Escape or an outside click. | `ChartFiltersMenu` (`src/components/ChartFiltersMenu.tsx`) |
| **Storyline Lens** | One-click narrative filter (`All Movers`, `Cryptography & AI Scare`, `Nov Liquidation Slide`, `Fed & Macro`, `Upcoming Risks`) that filters events, adjusts the chart window, and shows a **Crux Summary**. | `STORYLINE_LENSES`, `matchesStorylineLens` (`src/lib/graph-analytics.ts`) |
| **Semantic Search** | Keyword search with synonym expansion (e.g., `cryptography`, `RSA`, `RSI`, `encryption`, `AI hack` → matches `PQC`, `lattice`, `BQP`, `NSA/CISA`, `Shkreli`, `Dan Roberts`). | `SEARCH_SYNONYM_GROUPS`, `matchesEventSearch` (`src/lib/graph-analytics.ts`) |
| **Key Catalyst Pins** | Numbered rows under the landing price chart. Each row shows the mover short text; a click, tap, Enter, or Space expands the long text inline. | `cleanCallouts` (`src/components/MarketTimeline.tsx`) |
| **Mover short text** | `movers.short_text`, shown verbatim on event cards, the feed, the selected-event banner, chart markers, chart tooltips, and network labels. Missing short text falls back to a word-boundary truncation of `long_text`. Long text stays in the ledger and the detail panel. | `moverShortText`, `moverLongText` (`src/lib/mover-text.ts`) |
| **Graph View Modes** | Three structured layouts in the network canvas: **Focused Neighborhood**, **People & Orgs**, and **Causal Chains**. | `CausalGraphView` (`src/components/CausalGraphView.tsx`) |
| **SSE Live Stream** | Server-Sent Events endpoint pushing `init` and `update` dataset payloads to all open browsers whenever data changes on disk, via UI, or via auto-sync. | `GET /api/market/stream` (`server/index.ts`) |
| **Comment draft** | Text a signed-out visitor has typed on an event. Stored in `sessionStorage` under that event id, restored after Clerk sign-in, and removed after a successful post. | `continueCommentSignIn`, `writeCommentDraft` (`src/lib/comment-draft.ts`) |
| **Ticker Registry** | Curated allowlist of 15 tickers (crypto `BTC-USD`/`ETH-USD`/`SOL-USD` via Coinbase; `SPY`, `QQQ`, `SOXX`, `NVDA`, `GOOGL`, `MSFT`, `TSLA`, `NET`, `GLD`, `^TNX`, `DXY`, `^VIX` via Yahoo Finance, FRED `DGS10` fallback for `^TNX`). Unknown tickers are rejected. | `TICKER_REGISTRY` (`server/ticker-registry.ts`), `GET /api/market/tickers` |
| **Price Provider** | Swappable upstream candle source (Coinbase, Yahoo Finance, FRED) returning clean, sorted bars; failures are typed (`rate_limited`, `upstream_error`, `html_challenge`, ...). | `PriceProvider`, `PriceProviderError` (`server/price-providers.ts`) |
| **Multi-Ticker Price Feed** | Cached columnar series (`t[]`/`c[]`) for one or more curated tickers; single-flight cache with 5 min / 15 min / 6 h TTLs and a 24 h stale-on-error fallback (`stale: true`). | `MultiTickerPriceService` (`server/multi-ticker-price-service.ts`), `GET /api/market/prices` |
| **Window Rebase (Carry-Forward)** | Rebasing a series to the visible window: base = last close at or before `t0`, else the first bar inside the window; `percent` mode gives % change, `delta` mode (`^TNX`, `^VIX`, secondary axis) gives point change. No bars are fabricated for closed markets. | `rebaseSeriesToWindow`, `getValueAtOrBefore` (`src/lib/price-normalization.ts`) |

## Operational & Ingestion Concepts

| Term | Meaning | Code Symbol / Location |
| --- | --- | --- |
| **Seed Spreadsheet** | Primary workbook (`public/assets/aistudio/Crypto_and_Stock_Market_event_timeline___players_22e005c6`) used to bootstrap `data/market_graph.json` on first run or reset. | `ATTACHED_SPREADSHEET_PATH` (`server/seed-market-data.ts`) |
| **Schema Version** | Monotonic integer (`CURRENT_SCHEMA_VERSION = 18`) in `market_graph.json`; a stored file below that version is rebuilt from the spreadsheet on startup. | `CURRENT_SCHEMA_VERSION` (`server/market-graph-store.ts`) |
| **Auto-Sync Feed** | Optional remote CSV/JSON URL (e.g., published Google Sheet) polled on a configurable minute interval and merged into the live graph. | `configureAndSyncFeed`, `syncFromFeedUrl` (`server/market-graph-store.ts`) |
| **Stored daily bar backfill** | Idempotent insert of closed Coinbase BTC-USD `1d` candles from 2026-09-01 UTC through the last completed UTC day into `price_bars`. Existing rows, `1h` / `6h` bars, and other symbols are left unchanged. `DUCKDB_PATH` wins over `MOTHERDUCK_TOKEN`. MotherDuck writes require `--prod`. | `npm run backfill:bars` (`scripts/backfill-bars.ts`) |
| **Online Research** | Gemini-powered web search (`@google/genai` with Google Search grounding) that extracts a structured `MarketEventNode` + suggested causal links ready to add in real time. | `researchMarketEventOnline` (`server/market-research.ts`) |
| **Public institution trade headline** | A `bought`, `sold`, or `holding <N> <asset>` line may be imported only when a public institution is the subject of that verb's own clause (`;`, `.`, or a newline). A joined subject such as `Tesla and Coinbase` passes only when every part is a public institution. Filing filler such as an actors-tab ticker (`(MSTR)`, `(TSLA)`), `8-K:`, or `also`, and collective filler such as `have collectively`, may intervene. A parenthetical is stripped only when that ticker appears in the `ticker` field of a live organisation or regulator actors row (bare values such as `COIN` or `BRK.B`). Collective subjects such as `publicly listed companies`, `listed companies`, and `public companies` count. A later mention, an earlier clause, a personal name as the subject, a person beside an institution (`Dave at Tesla sold`, `Dave and Tesla sold`, `Tesla (Dave) sold`, `Tesla (DAVE) sold`), a lowercase common word (`strategy`, `circle`, `ark`, `riot`, `block`), and every `own <N> <asset>` line stay blocked. Calendar possessives such as `Monday's` are not personal. Input longer than 100,000 characters, or with bracket nesting deeper than 32, is rejected as too long or complex to check. | `tradeQuantityIsPersonal` (`server/v2-sheet-importer.ts`) |
