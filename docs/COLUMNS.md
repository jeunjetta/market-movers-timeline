# v3 column guide

Plain-English guide to every column in the v3 data model. For Karin, and for the agents who fill the Google Sheet.

**Source of truth:** [`db/schema-v3.sql`](../db/schema-v3.sql). Also used: [`docs/SCHEMA.md`](./SCHEMA.md), ADR-009 in [`docs/DESIGN_CHOICES.md`](./DESIGN_CHOICES.md), [`docs/v3-decisions.md`](./v3-decisions.md), and the v3 loader (`server/v3-sheet-loader.ts`).

The database has **zero foreign keys**. The loader checks that every referenced id exists. Public reads keep only live rows (`staging IS NULL`). Store times as UTC (`TIMESTAMPTZ`, or Unix ms on `price_bars`). The site shows US Eastern with an `ET` label.

Public routes return null actor names for staged actors and for names containing `@` or `＠` (PR #112). All times are stored and returned by the API in UTC; the site displays US Eastern (PR #113 and #114).

The loader still reads the seven v2 tabs: `movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`. The `links` tab becomes the `edges` table. Never load `staging_shinycoin_events`. Never put personal trades, holdings, or positions in any public tab (#1). A sheet row whose meaningful fields are all empty or whitespace is skipped; default-false `is_commentary` / `is_forecast` do not keep a blank row. The loader reports how many rows it skipped.

---

## Shared columns (every editorial table)

These sit at the end of `actors`, `movers`, `price_move`, `event_groups`, `sources`, `verified`, `edges`, and `pending_submissions`. `price_bars` has none of them.

### Staging

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `staging` | Marks a row that is not live yet, or is withdrawn. Blank / NULL means live. Soft-delete with `delete`; keep the row. | `new` / `review` / `edit` / `delete` / `archive`, or NULL (= live) | No |
| `staging_note` | Free note, flag, or comment link for whoever checks the row. **Never public.** | Free text | No |

Setting a node to `staging='delete'` also marks its edges `delete` (D14). Hard-deleting a node removes its edges. A live edge may not point at a deleted row.

### Audit (six columns)

Times are UTC. `*_by` values are `actors.id`. Blank `created_by` loads as `act-system-import`. Sheet names such as "Market Hound" resolve to actor ids.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `created_by` | Who created the row. | An `actors.id` | Yes |
| `updated_by` | Who last edited the row. | An `actors.id`, or blank | No |
| `verified_by` | Who checked the row. On `verified` this is the verifier and is required. | An `actors.id`, or blank (except `verified`) | No on most tables; **Yes** on `verified` |
| `created_at` | When the row was created (UTC). | Timestamp | Yes (defaults to now) |
| `updated_at` | When the row was last edited (UTC). | Timestamp, or blank | No |
| `verified_at` | When the row was checked (UTC). On `verified` this is required. | Timestamp, or blank (except `verified`) | No on most tables; **Yes** on `verified` |

---

## `actors`

People, organisations, regulators, verifiers, agents, and signed-in site users. Every name is public (D1). Agents are real rows: `act-market-hound` ("Market Hound"), `act-shiny-coin` ("Shiny Coin"), both tagged `agent`. System import is `act-system-import`.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable actor id, usually `act-…`. | Unique text | Yes |
| `name` | Public display name. | Non-empty text | Yes |
| `entity_type` | What kind of actor this is. The loader accepts `organization` and stores `organisation`. | `person` / `organisation` / `regulator` / `verifier` / `system` | Yes |
| `tags` | Extra labels. Sheet cells may use `\|` or `,`. | Subset of `registered_user` / `operator` / `agent` / `system` (empty list allowed) | Yes (defaults to `[]`) |
| `clerk_user_id` | Clerk user id, only for registered site users. Never show this on the public site. | Unique text, or blank | No |
| `credibility` | How reliable this actor is as a source. | `high` / `medium` / `low` / `unknown`, or blank | No |
| `bio` | Short public description. | Free text | No |
| `ticker` | Optional bare market ticker, with no exchange prefix. Class shares such as `BRK.B` are allowed. The privacy guard reads this field on live organisation and regulator rows. | Text such as `COIN`, `TSLA`, or `BRK.B`, or blank | No |

Plus staging and the six audit columns.

---

## `movers`

One catalyst, claim, or market-moving event. Timeline events come from this table.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable mover id. | Unique text | Yes |
| `content_hash` | Optional dedupe hash of the content. | Text, or blank | No |
| `start_at` | When the event started or was announced (UTC). | Timestamp | Yes |
| `start_variance` | Uncertainty around `start_at`, in seconds. `0` means exact. The sheet may use `30s`, `5m`, `1h`, `1d`, `2w`. | Integer `>= 0`, or blank | No |
| `end_at` | Optional end of a duration event (UTC). | Timestamp `>= start_at`, or blank | No |
| `end_variance` | Uncertainty around `end_at`, in seconds. | Integer `>= 0`, or blank | No |
| `short_text` | Headline / short label. | Non-empty text | Yes |
| `long_text` | Full description. | Non-empty text | Yes |
| `type` | Kind of mover (`announcement`, `rumor`, `speech`, `data_release`, …). UI `category` is this value (#103). | Non-empty text | Yes |
| `num_views` | Optional engagement count. | Integer `>= 0`, or blank | No |
| `potential_impact` | How large an impact this mover might have. UI `severity` is this value; NULL maps to `unknown` (#103). | `high` / `medium` / `low` / `unknown`, or blank | No |
| `perceived_impact_pathway` | How the mover is believed to reach the price. Shown in the UI next to `whoBenefits`. | Free text | No |
| `who_benefits` | Who comes out ahead from the mover (for example short sellers, bond holders, the US dollar). Not the same as `perceived_impact_pathway`. UI `whoBenefits` (#120). | Free text, or blank | No |
| `is_commentary` | Marks opinion or commentary, not a real market event. UI `isCommentary` (#120). | `true` / `false` (sheet also accepts `yes` / `no` / `1` / `0`) | Yes (defaults to `false`) |
| `is_forecast` | Marks a scheduled forecast (sheet movers column Q). UI `isForecast` (#139). | `true` / `false` (sheet also accepts `yes` / `no` / `1` / `0`) | Yes (defaults to `false`) |

Plus staging and the six audit columns.

### Event title rule (Karin, 2 Jan 2027)

The event title is `movers.short_text`. For a past forecast (`is_forecast` true and `start_at` already passed), the site shows the latest live `verified.short_text` instead, so the rule applies to that field too.

Write the title as a plain, specific sentence: **source + who did what (plain words) + what moved**. Name the real trigger, such as the report, post, speech or filing.

- No headline shorthand, for example "weighs", "eyes", "mulls", "hawkish", "slams", "soars on", "green light", "rout", "wipeout", "blowout" or "blockbuster".
- Bad: "Trump weighs Iran strikes, oil jumps"
- OK: "Trump considering Iran strikes, oil jumps and Bitcoin slides"
- Best: "New York Post reports Trump considering Iran strikes, oil jumps and Bitcoin slides"
- Bad: "Fed hawkish, yields up"
- Best: "Powell says at Fed press conference rates stay high longer, Treasury yields rise and Nasdaq falls"

Only name a source that the row's `long_text` or its sources support. Keep the title within 80 characters; if the best form does not fit, drop filler words but keep the source, who did what, and what moved. This rule takes precedence over keeping `short_text` near-verbatim to the source. When rewriting an existing title, append the old title to `staging_note`.

---

## `price_move`

A measured move in one ticker. These are annotations on the movers they belong to, not timeline events. Attach them with a `triggered_by` edge (`price_move` → `mover`). Calculations: ADR-009.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable price-move id. | Unique text | Yes |
| `ticker` | Market symbol, e.g. `BTC-USD`. | Non-empty text | Yes |
| `start_at` | Start of the measured window (UTC). | Timestamp | Yes |
| `start_variance` | Uncertainty around `start_at`, in seconds. | Integer `>= 0`, or blank | No |
| `end_at` | End of the measured window (UTC). A point-in-time row may use the same time as `start_at`. | Timestamp `>= start_at`, or blank | No |
| `end_variance` | Uncertainty around `end_at`, in seconds. | Integer `>= 0`, or blank | No |
| `price_before` | Price at `start_at` (ADR-009). | Number, or blank | No |
| `price_after` | Price at `end_at` (ADR-009). | Number, or blank | No |
| `price_delta` | Absolute change: `price_after - price_before`. Sheet formulas may fill this. | Number, or blank | No |
| `price_delta_pct` | Percent change: `price_delta / price_before * 100`. UI moves use this value on `price_move` rows linked by `triggered_by` (#103). | Number, or blank | No |
| `bounce_back` | Whether price retraced after `end_at`, over a window the same length as the move (ADR-009). `yes` = has retraced at least 50%; `partial` = 25% to under 50%; `no` = under 25%. | `yes` / `partial` / `no`, or blank | No |

Plus staging and the six audit columns. The old `mark_for_delete` column is gone; use `staging='delete'`. On the current `price_move` tab, column M is `staging` and column N is `staging_note`. The loader matches header names, not letters.

---

## `event_groups`

A named cluster of related movers or price moves. Membership is a `member_of` edge, not a list column. Event groups stay a separate grouping; they are not the UI `category` (#103).

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable group id. | Unique text | Yes |
| `short_text` | Group name / headline. | Non-empty text | Yes |
| `long_text` | Longer description. | Free text | No |
| `group_type` | Kind of cluster (`narrative`, `sector`, `correlation`, …). | Free text | No |
| `start_at` | Start of the group's span (UTC). | Timestamp | Yes |
| `end_at` | End of the group's span (UTC). | Timestamp `>= start_at` | Yes |

Plus staging and the six audit columns.

---

## `sources`

One row per sheet source id. Sources are nodes. A citation is a `cites` edge, not columns on this table. Duplicate URLs are allowed, so two sheet rows that share a URL keep their own ids and labels (#175). The loader fills `publisher` from the URL host.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable source id from the sheet. | Unique text | Yes |
| `url` | The source URL. Several rows may share one URL. | Must start with `http://` or `https://` | Yes |
| `publisher` | Site domain, e.g. `coindesk.com`. | Text, or blank | No |
| `source_type` | Kind of source. | `article` / `tweet` / `filing` / `video` / `press_release` / `report` / `blog` / `forum` / `data_feed`, or blank | No |
| `title` | Title from this sheet source row. Per-citation titles live on the `cites` edge as `context_title`. The site shows `context_title` for that event, and falls back to this row's title only when the citation has none. | Free text | No |
| `published_at` | Canonical publish time (UTC). Per-citation times live on the `cites` edge as `context_at`. | Timestamp, or blank | No |

Plus staging and the six audit columns.

The current sheet `sources` tab still has `target_id` and `target_type` (`mover` / `verified`). The loader turns those into `cites` edges and does not store them on `sources`.

---

## `verified`

A fact-check of one mover. History is append-only: several rows per mover are allowed. Latest live row = the live row with the greatest `verified_at` for that mover. When two live rows share `verified_at`, the higher `id` is latest. The timeline mapper and `getPublicVerificationLookup` use that same rule. UI `status` is that latest live `conclusion`, or `unverified` if there is none (#103).

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Surrogate id. Loader default for the first row of a mover: `ver-<id_mover>`. | Unique text | Yes |
| `id_mover` | The mover being checked. Must exist in `movers.id`. | Mover id | Yes |
| `confidence` | How sure the verifier is. | Integer `0`–`100` | Yes |
| `conclusion` | Verdict. | `confirmed` / `refuted` / `inconclusive` / `pending` | Yes |
| `short_text` | Brief verdict. | Non-empty text | Yes |
| `long_text` | Full reasoning. | Non-empty text | Yes |
| `other_motive` | Notes on bias or an alternative explanation. | Free text | No |

Plus staging and the six audit columns. On this table `verified_by` and `verified_at` are required. UNIQUE (`id_mover`, `verified_by`, `verified_at`). The v2 sheet may still send `id_verifier`; the loader maps that to `verified_by`. If `verified_at` is blank, the loader uses `created_at`, then load time.

---

## `edges`

Every connection, including citations. Replaces the v2 `links` table. `from_id` / `to_id` point at whatever table `from_type` / `to_type` names. No self-loops. UNIQUE (`from_id`, `from_type`, `to_id`, `to_type`, `type`).

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Stable edge id. Citation edges from the loader use `cite-<old source id>`. | Unique text | Yes |
| `from_id` | Id of the start node. | Existing id in the table named by `from_type` | Yes |
| `from_type` | Kind of start node. | `mover` / `price_move` / `event_group` / `actor` / `verified` / `source` | Yes |
| `to_id` | Id of the end node. | Existing id in the table named by `to_type` | Yes |
| `to_type` | Kind of end node. | `mover` / `price_move` / `event_group` / `actor` / `verified` / `source` | Yes |
| `type` | Relationship. See allowed shapes below. | `triggered_by` / `contributes_to` / `in_response_to` / `in_anticipation_of` / `member_of` / `involves` / `friend_of` / `motivated_by` / `cites` / `other` | Yes |
| `skew` | Direction of the claimed effect. UI `whoBenefits` uses `skew` on `involves` edges, with `movers.perceived_impact_pathway` (#103). | `positive` / `negative` / `neutral` / `mixed`, or blank | No |
| `confidence` | How sure the author is of this edge. | Integer `0`–`100`, or blank | No |
| `context_title` | Per-citation title. Only on `cites`. | Free text, or blank | No |
| `context_at` | Per-citation time (UTC). Only on `cites`. | Timestamp, or blank | No |

Plus staging and the six audit columns.

**Allowed `from_type` → `type` → `to_type` shapes** (from the CHECK in `db/schema-v3.sql`):

| `type` | Allowed shape |
| --- | --- |
| `cites` | any `from_type` → `source`. `context_title` / `context_at` allowed only here. |
| `member_of` | `mover` or `price_move` → `event_group` |
| `involves` | `mover` or `event_group` → `actor` |
| `triggered_by` | `price_move` → `mover`, or `mover` → `mover` |
| `contributes_to` | `mover` → `mover` |
| `in_anticipation_of` | `mover` or `price_move` → `mover` |
| `in_response_to` | any allowed `from_type` → any allowed `to_type` |
| `friend_of` | same as `in_response_to` |
| `motivated_by` | same as `in_response_to` |
| `other` | same as `in_response_to` |

`cites` is the natural edge for pointing at a source. That is guidance for editors, not a schema rule.

An edge typed `other` is a catch-all for a relationship that no existing type fits, for example a future visitor suggestion. `other` edges are live and are picked up by a periodic human review.

The sheet `links` tab loads every type except `cites`. `cites` edges are built from the `sources` tab.

---

## `price_bars` (brief)

Machine-loaded closed candles. Not editorial, not in the sheet, no staging, no audit block. UI BTC 1h / 24h moves are read from these bars at the mover's time; missing bars stay null and the UI hides them (#103).

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `ticker` | Market symbol. | Text | Yes |
| `interval` | Bar size, e.g. `1h`, `6h`, `1d`. | Text | Yes |
| `ts_ms` | Bar open time, Unix milliseconds. | Integer | Yes |
| `close` | Close price. | Number | Yes |
| `volume` | Candle volume when the upstream feed included it. `reset:v3` keeps this value across a sheet reload. | Number, or blank | No |
| `source` | Where the bar came from. | e.g. `coinbase`, `yahoo`, `fred`, `hyperliquid`, `sheet` | Yes |
| `fetched_at` | When the bar was fetched, Unix milliseconds. | Integer | Yes |

Primary key: (`ticker`, `interval`, `ts_ms`).

---

## `pending_submissions` (brief)

Visitor proposals written by the site. Not in the sheet. `submitter_email` and `staging_note` are never public.

| Column | Intent | Allowed values | Required? |
| --- | --- | --- | --- |
| `id` | Submission id. | Unique text | Yes |
| `submitter_id` | Clerk user id. Join to `actors.clerk_user_id`. | Text | Yes |
| `submitted_at` | When it was submitted (UTC). | Timestamp | Yes (defaults to now) |
| `status` | Moderation state. | `pending` / `approved` / `rejected` | Yes (defaults to `pending`) |
| `reviewed_by` | Moderator id. | Text, or blank | No |
| `reviewed_at` | When it was reviewed (UTC). | Timestamp, or blank | No |
| `rejection_reason` | Why it was rejected. | Free text | No |
| `short_text` | Proposed headline. | Text | Yes |
| `long_text` | Proposed description. | Text | Yes |
| `type` | Proposed mover type. | Text | Yes |
| `start_at` | Proposed start (UTC). | Timestamp | Yes |
| `source_urls` | Proposed source URLs. | List of text, or blank | No |
| `submitter_email` | Clerk session email. Never public. | Text, or blank | No |
| `submitter_name` | Clerk session name. | Text, or blank | No |
| `submitter_category` | Optional profile category. | Text, or blank | No |
| `submission_kind` | What the visitor proposed. | `event` / `event_update` / `event_delete` / `comment` / `comment_update` / `comment_delete` / `causal_link` / `causal_link_update` / `causal_link_delete` / `entity_relation` / `entity_relation_update` / `entity_relation_delete`, or blank | No |
| `payload_json` | Proposal body with attribution fields stripped. | Text, or blank | No |

Plus staging and the six audit columns. `created_by` defaults to `act-system-import` so the current visitor insert still works.

---

## Changed from v2

Compared with the v2 sheet / v2 tables in `docs/SCHEMA.md`:

**Removed**

- Table `links` (replaced by `edges`).
- `sources.target_id` and `sources.target_type` (replaced by `cites` edges).
- `verified.id_verifier` (D3A). The verifier is `verified.verified_by`, an actor id.
- `verified` composite primary key (`id_mover`, `id_verifier`, `created_at`). `verified` now has its own `id`.
- `mark_for_delete` (replaced by `staging='delete'`).
- `is_public` on actors (D1: every name is public).
- An older scratch `price_move` column named `staging` is not the live staging field. On the current tab, M is `staging` and N is `staging_note`.

**Renamed / moved**

- `links` → `edges`.
- Old `verified.created_at` (when the check happened) → `verified.verified_at`.
- Old `sources.title` / `published_at` on repeated URLs → `edges.context_title` / `context_at` on the `cites` edge.
- Percent change is stored as `price_delta_pct`. The loader still accepts the old `pct_move` CSV header as `price_delta_pct`.

**Added**

- `edges`, including type `cites` and node kinds `verified` / `source`.
- `sources.publisher`; one `sources` row per sheet source id. Duplicate URLs are allowed (#175).
- `actors.tags`, `actors.clerk_user_id`; `entity_type` value `system`.
- `actors.ticker` (optional bare ticker; ADR-012).
- `staging` and `staging_note` on every table except `price_bars`.
- Six audit columns on every table except `price_bars`.
- `event_groups.start_at` and `end_at` are required.
- `price_move.start_at` remains required; `end_at` stays optional.

---

## Sheet vs database

The loader reads CSV **header names**, not column letters. Tabs: `movers`, `verified`, `price_move`, `event_groups`, `actors`, `links`, `sources`.

| Sheet | Database |
| --- | --- |
| `links` tab | Loads into `edges`. `cites` is rejected on this tab. |
| `sources.target_id` / `target_type` | Become `cites` edges (`from` = the target, `to` = the unique source). Not stored on `sources`. |
| `verified.id_verifier` | v2-only. Used only when `verified_by` is blank; stored as `verified.verified_by` (actor id). |
| `verified.created_at` | v2-only as the check time. Used as `verified.verified_at` when `verified_at` is blank. |
| `price_move.price_delta_pct` | Stored as `price_delta_pct`. |
| `price_move` columns M / N | M = `staging`, N = `staging_note` (Karin). Other tabs: use the header row. |

Columns the current sheet often lacks, and how the loader fills them:

| Database column | Loader fill / default |
| --- | --- |
| `movers.content_hash` | Sheet value if the header is present; otherwise NULL. |
| `actors.tags` | Split the sheet cell on `\|` or `,`. If blank: `['agent']` for `act-market-hound` / `act-shiny-coin`, `['system']` for `act-system-import`, otherwise `[]`. Missing seed actors are inserted with those tags. |
| `actors.clerk_user_id` | Sheet value if present; otherwise NULL. |
| `sources.publisher` | Always the URL host, `www.` stripped. Not read from the sheet. |
| `verified.id` | Sheet `id` if present; otherwise `ver-<id_mover>` for the first row of that mover, then `ver-<id_mover>-2`, `-3`, … |
| `verified.verified_at` | Sheet `verified_at`, else sheet `created_at`, else load time. |
| `edges.context_title` / `context_at` | NULL on `links` rows. On `cites` edges: the old sources row's `title` and `published_at`. |
| `created_by` | Sheet name or id, resolved to `actors.id`. Blank → `act-system-import`. |
| `created_at` | Sheet timestamp if present; otherwise load time. |
| `updated_by` / `updated_at` / `verified_by` / `verified_at` | Sheet values when present; otherwise NULL. On `verified`, `verified_by` is required (`verified_by` or `id_verifier`). |

---

## Old UI fields → v3

Karin's final mapping for #103. The T5 mapper is not in the tree yet; this is the decided source for each old field.

| Old UI field | v3 source |
| --- | --- |
| `severity` | `movers.potential_impact` only. NULL → `unknown`. |
| `category` | `movers.type`. Event groups stay a separate grouping. |
| moves (`btcMove1hPct` / `btcMove24hPct` and linked moves) | `price_delta_pct` of `price_move` rows linked by `triggered_by` edges, plus BTC 1h / 24h from `price_bars` at the mover's time. Null when no bars; the UI hides those. |
| `whoBenefits` | #103: `movers.perceived_impact_pathway` text, plus `skew` on `involves` edges. #120: `movers.who_benefits`. `skew` on `involves` edges stays an extra signal. |
| `status` | Latest live `verified.conclusion`; else `unverified`. |
| `isCommentary` | #103: Dropped. No v3 source. #120: `movers.is_commentary`. |
| `isForecast` | #139: `movers.is_forecast`. The Expected badge shows only while the forecast start is still ahead of now. |
