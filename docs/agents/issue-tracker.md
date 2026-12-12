# Issue tracker: GitHub

Issues, specs and tickets for this repo live as **GitHub issues** in `jeunjetta/market-movers-timeline`. Karin can see and edit all of them in GitHub.

## How requests arrive

Both routes end up as a GitHub issue labelled `needs-triage`:

1. **Issue forms**: GitHub → Issues → New issue. Forms: Feature request, Bug report, Change or improvement, Data update (`.github/ISSUE_TEMPLATE/`).
2. **Chat**: Karin tells an agent in chat; the agent files the issue on her behalf, using the matching form's fields, and links back to the chat context.

## Workflow

```text
request (form or chat)
  -> issue [needs-triage]
  -> triage: needs-info | ready-for-agent | ready-for-human | wontfix
  -> (bigger work) spec issue  [to-spec]
  -> tickets as sub-issues     [to-tickets]
  -> branch + Pull Request (links the issue, uses .github/pull_request_template.md)
  -> CI (.github/workflows/ci.yml)
  -> Big Boss reviews and posts a verdict (does not merge)
  -> Karin merges
```

- **Every change links an issue. Every change goes via PR. Big Boss reviews every PR and posts a verdict, but does not merge. Karin merges.**
- Deployment after merge follows `docs/DEPLOYMENT.md` (Path A for data-only updates, Path B for code).

## Conventions

Skills refer to the `gh` CLI. On a machine where `gh` isn't logged in, use the GitHub connector/MCP tools for the same operations (create issue, comment, label, sub-issue).

- **Create an issue**: `gh issue create --title "..." --body "..." --label needs-triage`
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`
- **List issues**: `gh issue list --state open --label needs-triage`
- **Sub-issues**: `gh issue edit <parent> --add-sub-issue <child>` (gh 2.94+), or put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub native issue dependencies, `gh issue edit <child> --add-blocked-by <blocker>`, or a `Blocked by: #<n>` line at the top of the child body.
- **Comment**: `gh issue comment <number> --body "..."`
- **Labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: comment with the explanation, then `gh issue close <number>`.

File issues only into `jeunjetta/market-movers-timeline`.

## Pull requests as a triage surface

**PRs as a request surface: no.** Requests come in as issues (forms or chat), not as outside PRs.

## When a skill says "publish to the issue tracker"

Create a GitHub issue in this repo.

## Privacy

Never paste Karin's own trades, holdings, stop levels or personal coin positions into an issue, PR or comment that could become public. Refer to them only as "personal trading data" and link #1.
