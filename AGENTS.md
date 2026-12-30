# AGENTS.md — MarketMoversTimeline

Interactive Coinbase BTC/USD market timeline, causal knowledge graph, and live event research workbench (`React 19`, `Vite`, `Tailwind CSS v4`, `TypeScript`, `Node HTTP + SSE`). The public site reads live v3 DuckDB / MotherDuck rows. Current live state, architecture, reload steps, and the open-issue backlog are in [`HANDOFF.md`](./HANDOFF.md).

## Quick Commands
- `npm run dev` — Run full-stack dev server (`server.ts` on port `3000`, Vite middleware + `/api/*`).
- `npm run build` — Typecheck production sources (`tsc --noEmit -p tsconfig.build.json`) and build the client bundle (`dist/`). Docker/Cloud Build uses this path; `tests/` is not in the image.
- `npm run typecheck` — TypeScript check of production sources plus Playwright configs and tests.
- `npm run lint` — Run ESLint across the repo.
- `npm test` — Run the unit suite (`tests/*.test.ts` and `server/*.test.ts`) with `NODE_ENV=test`.
- `npm run test:coverage` — Same suite with coverage gates (90% lines, 80% branches, 88% functions) on `server/**` and `src/lib/**`.
- `npm run test:e2e` — Playwright tablet/mobile UI suite. CI runs this in the `e2e` job.
- `npm run reset:v3` — Full rebuild of the seven public sheet tabs into DuckDB / MotherDuck.
- `npm run sync:v3` — Incremental upsert of those same tabs into an existing v3 database.
- `npm run db:clone` — Clone MotherDuck prod (`market-movers-db`) to a timestamped cloud clone (`market-movers-db-YYYYMMDD-HHMMSS[-<tag>]`) or local `.duckdb` file (`--to ./data/dev.duckdb`). Never overwrites prod.
- `npm run db:clones` — List timestamped MotherDuck clones newest-first or prune with explicit `--prune --keep <N>` / `--older-than <days>` (`--dry-run` supported).
- **Database environments (#193, ADR-025)**: Production MotherDuck (`market-movers-db`) requires `ENVIRONMENT=prod` (or CLI `MMT_ALLOW_PROD=1`). Cloud Run (`K_SERVICE` set) refuses to start when `ENVIRONMENT` is unset. Non-prod (`dev`, `test`, `pre-prod`) connects to explicit `DUCKDB_PATH` or `MOTHERDUCK_DB=<clone>`, or auto-selects the newest timestamped clone when only `MOTHERDUCK_TOKEN` is set. Clone with `npm run db:clone` (CLI only). `GET /api/health` reports `environment`. `GET /api/health?deep=1` reports `environment` alongside `db.database`.

## Non-Negotiable Guardrails
- **Privacy (P0, #1)**: Karin's own trades, holdings, stop levels and personal coin positions must **never** appear on the public site, in published sheets, or in any file served from it (including the seed spreadsheet in `public/assets/` and the `/api/market/graph` data). Before publishing a Google Sheet, keep personal rows out of the published tab, or in a separate unpublished spreadsheet. Before using `docs/DEPLOYMENT.md` **Option A1 (v3 sheet reload)**, share **only the public tabs**, never a workbook that also holds personal rows, because a public Google share can expose every tab (see the comment on #1). If you find personal trading data in public content, flag it on #1; do not republish it.
- **Palette**: Dark gunmetal chrome on one blue-grey scale (`#1E242C` page, `#252C36` / `#2A313B` surfaces), steel indigo (`#2546A6`) primary buttons, and crimson (`#BE123C`) kept as-is. **No green or teal in page chrome** (backgrounds, surfaces, buttons, nav, borders, text). **No orange or yellow** anywhere. Charts and data series (price lines, up/down moves, markers, edge types) may use any colours that read clearly on the dark background, green included.
- **Time zone**: Charts, axes, event times and timestamps shown to readers use **US Eastern (New York) time**, with the zone written next to the time (`ET`, i.e. `EST`/`EDT` as applicable). See #3.
- **Readability**: Zero overlapping labels on tablet/mobile viewports; use `tabular-nums` for dates, prices, and percentages; avoid static metadata pills or `border-l-4` accent strips.
- **Real Data Only**: BTC prices come from live Coinbase Exchange candles (`server/btc-price-feed.ts`) and stored `price_bars`. Public events come from live v3 rows (`staging IS NULL`). Never fabricate placeholder prices or events.
- **Active vs Legacy Code**: Active app lives in `server.ts`, `server/market-*`, `server/site-dataset.ts`, `server/v3-*`, `server/btc-price-feed.ts`, `src/App.tsx`, `src/components/`, `src/lib/`, and `src/types/market-graph.ts`. Public reads: `/api/market/graph`, `/api/market/stream`, `/api/health`, and `/api/v3/*`. The unused `sam-2025-year-in-money` template leftovers have been removed. Public reads use live v3 rows only. Operator JSON writes, `npm run import:v2`, and `POST /api/v2/import` are gone (#123).
- **GitHub Source of Truth**: Canonical repo is `https://github.com/jeunjetta/market-movers-timeline`; GitHub `main` is the source of truth for code and docs. All changes (human or bot PRs) must target `main` via PR using `.github/pull_request_template.md` and pass `.github/workflows/ci.yml` (`verify`: `typecheck`, `lint`, `test:coverage`, `build`; `e2e`: Playwright; `docker-build`: `docker build .`). Never commit `.env` files, API keys, or runtime cache artifacts.

## How Changes Get Made
1. **Every change links a GitHub issue.** If there isn't one, open it first (issue forms under "New issue", or an agent files it on Karin's behalf from chat).
2. **Every change goes through a Pull Request** to `main`. No direct pushes to `main`.
3. **Big Boss reviews every PR.** Karin has delegated PR reviews to Big Boss (an agent). Big Boss checks that the PR matches its issue, won't break deploys, contains no secrets, includes no personal holdings or trades, and follows the palette rule, then posts a verdict on the PR. Big Boss does **not** merge, and pings Karin only when needed.
4. **Karin merges.** No agent merges.
5. Triage and labels follow `docs/agents/triage-labels.md`.

## Progressive Disclosure (Read Only When Relevant)
Load these topic files on demand rather than guessing:
- **Current live state, architecture, reload steps, open issues** → `HANDOFF.md`
- **Domain vocabulary & code symbols** → `docs/GLOSSARY.md`
- **Architecture, visual system & ADRs** → `docs/DESIGN_CHOICES.md`
- **v3 column intent** → `docs/COLUMNS.md`
- **Completed work & prioritized backlog (tests, persistence, cleanup)** → `docs/TASKS.md`
- **Deployment & GitHub sync runbook (Data-only vs Code updates)** → `docs/DEPLOYMENT.md`

## Agent skills

### Issue tracker

Requests, specs and tickets live as GitHub issues in `jeunjetta/market-movers-timeline`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five triage states (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) plus category labels (`bug`, `enhancement`, `content`, `data`, `privacy`) and priority (`P0`–`P2`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. Glossary: `docs/GLOSSARY.md`. Architecture decisions: ADR-001 onward in `docs/DESIGN_CHOICES.md`, including ADR-016 (forecast flag and citation labels) and ADR-017 (selected-event causes). Every future data-definition or calculation decision is recorded there the same way, as an ADR. See `docs/agents/domain.md`.
