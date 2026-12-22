## Summary
<!-- 1–3 concise bullets explaining what changed and why. Reference any GitHub Issue (#123). -->

## Change Type
- [ ] Code update (UI / server / logic — triggers Cloud Run rebuild on `main`)
- [ ] Data-only update (spreadsheet / seed / sync config)
- [ ] Tests / CI / Docs only

## Verification Checklist
- [ ] Formatting-only edits are in their own commit, separate from behavior changes
- [ ] `npm run typecheck` passes
- [ ] `npm run lint` passes
- [ ] `npm run build` succeeds
- [ ] Tested relevant flow in browser (including tablet/mobile width if UI changed — zero overlapping labels)

## Project Guardrails (from `AGENTS.md`)
- [ ] Preserves dark gunmetal chrome (`#1E242C` / `#2A313B`, `#2546A6`, `#BE123C`; no green or teal in chrome; **no orange or yellow**)
- [ ] Real data only (no mock prices or fabricated events)
- [ ] No secrets, `.env` files, or runtime cache files committed
- [ ] Updated `docs/TASKS.md`, `docs/GLOSSARY.md`, or `docs/DESIGN_CHOICES.md` if architecture or scope changed
