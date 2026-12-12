# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

Every triaged issue carries **one state** from the table above.

## Category labels (what kind of request)

| Label | Use for |
| ----- | ------- |
| `bug` | Something isn't working |
| `enhancement` | New feature or request |
| `content` | Wording, labels, copy, published text |
| `data` | Events sheet, seed spreadsheet, sync feed, price data |
| `privacy` | Anything touching the privacy rule (#1) |

## Priority labels

| Label | Meaning |
| ----- | ------- |
| `P0` | Do first (e.g. privacy) |
| `P1` | Next |
| `P2` | Later / housekeeping |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from the first table.
