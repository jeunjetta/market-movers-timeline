# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. Layout: **single-context**.

## Before exploring, read these

- **`docs/GLOSSARY.md`**: domain vocabulary (Market Event Node, Causal Edge, Signal Mode, Storyline Lens, Auto-Sync Feed, …) and the code symbols for each.
- **`docs/DESIGN_CHOICES.md`**: architecture decisions **ADR-001 … ADR-009** (palette, Coinbase chart candles, spreadsheet ingestion, chart layout, graph cards, filtering, live SSE, MotherDuck, `price_move` calculations). Every future data-definition or calculation decision is recorded there as an ADR.
- `AGENTS.md`: guardrails (privacy, palette, time zone, GitHub source of truth).

There is no root `GLOSSARY.md` and no `docs/adr/` folder; the files above are their equivalents.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `docs/GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-001 (palette), but worth reopening because…_
