# AGENTS.md — MarketMoversTimeline

Interactive Coinbase BTC/USD market timeline, causal knowledge graph, and live event research workbench (`React 19`, `Vite`, `Tailwind CSS v4`, `TypeScript`, `Node HTTP + SSE`).

## Quick Commands
- `npm run dev` — Run full-stack dev server (`server.ts` on port `3000`, Vite middleware + `/api/*`).
- `npm run build` — Typecheck (`tsc --noEmit`) and build production client bundle (`dist/`).
- `npm run typecheck` — TypeScript check only.
- `npm run lint` — Run ESLint across the repo.
- `npm test` — Run Vitest suite (note: current tests are legacy starter tests; see `docs/TASKS.md`).

## Non-Negotiable Guardrails
- **Palette**: Calm institutional cool-slate, deep teal (`#0F766E`), steel indigo (`#2546A6`), muted rose crimson (`#BE123C`). **Never use orange or yellow.**
- **Readability**: Zero overlapping labels on tablet/mobile viewports; use `tabular-nums` for dates, prices, and percentages; avoid static metadata pills or `border-l-4` accent strips.
- **Real Data Only**: BTC prices come from live Coinbase Exchange candles (`server/btc-price-feed.ts`) blended with real spreadsheet quotes (`server/seed-market-data.ts`). Never fabricate placeholder prices or events.
- **Active vs Legacy Code**: Active app lives in `server.ts`, `server/market-*`, `server/seed-market-data.ts`, `server/btc-price-feed.ts`, `src/App.tsx`, `src/components/`, `src/lib/graph-analytics.ts`, and `src/types/market-graph.ts`. Folders `contracts/`, `pipeline/`, `story/`, `src/ask/`, and `src/chapters/` are unused template leftovers—do not edit them unless cleaning up.
- **GitHub Source of Truth**: Canonical repo is `https://github.com/jeunjetta/market-movers-timeline`. All changes (human or bot PRs) must target `main` via PR using `.github/pull_request_template.md` and pass `.github/workflows/ci.yml` (`typecheck`, `lint`, `build`). Never commit `.env` files, API keys, or runtime cache artifacts.

## Progressive Disclosure (Read Only When Relevant)
Load these topic files on demand rather than guessing:
- **Domain vocabulary & code symbols** → `docs/GLOSSARY.md`
- **Architecture, visual system & ADRs** → `docs/DESIGN_CHOICES.md`
- **Completed work & prioritized backlog (tests, persistence, cleanup)** → `docs/TASKS.md`
- **Deployment & GitHub sync runbook (Data-only vs Code updates)** → `docs/DEPLOYMENT.md`
