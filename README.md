# Market Movers Timeline

Market Movers Timeline is an interactive timeline of market-moving events, shown against a live Coinbase BTC/USD price backdrop, with a causal knowledge graph that links related events. It is live at https://marketmoverstimeline.com/.

The public site reads live v3 rows from MotherDuck (`market-movers-db`). Times are stored in UTC and shown to readers in US Eastern (`ET`).

## Stack

- React 19, TypeScript, Vite and Tailwind CSS v4 for the client (`src/`)
- A Node HTTP server with server-sent events for live updates (`server.ts`, `server/`)
- DuckDB / MotherDuck for the v3 tables, price bars, and pending submissions (`db/schema-v3.sql`)
- Gemini for online event research (`server/market-research.ts`)

## What the site shows

- Landing price chart (vendored TradingView Lightweight Charts) with a default window of today ±7 US Eastern days
- Chart header: ticker search, BTC overlay toggle, and SMA 50 / EMA 20 / SMA 200 / volume toggles. Shared links keep the ticker, indicators, overlay, Filters range, and `?event=` in the URL
- Selecting an event switches the chart to that event's ticker. A non-BTC event overlays BTC-USD as percent change from the window start
- A reader click, side-panel click, or `?event=` deep link lists earlier linked causes under **Led up to this** and stretches the chart window to include them
- Resizable side panel of compact event rows (US Eastern time · ticker · short text); a narrow screen uses a collapsible bottom sheet. #178 is merged and live (build `00080-vkt`)
- Event detail panel with long text, sources, verification, and comments
- Timeline, Network, and Ledger views

## Public routes

The site dataset is `GET /api/market/graph`. Live updates use `GET /api/market/stream`. Liveness is `GET /api/health`. Dataset counts stay on `GET /api/health?deep=1`.

Public v3 reads (UTC ISO times, display names only):

- `GET /api/v3/movers`
- `GET /api/v3/event-groups`
- `GET /api/v3/edges`
- `GET /api/v3/sources`
- `GET /api/v3/price-moves`
- `GET /api/v3/verified`
- `GET /api/v3/movers/:id/verification`

Prices: `GET /api/market/prices` and `GET /api/market/tickers`.

`/api/market/graph`, the SSE init payload, and `/api/health?deep=1` always read live v3 rows. A failed v3 read makes `/api/health?deep=1` return HTTP 503. Plain `/api/health` stays a cheap liveness check. `GET /api/v2/movers` returns HTTP 404. Public reads keep only rows with `staging IS NULL` and hide an edge whose other end is not live.

## Run locally

Requires Node 22 and npm.

```bash
npm ci
npm run dev   # http://localhost:3000
```

Local runs, AI Studio previews, and CI never connect to production MotherDuck (`market-movers-db`) unless `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`) is explicitly set. `DUCKDB_PATH` always wins (local `.duckdb` file or `:memory:`). With `MOTHERDUCK_TOKEN` set outside production, point `MOTHERDUCK_DB` at a timestamped clone created with `npm run db:clone` (if unset, startup auto-selects the newest timestamped clone or falls back to `:memory:` and warns). Use `npm run db:clones` to list or safely prune old clones. Public reads strip email addresses from served text; creator and verifier display names stay public. See [HANDOFF.md](HANDOFF.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Build and test

```bash
npm run typecheck    # production sources, Playwright configs, and tests
npm run lint
npm test             # unit suite
npm run test:coverage
npm run test:e2e     # Playwright tablet/mobile UI
npm run build        # production typecheck + client build into dist/
npm start            # serve the production build
```

`npm run test:coverage` is what CI runs, and it fails below 90% lines, 80% branches, or 88% functions on `server/**` and `src/lib/**`. CI also runs Playwright (`verify` and `e2e` jobs) and `docker build .`.

## Environment variables

Names only. Never commit `.env` files or keys.

| Name | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Gemini API key for online research. `MODEL_API_KEY` and `API_KEY` are also accepted. |
| `PORT` | Port the server listens on (default `3000`; `8080` on Cloud Run). |
| `HOST` | Host to bind to (default `0.0.0.0`). |
| `ENVIRONMENT` | Explicit runtime environment: `dev`, `test`, `pre-prod`, or `prod` (default `dev`; `test` when `NODE_ENV=test`). Cloud Run refuses to start when this is unset. Production MotherDuck (`market-movers-db`) requires `ENVIRONMENT=prod`. Reported on `/api/health`. |
| `NODE_ENV` | Set to `production` to serve the built `dist/` instead of the Vite dev server. |
| `APP_URL` | Public URL of the app, used for CORS. |
| `DISABLE_HMR` | Set to `true` to turn off Vite hot reload in development. |
| `MOTHERDUCK_TOKEN` | MotherDuck token. In `prod`, connects to `market-movers-db`. Outside `prod`, connects to explicit `MOTHERDUCK_DB` (non-prod clone) or auto-selects the newest timestamped clone (falling back to `:memory:` with a warning). Ignored when `DUCKDB_PATH` is set. |
| `MOTHERDUCK_DB` | MotherDuck database name. Default `market-movers-db` in `prod`; set to a timestamped clone (from `npm run db:clone`) in `dev`/`test`. |
| `DUCKDB_PATH` | Local DuckDB file, `:memory:`, or `md:<clone>`. Always wins over `MOTHERDUCK_TOKEN`. Unset locally and in CI (without a token), which then use in-memory DuckDB. |
| `MMT_ALLOW_PROD` | Set to `1` only when a CLI process outside `ENVIRONMENT=prod` must reach production MotherDuck. |
| `V2_SHEET_ID` | Public spreadsheet id for `npm run reset:v3` and `npm run sync:v3` when `--sheet-id` is omitted. Must be a separate spreadsheet with only the public tabs (#1). |
| `VITE_CLERK_PUBLISHABLE_KEY` | Public Clerk key for the browser. |
| `CLERK_PUBLISHABLE_KEY` | Optional runtime alias for the same public key. |
| `CLERK_SECRET_KEY` | Server-only Clerk key. Secret Manager on Cloud Run. |

## Deployment

The app runs on Google Cloud Run and is built from the root `Dockerfile`. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for data-only updates and code deploys. Sheet-to-MotherDuck rebuild steps are in [HANDOFF.md](HANDOFF.md) and `docs/DEPLOYMENT.md` Option A5. Incremental sheet upserts use `npm run sync:v3` (Option A7). Do not run a production rebuild or sync until Karin says go.

## Making changes

GitHub is the source of truth: https://github.com/jeunjetta/market-movers-timeline.

1. Open an issue describing the change.
2. Make the change on a branch and open a pull request against `main` that links the issue.
3. Big Boss reviews the PR and posts a verdict but does not merge. The repository owner merges it.

Project rules for agents are in [AGENTS.md](AGENTS.md). Current live state, architecture, and the open-issue backlog are in [HANDOFF.md](HANDOFF.md). The longer task list is in [docs/TASKS.md](docs/TASKS.md).
