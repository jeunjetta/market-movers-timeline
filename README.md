# Market Movers Timeline

Market Movers Timeline is an interactive timeline of market-moving events, shown against a live Coinbase BTC/USD price backdrop, with a causal knowledge graph that links related events. It is live at https://marketmoverstimeline.com/.

## Stack

- React 19, TypeScript, Vite 6 and Tailwind CSS v4 for the client (`src/`)
- A Node HTTP server with server-sent events for live updates (`server.ts`, `server/`)
- Gemini for online event research (`server/market-research.ts`)
- A seed spreadsheet bundled in `public/assets/aistudio/`, loaded into `data/market_graph.json`

## Run locally

Requires Node 22 and npm.

```bash
npm ci        # or `npm install` if there is no package-lock.json yet
npm run dev   # http://localhost:3000
```

## Build and test

```bash
npm run typecheck
npm run lint
npm test             # unit suite
npm run test:coverage
npm run build        # typecheck + client build into dist/
npm start            # serve the production build
```

`npm test` runs the unit suite. `npm run test:coverage` is what CI runs, and it fails below 90% lines, 80% branches, or 88% functions on `server/**` and `src/lib/**`. Playwright UI tests are still open in [docs/TASKS.md](docs/TASKS.md).

## Environment variables

Names only. Never commit `.env` files or keys.

| Name | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Gemini API key for online research. `MODEL_API_KEY` and `API_KEY` are also accepted. |
| `PORT` | Port the server listens on (default `3000`; `8080` on Cloud Run). |
| `HOST` | Host to bind to (default `0.0.0.0`). |
| `NODE_ENV` | Set to `production` to serve the built `dist/` instead of the Vite dev server. |
| `APP_URL` | Public URL of the app, used for CORS. |
| `DISABLE_HMR` | Set to `true` to turn off Vite hot reload in development. |
| `GOOGLE_DRIVE_API_KEY` | Google Drive API key. Only the template's Drive routes read it, and those are removed in #14, so the timeline app does not need it. |
| `MOTHERDUCK_TOKEN` | Selects the MotherDuck database for the public v3 read. Unset locally and in CI, which use in-memory DuckDB. |

`/api/market/graph`, the SSE init payload, and `/api/health` always read live v3 rows. A failed v3 read makes `/api/health` return HTTP 503. `MMT_READ_V3` is no longer read. `GET /api/v2/movers` returns HTTP 404.

## Deployment

The app runs on Google Cloud Run and is built from the root `Dockerfile` (Node 22, `npm ci`, `npm run build`, `npm start`). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for data-only updates (Paths A1, A2, A3) and code deploys (Path B).

## Making changes

GitHub is the source of truth: https://github.com/jeunjetta/market-movers-timeline.

1. Open an issue describing the change.
2. Make the change on a branch and open a pull request against `main` that links the issue.
3. Big Boss reviews the PR and posts a verdict but does not merge. The repository owner merges it.

Project rules for agents are in [AGENTS.md](AGENTS.md). The backlog is in [docs/TASKS.md](docs/TASKS.md).
