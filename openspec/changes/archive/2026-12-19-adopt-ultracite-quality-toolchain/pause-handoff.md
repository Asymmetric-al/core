# Handoff: the quality-toolchain migration (AL-2728)

**Status (17 December 2026).** `final-handoff.md` supersedes this file as the handoff of record. This file is kept as history for two reasons: section 6 is the only place that quotes the owner's decisions, which `design.md`, `tasks.md` and `evidence.md` cite by ID, and section 0 records the merge order those documents refer to. Its figures, its order and its next steps are not current; where it and `final-handoff.md` disagree, `final-handoff.md` is right. **Amendment of 17 December 2026 (delegated owner decision D7):** the instruction to delete this file at close-out is withdrawn, because deleting it would orphan those references.

First written on 20 November 2026, when the owner paused the work. Rewritten on 1 December 2026 for the agent that
resumes it, after develop had moved about 2,300 commits. The pause is over: the stack it waited for has merged.

This file says where the work stands, what changed during the pause, what is left in order, and what to do first.
`design.md` remains the plan (v11), `tasks.md` the checklist and `implementation-guide.md` the working rules.

**Read section 0 first.** The 12 December train update governs the landing order.
Section 6 is the current decision list. Sections 1 to 5 and 7 to 11 are the body of 1 December
2026, kept as history: their figures, their order and their recommendations are superseded wherever section 0,
section 6, `design.md`, `tasks.md` or `implementation-guide.md` say otherwise. The step-by-step lists of section 7
still apply where section 0 does not contradict them.

**Update of 10 December 2026.** Step 0 of section 7 is done as task TK-1: its `openspec` update is the design's
amendment of 10 December. The cohort upgrade (UP-1) now comes before the formatter, so that Oxfmt's output changes
once (E86). Evidence E85 to E88 records the state of develop at `5ad471c58`. UP-1 moves the cohort to Ultracite 8.3.2,
Oxlint 1.96.0, Oxfmt 0.81.0 and TSRS 7.1.0-beta.tsrs7, not to the newest releases, because of two upstream
regressions (decision 6.15, E91). The owner's decisions of the same day are 6.13 and 6.16 to 6.19 (section 6).

The 20 November version of this file is in the git history at `ac61fe5bd`. This file is kept at close-out (amendment of
17 December 2026, see the status note); `final-handoff.md` supersedes it.

## 0. Current state and order (12 December 2026)

### Merge train update

#3139 landed on `develop` as `28e2751f86`. #3202 merged the other nine heads as `da515a51e1`.
This integrated TK-1, the LC-0 repairs, UP-1, SD-2 and PS-1. The train kept #3147 separate from #3143 and
preserved the GraphQL retirement in `19f9f836d1`. Section 0.1 records the inputs before integration.

At `efbc8b836a`, `node tooling/quality/lint.mts --typed --format json` checked 5,911 files with zero diagnostics
after applying the pending list. The pending verifier accepted 787 scopes against `28e2751f86`. The program
inventory and lint counts were regenerated in `beeae13a73` and `f85ecdc4eb`. The latter records 195,375
findings with all rules enabled. These tools remain inactive in the default lint and formatting commands.

#3211 merged into develop as `5dab24b101`. It restored clean candidate lint and added a check for TypeScript
program ownership. #3215 then fixed a sign-in race on develop at `b2c20613d6`.
#3216 merged as `b0d4d03946` and removed sixteen temporary React exceptions. E107 records
the measurements for that change. #3218 then merged at `cdd69030b1`, the base for formatter integration.

Steps 1 to 6 are integrated on `develop`. PR #3220 merged FC-1, FC-2, and the WF-2 formatter half at
`b54be35a31` (preserving `.git-blame-ignore-revs` target `7f1439f1e9` as an ancestor of `develop`; E108–E110),
and PR #3225 merged LC-1, the WF-2 lint half, and BC-1 at `c3c0126123` (head `e7cd7687f7`, 8/8 required CI
checks + `integration-gate` green; E111–E113): public lint commands, workspace scripts, pre-commit, CI,
preflight, agent edit hooks, and all ESLint-bound tests run Oxlint + TSRS and the three narrow ESLint
bridges, general ESLint configurations are retired, and `docs/ai/rules/code-quality.md` is in place.
Decision 6.12 is implemented in `ban-source-comments` D5 and design L7.

PR #3227 merged task 7.3 (`RS-up1-rules`) at `87f1feb3b4` (35/35 CI checks green; E114), and PR #3228 merged the task 7.2 (`RS-db-types`) generator, inventory, and verifier foundation at `69202a4f23` (33/33 CI checks green). Task 6.1 (`M1`) is prepared on `chore/AL-2728-m1-spacing` with mechanical commit `2cd47c36fd7be85d1e30658471a0cc3353c6b42f` (E115).

### 0.1 Pull requests before integration

Heads and bases checked on 11 December 2026, and #3147's on 12 December.

<!-- prettier-ignore -->
| Pull request | What | Base | Head |
|---|---|---|---|
| #3139 (draft) | TK-1 (task 1.4), including the WP-B fixes (`3ac39ed7c`) and the launcher's Unicode-theme fix (`b91c165e6`), on develop `e26640683` (E100) | develop | `fbb889d29` |
| #3141 (draft) | LC-0, the repairs outside the React surfaces and packages | #3139 | `72e8ed85b` |
| #3143 (draft) | LC-0, packages | #3141 | `f4bcab34a` |
| #3144 (draft) | LC-0, React surfaces | #3141 | `43d8857e0` |
| #3145 (draft) | UP-1, the cohort upgrade (task 2.6) | #3141 | `36d042ffa` |
| #3153 (draft) | The plan update of 11 December | #3145 | `248e49d7b` |
| #3181 (draft) | PS-1, the scope of parity rules a preset also turns on (task 5.2a, decision 6.20) | #3153 | `02ba9187f` |
| #3183 (draft) | The answers to the review threads left open on #3139 (E99), and the records of #3139 on develop `e26640683` (E100) and of #3147 on develop `7f94f3a91` (E101) | #3181 | this pull request |
| #3147 | The staff idle-limit sign-out retry (decision 6.17), on develop `7f94f3a91` (E101) | develop | `c692ffa11` |
| #3158 (draft) | SD-2, the shadcn upstream-review baseline (task 4.5a) | develop | `097aa0f30` |

#3139 took develop `e26640683` late on 11 December 2026 (E100). #3147 took develop `7f94f3a91` on
12 December 2026 (E101). #3158 branched from `34f6a9d11` (#3154).

### 0.2 Current figures

At `65bef3f3d6` (E109), before the mechanical pass, typed lint with the pending list applied reported zero findings in 5,933 files.
The verifier accepted 771 pending scopes against `cdd69030b1`. All sixteen temporary React entries and matching admission
rows have been removed. The three earlier, non-React admissions remain until their repairs.

- With all rules on, 1,382 rows account for 198,144 findings. Readable spacing accounts for 94,814,
  leaving 103,330 others, including 15,843 brace findings.
- The inventory covers 5,759 files and 29 programs, including 14 product workspaces. On same-repository
  pull requests the unit matrix checks tracked TypeScript ownership and compiles the root, scripts and tooling
  programs even when the affected workspace step selects nothing. The Base UI fixture has its own compiler
  step in `bun run test:e2e:base-ui`. Fork pull requests skip the unit matrix.

**Pre-integration measurements**

- **Pending list.** At the heads above, `lint-pending.mts --base origin/develop` verified 802 entries on #3141,
  #3143 and #3144 and 786 on #3145. None adds or widens an entry against its merge base. Develop has 833 at
  `236ddca17`. PS-1 verifies 805: #3145's 786 and the 19 one-time entries that design L5's amendments of
  11 December admit (E96 to E98). #3139 verifies 785 since it took develop `e26640683`, where the list has 814.
  Against its old head's 803, the deleted `packages/graphql` took 17 entries with it, and one more went clean
  (E100). The figures of the layers above it were measured before that.
- **All rules on** (`lint-counts.json`). TK-1 recorded 192,916 findings at `b91c165e6`. Since it took develop it
  records 196,217, measured at `691cdbc52` (E100). #3141 records 191,975 at `1f9d6dd9f` and #3145 records 191,612
  at `4b7ff231f`, both measured before that. Each of the four layers above TK-1 gained 181 findings when it took
  TK-1's configuration, which now lints the API-contract suite and one acceptance probe.
- **With the pending list applied** (E95). On 10 December the coordinator combined packages at `f4bcab34a`
  (including #3141 at `72e8ed85b`), React at `43d8857e0` merged without a commit, and the #3147 patch at
  `89ca6550c`. Whole-repository typed lint reported zero findings. `bun run lint:query` passed all six tasks, the
  pending list verified with 802 entries, and `eslint-parity.mts --check` passed. The program inventory of one
  branch does not describe the combined tree; it is regenerated from the merged revision. With develop's change up
  to `236ddca17` added on 11 December, typed lint reports four findings in test code develop added, and the parity
  record gains one oracle path. On #3139's new head, develop's test code adds seven findings (E100). E102 records the
  integrated result for task 5.5a.
- **The size of the repair work** (E92). At `1f9d6dd9f`, 91,308 of #3141's 191,975 findings (47.6%) are
  `anti-slop/require-readable-spacing`, which M1 clears. That leaves 100,667 others before M2, including 15,086
  `eslint/curly`. Measure progress from the count record at a stated revision. The pending list counts scopes.
- **The shadcn ESLint ledger** allows 1,098 findings in 84 files on #3141 and #3145 (E92). #3158 reconciles the
  shadcn upstream-review baseline (task 4.5a, E93).
- **Root programs on pull requests** (E92). The unit matrix runs on every same-repository pull request with no
  changed-path filter, so `tests/unit/scripts/typescript-root-programs.test.ts` compiles the root, `scripts/` and
  `tooling/` programs on each of them. Fork pull requests are not covered; covering them is optional and not required
  for this change.

### 0.3 The remaining work, in order

This is the one current order. Section 7 holds the detailed lists for the formatter, LC-1, M1 and M2, the repairs and
close-out.

1. **TK-1** merged in #3139, including the WP-B fixes.
2. **LC-0** merged in #3202. E102 covers the subsequent findings on develop and both regenerated records.
3. **UP-1, PS-1 and SD-2** merged in #3202, including the plan update and review responses. The cohort stays
   frozen through M1, M2 and the manual repairs. The compiler stays at 7.1.0-beta (decision 6.16).
4. **PF-1, the "before" record** (task 4.5b), recorded on develop at `bad6bc1e9` before any switchover (E94).
5. **FC-1, FC-2 and WF-2's formatter half**, in one pull request and one owner-coordinated develop window (decision
   6.5; section 7 step 1). Recheck the live shadcn baseline on FC-2’s immediate parent (task 4.5a).
6. **BC-1, then LC-1 and WF-2's lint half** (section 7 steps 4 and 5). LC-1 carries into CI all six oracle rules
   (design L10), Core's own rules (decision 6.3) and the Query bridge, checks the parity record on the cutover
   revision before any ESLint input changes, moves its rule list into config-owned data before the JSON goes, settles `react/no-deprecated` (decision 6.7), and decides each
   Landmines rule under decision 6.13. LC-1 must keep the prohibition on one-time React entries
   (design L5, second amendment, E106).
7. **M1, then M2** (section 7 step 6).
8. **MK-1, then the RS-\* work** (section 7 step 7), including RS-db-types (#3142, task 7.2) and RS-up1-rules (task
   7.3).
9. **Close-out** (section 7 step 8): WF-5, WF-7, PF-1's "after" record, CL-1 and OS-1. Complete the three negative TS-3
   controls through the hosted unit sharding used by CI (task 3.4, E104 to E106). Decision 6.16 freezes the compiler version only.

**Review and authority.** Required CI on a stacked pull request, a review by another model family and an owner
decision each answer a different question: whether the head passes the gates, whether the change is right, and
whether it is wanted. A handback reports all three for its head.

## History: the body of 1 December 2026

Sections 1 to 5 and 7 to 11 below are kept as written on 1 December 2026, with later notes marked by date. Section 0
supersedes their figures and their order.

Facts below were measured or inspected at develop `6cf20a1ea` on 1 December 2026 unless a line says otherwise. The 50
commits after it, up to `6ae9fe9e1` (#2901, AL-2681), touch no file this work edits: `scripts/` apart from
`vercel-production-readiness.mjs`, `tooling/`, the root manifests, `.github/`, `.husky/`, `oxlint.config.mts` and this
directory are unchanged. They do add product code and about 3,000 lines of tests, so the counts below are already low.

## 1. In brief

The change moves Core from ESLint and Prettier to Oxlint and Oxfmt (through Ultracite, with its anti-slop rules),
runs typed lint on TSRS, and moved the native compiler to TypeScript 7.1.0-beta. It ends with no lint debt.

- **Done: 20 of the 35 task lines.** At the pause that was roughly 35 to 40 percent of the effort; with the debt half
  again as large, it is less now. The done lines cover the plan, the tool install, the
  compiler move, all preparation for the formatter and the linter, and eight lint repairs. All of it is on develop:
  #2730, #2731 and #2738 merged on 20 and 21 November 2026.
- **Active on develop:** the TypeScript 7.1.0-beta compiler, and type-checking of root configuration, `scripts/` and
  `tooling/`. **Not active:** `bun run lint` is still ESLint and `bun run format` is still Prettier. Nothing checks new
  code against the new lint policy.
- **Not done:** the two switchovers (formatter, then linter), the two mechanical passes, the repairs and close-out.
- **The debt grew by half during the pause.** There are now 146,691 typed findings with every rule on, against 98,639 at
  the pause. Tests hold 101,483 of them. After the spacing pass (M1) about 81,000 remain, against about 55,000
  expected at the pause.
- **The comment ban changes the plan.** #2754 (AL-2751, merged 23 November) bans new comments in source with a per-file
  ratchet. The plan relied on new comments in three places, and the ban adds a fourth rule of Core's own that the
  linter switchover must carry. See section 5.3 and the decisions in section 6.
- **The formatter switchover is larger than planned.** Since the plan was written, three more callers of Prettier have
  appeared: the agent edit hook, the pre-push format stage and `scripts/delete-comments.mjs`. All must move to Oxfmt
  in the same pull request (section 5.4).
- **Nothing blocks the next step except the decisions in section 6.** The other stack has merged, and no open pull
  request touches the files the switchovers edit.

## 2. Where everything is

<!-- prettier-ignore -->
| Item | State |
|---|---|
| Tracking issue | #2728, open, no comments since 19 November (Linear AL-2728) |
| #2730 | Merged 20 November as `b821d5a37`: the plan, the pinned tools (inactive), the first lint config, the launcher, the TSRS proof |
| #2731 | Merged 21 November as `1021bd0fa`: the compiler move, the program checks, and the formatter and linter preparation (inactive). Its branch was refreshed by two merges on 22 November (local time) that regenerated `lint-counts.json`, `program-inventory.json` and `pending.json` |
| #2738 | Merged 21 November as `c90e090d1`: eight LC-0 repairs (section 4.2) |
| #2921 | Merged 3 December as `70e6c81b1`: this file, `records/`, `lint-counts.json` re-measured, evidence E83 and E84, `tasks.md` state. It changed no code, config or test |
| TK-1 | Branch `chore/AL-2728-takeover-records`, from develop `5ad471c58` (10 December): step 0 of section 7, evidence E85 to E88 |
| Follow-up issue | #2732, open: compile the central tests (not part of this change). The owner added two comments on 25 November |
| Plan and records | This directory: `design.md` (plan v11), `tasks.md`, `implementation-guide.md`, `evidence.md` (E1 to E101), `council-record.md`, `requirement-map.md`, `program-inventory.json`, `lint-counts.json`, and `records/` (delegate briefs, reports and the LC-0 patch; its `README.md` is the index) |

**Pinned versions (design L1), unchanged on develop:** Ultracite 8.3.0 with one local patch
(`tooling/quality/patches/ultracite@8.3.0.patch`), Oxlint 1.94.0, Oxfmt 0.79.0, TSRS 7.1.0-beta.tsrs2,
`@typescript/native` as `typescript@7.1.0-beta` (root alias and 16 workspace pins), classic TypeScript 6.0.3 for the
compiler API, the parser and the editor. ESLint 10.13.0 and Prettier 3.9.10 still run the gates. `oxlint-tsgolint` is
not installed. UP-1 moves the first four to Ultracite 8.3.2 (the patch re-keyed as
`tooling/quality/patches/ultracite@8.3.2.patch`), Oxlint 1.96.0, Oxfmt 0.81.0 and TSRS 7.1.0-beta.tsrs7 (decision
6.15, E91); the compiler pins do not move.

**Commits of #2731, oldest first** (merge commits left out):

<!-- prettier-ignore -->
| Commit | Tasks | What it does |
|---|---|---|
| `6e24bf412` | TS-1, GEN-1a, RB-1 | Compiler to 7.1.0-beta: alias, 16 pins, lockfile; five Admin type annotations; `ES2023.Intl`; route types through `next typegen`; verifier and fixtures |
| `9154806ff` | FM-1, FM-2, FM-3, GEN-1b | `oxfmt.config.mts` (inactive); `scripts/lib/format-source.mts`, the one formatting adapter; every script that called Prettier then formats through the adapter |
| `db72f5c92` | TS-3 | `tsconfig.root.json`, `scripts/tsconfig.json`, `tooling/tsconfig.json` compiled by the root Turbo task `typecheck:programs`; lint-context programs for the central tests; `program-inventory.json` |
| `6013f3fd2` | SD-1 | `--refresh-local` and `--refresh-diffs` for `scripts/verify/shadcn-diff.mjs` |
| `60de1a3e9` | PL-0 | `tooling/quality/eslint-parity.json`, its generator, one seeded violation per mapped rule |
| `f1841022e` | PL-1 | The lint policy in `oxlint.config.mts`; `tooling/quality/pending.json`; `scripts/verify/lint-pending.mts`; `lint-counts.json` |
| `08ade687c` | PL-2 | The import tiers; scope controls for the tiers, Next, React JSX, Vitest and Playwright |
| `ab0c41f48` | review fix | A unit test that compiles the three root programs |
| `32629ceb5` | QB-1 | The Query bridge: `tooling/quality/eslint-query.config.mjs`, `lint:query` in six workspaces, its controls |
| `91b690649`, `ac61fe5bd` | records | The pause: records regenerated after a develop merge, E82, the first version of this file |

## 3. What is active on develop

<!-- prettier-ignore -->
| Thing | State |
|---|---|
| Compiler | **Active.** Every workspace `typecheck` and build uses TypeScript 7.1.0-beta. The rollback to 7.0.2 was rehearsed once (design L8) |
| Root, `scripts/`, `tooling/` type-check | **Active** in `bun run typecheck` (each workspace `typecheck` depends on `//#typecheck:programs`) and in the unit run (`tests/unit/scripts/typescript-root-programs.test.ts`). Pull-request CI still has no `typecheck:programs` step (risk 10.1) |
| `bun run lint`, lint-staged, CI lint | **Unchanged: ESLint**, including `core/no-comments` from #2754 |
| `bun run format`, `format:check`, CI format, pre-push format stage, agent edit hook | **Unchanged: Prettier** |
| Scripts that format generated output | Format through `scripts/lib/format-source.mts` (Oxfmt), except `scripts/delete-comments.mjs`, which arrived later and calls Prettier (section 5.4) |
| The new lint config and launcher | Installed, called by no script, hook or workflow. Run by hand: `node tooling/quality/lint.mts --typed` |
| `lint:query` | Scripts in six workspaces and at the root; not part of `lint`, hooks or CI |
| `verify:lint-pending`, `verify:eslint-parity` | No package scripts. Run by hand: `node scripts/verify/lint-pending.mts`, `node scripts/verify/eslint-parity.mts --check` |
| The migration's unit tests | **Active** in the sharded unit run: launcher, backend, parity, pending, scope, Query bridge, formatter and program tests |

## 4. Task status

`tasks.md` has the full wording and the verifying commit of each done task.

<!-- prettier-ignore -->
| Group | Done | Left |
|---|---|---|
| 1. Plan | 1.1, 1.2 | 1.3 OS-1 (final strict validation and reconciliation, at close-out) |
| 2. Tools, inactive | TC-1, TC-2, TC-3, TC-4, TF-1 | none |
| 3. Compiler | TS-1, GEN-1a, RB-1, TS-3 | none (the compiler stays at 7.1.0-beta in this change, decision 6.16) |
| 4. Formatter | FM-1, FM-2, FM-3, GEN-1b, SD-1 | FC-1 (switchover), FC-2 (the one formatting commit) |
| 5. Linter | PL-0, PL-1, PL-2, QB-1 | LC-0 (second half), BC-1, LC-1, WF-2 |
| 6. Mechanical fixes | none | M1 (spacing), M2 (safe autofixes) |
| 7. Repairs | none | MK-1 (module mocks), RS-\* (repairs by area) |
| 8. Close-out | none | WF-5, WF-7, PF-1, CL-1 |

### 4.1 Findings that can never be pending

Since #2731 merged, `scripts/verify/lint-pending.mts` refuses any pending entry that is absent at the merge base with
develop (`lint-pending.mts:152-160`). Counts may rise within an existing entry, but no rule and workspace pair can be
added or widened. Two kinds of finding therefore have to be **repaired** before typed lint can gate:

- **Parity findings:** a rule ESLint enforces today is never pending (design L5).
- **New pairs:** findings for a rule and workspace that had no entry when #2731 merged.

With the pending list applied, typed lint on develop reports **136 findings**:

- **7 parity findings:** the five purity sites of section 4.2, and two `import/no-duplicates` in
  `packages/api/src/follower-requests/index.ts:5` and `request.ts:4` (added by #2876).
- **129 findings in 50 new pairs** (39 rules). The largest are `vitest/valid-expect` in `packages/api` (20),
  `typescript/array-type` in `scripts` (14) and `typescript/no-useless-default-assignment` in `apps/admin` (13). By file,
  `packages/api/tests/unit/media-store.test.ts` holds 21, and two scripts under `scripts/e2e/` hold 26.

The Query bridge (`bun run lint:query`) reports the four `no-rest-destructuring` findings in
`packages/database/hooks/member-care.ts` (lines 220, 243, 252, 261). The verifier also reports **eight clean pending
entries** to delete. Re-measure all of this at the revision you start from: develop adds findings every day.

### 4.2 LC-0, site by site

<!-- prettier-ignore -->
| Site | Finding | State |
|---|---|---|
| `apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm.tsx` | `react/purity` ×2 | On develop via #2738. Uses value-only lazy `useState`, which `react/hook-use-state` flags (decision 6.8) |
| `apps/missionary/app/analytics/page-client.tsx` | `react/purity` | On develop via #2738. Same `react/hook-use-state` note |
| `apps/missionary/app/tasks/page-client.tsx` | `react/purity` (dead code) | On develop via #2738 |
| `packages/ui/components/primitives/motion-preset.tsx`, `ripple-button.tsx` | `import/no-duplicates` ×2 | On develop via #2738 |
| `apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options.ts` | `react/exhaustive-deps` | On develop via #2738, with its test |
| `apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx` | `react/refs` | **Superseded.** #2868 (`153ed1bbf`) rewrote the checkout: the repaired payment factory and the inline ESLint configuration comment (E64) are gone, and refs are read only in effects and handlers |
| `apps/admin/app/(app)/crm/giving-by-year-chart.tsx:164` | `react/purity` | **Redo.** File unchanged since the patch |
| `apps/donor/app/(dashboard)/donor-dashboard/history/page-content.tsx:343` | `react/purity` | **Redo.** File changed under AL-2681; the flagged line did not |
| `apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client.tsx:165` | `react/purity` | **Redo.** As above |
| `apps/donor/features/donor/components/donor-dashboard-main-body.tsx:415` | `react/purity` | **Redo.** As above |
| `apps/admin/features/support-hub/hooks/use-support-stats.ts:35` | `react/purity` | **Owner decision 6.4**, then repair |
| `packages/database/hooks/member-care.ts` | Query `no-rest-destructuring` ×4 | **Redo.** #2785 (`368e870a8`, AL-2677) added an `options` argument to two hooks and the first consumer that reads `error` after `isError` |
| `packages/api/src/follower-requests/index.ts`, `request.ts` | `import/no-duplicates` ×2 | **New since the pause.** Merge the two imports of `./requester` into one |

The full 17-repair patch, its report and the review are in `records/` (`patches/lc-0.patch`, `reports/lc-0.md`,
`reports/lc-0-review.md`). **Do not apply the rejected hunks.** Most of them no longer apply, and all but the
support-stats hunk add comments, which the ban forbids. What the redo needs:

- **One shared clock.** All five purity findings are `new Date()` during render. Reading the clock once in `useState`
  satisfies the rule but leaves an open view stale across midnight, a month end or a year end; that is why the review
  rejected those repairs. Develop has no shared clock. `useSupportNow` is Admin-only and does not handle a suspended
  tab. Build one hook in `packages/lib/hooks` (next to `use-time-ago`), for example
  `useCalendarNow(grain: "day" | "month" | "year")`:
  - implement it with `useSyncExternalStore` and module-scope `subscribe` and `getSnapshot`;
  - make the snapshot a stable key (`YYYY-MM-DD`, `YYYY-MM` or the year);
  - have `subscribe` arm a timer for the next boundary and also listen for `visibilitychange` and `focus`;
  - give it a `getServerSnapshot`, chosen per view: `null` until hydration, or the same key. These are
    server-rendered App Router views;
  - call it above any early return (the CRM chart returns at `:154`, before its clock read);
  - add no comments to it.

  Prove with a seeded control that typed lint reports neither `react/purity` nor `react/hook-use-state` on it.

- **Thread the clock through hidden reads.** The overview and history views also read the clock through helper default
  parameters (`overview-model.ts`; `getHistoryYearOptions` at `page-content.tsx:73`, `:255`, `:511`). Pass one value
  through all of them, or the views disagree at a boundary.
- **Pin each view with a test that rerenders the same mounted view across the boundary.** The history test must not
  mock `@asym/database/hooks`. The CRM chart takes its data as a prop and needs no module mock.
- **Member care.** Start from develop's file and keep the `options` arguments. Return a type that keeps every
  variant of the query result union: a distributive mapping, with no cast. Read `query.data` only in getters for
  `data` and the derived fields, including `useCareActivity`'s render-time memo dependency. Keep the result's keys and
  their order (the existing `Object.keys` test). Add a type-level test at
  each public hook and two tracking tests:
  - a status-only consumer does not re-render on a data-only change;
  - a data-only consumer does not re-render on a status-only change.

  Use a real `QueryProvider` with a fetch stub. `records/reports/lc-0-review.md` has the review's reasoning.

- **Ask the review for the two probes that caught the rejected repairs:** rerender a mounted view across a date
  boundary, and compile a consumer against the changed types.

## 5. What changed during the pause

### 5.1 The other stack merged

All six pull requests the pause waited for merged on 21 November 2026 (UTC). #2723, #2726 and #2727 merged into
#2725's branch and reached develop with #2725 (`8241b7b8f`). #2716 (`dde69ed24`) and #2722 (`b55d43a23`) merged into
develop directly. #2731 merged on top of #2725. The hold of design L12 is over.

<!-- prettier-ignore -->
| Pull request | What it left on develop that matters here |
|---|---|
| #2716 (AL-2706) | Byte pins and fingerprints are gone from the acceptance suites, including those for `ci.yml`. The **job set** of `ci.yml` and the `ci-gate` needs string are still pinned, by the Acceptance-owned `issue-2153` suite and by `issue-2158`, `attribution-retirement.contract.test.ts` and `tests/unit/helpers/required-ci-checks.ts`. So steps can be edited and jobs cannot be added: put new commands in the existing `format`, `lint` and `typecheck` jobs |
| #2725 (AL-2707) | Shadscan is advisory and its ledger is deleted (`tooling/shadscan/findings.json` is gone; `verify:shadscan` became `shadscan:audit`). No Shadscan proof refreshes any more |
| #2723 (AL-2704) | React Doctor is advisory and its ledger is deleted. The owner's ruling of 18 November never to edit that ledger has nothing left to act on |
| #2726 (AL-2710, AL-2711) | `ci:preflight` now has `full`, `--fast` and `--only` profiles with scoped stages; pre-push runs the fast profile by default. The unit run is sharded in three. The agent edit hook `scripts/agent-hooks/after-edit.mjs` is registered in `.claude/settings.json`, `.codex/hooks.json` and `.cursor/hooks.json` and runs Prettier, then ESLint. SD-1 survived the merge |
| #2727 (AL-2708) | PostgREST contract tests: `test:api-contract*` scripts and an advisory workflow |
| #2722 (AL-2709) | Factory merge-queue support. No merge queue is enabled on develop, so pushes and merges work as before |

**Branch protection on develop:** required checks are `ci-gate`, `e2e-smoke-gate`, `migrate` and `smoke`. Branches
must be up to date (strict). Review conversations must be resolved. Merge commits only. About 8 to 23 pull requests
merge each day.

### 5.2 Today's CI, hooks and preflight

Build the switchovers on this structure, not on the one the plan and the PL-1 report describe.

- **CI format job** (`ci.yml:44-68`): `bun run format:check`, which is `prettier . --check`.
- **CI lint job** (`ci.yml:122-176`, 25-minute timeout):
  - on pull requests, `bunx turbo run lint --affected` over apps, packages and tooling.
  - on pushes and merge groups, `bun run lint` (`turbo run lint`; `turbo.json` has no root `lint` task).
  - so root `tests/**`, `scripts/**` and root files are never ESLint-linted in CI, on any event.
  - then, in order: `verify:comments` (with `COMMENT_RATCHET_BASE` on pull requests and `COMMENT_RATCHET_PUSHED_FROM`
    on pushes; nothing for merge groups), the service-key ceiling,
    `verify:data-boundary`, the two CMS checks, `verify:workspace-contract`, `verify:bun-lock-drift`, `verify:eslint`,
    `verify:shadcn-config`.
- **Pre-commit** (`.husky/pre-commit`): `bunx lint-staged --concurrent false --no-stash --no-hide-partially-staged`.
  lint-staged runs `node tooling/eslint-config/lint.mjs --fix` on code under apps, packages and tooling, and
  `prettier --ignore-unknown --write` on every file.
- **Pre-push:** `node scripts/git/pre-push.mjs`, which runs the fast `ci:preflight` profile. A full run takes 24 to 45
  minutes and now happens only for factory publishing, production pushes or on request.
- **Fast profile format stage:** `bun run prettier --check --ignore-unknown` on changed files
  (`ci-preflight.mjs:339-353`). Its shared inputs list only Prettier configs (`:171-180`). The contract test pins
  that argv (`ci-preflight.contract.test.ts:402-423`).
- **Typecheck:** pull requests run `turbo run typecheck --affected`, so a change only to root configuration,
  `scripts/` or `tooling/` may select no workspace (risk 10.1).

### 5.3 The comment ban (#2754, AL-2751)

What it enforces:

- **Rule:** `core/no-comments` at `error`, defined in `tooling/eslint-config/no-comments.mjs` and spread into every
  ESLint config through `base.mjs`. It covers TypeScript and JavaScript under apps, packages, `scripts/`, `tests/`,
  `tooling/` and root files.
- **What stays legal:** comments a tool reads. That covers `eslint-*`, `oxlint-*` and `react-doctor-*` directives,
  `@ts-*`, `prettier-ignore` and `oxfmt-ignore`, coverage, bundler and test-environment pragmas, licence headers, JSDoc
  with `@deprecated`, and JSDoc types in JavaScript.
- **Gate:** `bun run verify:comments` (`scripts/verify/comment-ratchet.mjs`), in both preflight profiles and in the
  CI lint job. It parses every tracked file itself with `@typescript-eslint/parser`.
- **When it fails:** a file has more banned comments than at the base. Or `tooling/eslint-config/comment-baseline.json`
  does not match the tree exactly, so a count that drops also fails until `bun run verify:comments -- --write`.
  `--write` refuses while any file has grown. The baseline holds 19,776 comments in 2,473 files.
- **The owner's intent:** comments in source are removed for good. Excuses become issues and decision records become
  ADRs. The ban left AL-2728 out of its scope and expected the parity list to show `core/no-comments` as a gap.

Where it collides with this plan (decisions in section 6):

1. **`SAFETY:` comments.** Design section 4.1 repairs `anti-slop/require-safety-comment-for-type-assertion`
   (7,134 findings now) with "otherwise a `SAFETY:` comment". That comment is new prose and fails the ratchet.
   Develop has none today. Decision 6.1.
2. **Reasons beside config entries.** The spec delta (`specs/code-quality-toolchain/spec.md:13-17`) and design L2, L5
   and section 4.2 put the reason for each ignore, adaptation and override in a comment in `oxlint.config.mts`. That
   file has 38 baselined comments and cannot gain one. Reasons must become data, for example a `reason` string in a
   typed table that maps into the config, or live in `evidence.md`. Decision 6.2.
3. **Pin comments.** Design L12 and section 7.3 of the old handoff refresh an acceptance pin "with a comment naming
   this change". The byte pins are gone (#2716), so the instruction is obsolete; reasons go in commit messages.
4. **A fourth rule of Core's own.** LC-1 must carry `core/no-comments` the way it carries the three tenant rules of E82
   (section 7, LC-1). LC-1 must also keep `no-comments.mjs`, `comment-baseline.json` and `@typescript-eslint/parser`,
   or move them with their importers, because the ratchet uses them.
5. **A new derived record.** Every step that deletes comments, or deletes or renames a commented file, runs
   `bun run verify:comments -- --write` in the same commit. A step that raises a count cannot be fixed by `--write`.
   FC-2 and M1 should change no count: run the gate as an invariant, and treat a mismatch as a formatter defect.
6. **Repairs add no comments.** This holds in every brief, in tests and tooling too, and in any new file. Rules that
   accept a comment as an escape (`no-empty`, `default-case`, `no-fallthrough`) need restructured code.
   `jsdoc/require-*-description` is repaired by deleting the JSDoc. The 280 `jsdoc/check-tag-names` findings in tests
   (256 at `eba558d56`) are very likely the `/** @vitest-environment */` pragmas. Fix those by configuration, never by
   deletion. Confirm this by running the rule first.
7. **Directives lose their tracking reference.** `verify:eslint` requires a `TODO(...)` or `AL-###` reference only on
   `eslint-disable`. When LC-1 converts directives to `oxlint-*`, extend that check, and add tests for the
   `oxlint-disable-next-line`, `oxlint-disable`/`oxlint-enable` and `oxfmt-ignore` forms to the ban's rule test.
   Afterwards, limit the `eslint-*` allowance to the remaining ESLint bridge scopes.

### 5.4 More callers of Prettier

Bun installs with the isolated linker, so removing the root `prettier` dependency (FC-1 item 4) really removes
`node_modules/prettier`. Every caller left behind then breaks:

- **The fast pre-push format stage** fails on every push with changed files.
- **The agent edit hook** goes silent. `after-edit.mjs:207` returns no commands at all when Prettier is missing, so
  the ESLint report disappears too, in all three harnesses.
- **`scripts/delete-comments.mjs`** (from #2754) imports Prettier at module load, so its unit test and the
  `/delete-comment` skill fail. The skill (`docs/ai/skills/delete-comment/SKILL.md:160` and its mirrors) also tells
  agents to run `bunx prettier --check`.

All three move to Oxfmt in the formatter pull request (section 7). The formatter half of WF-2 moves there with them.

### 5.5 Core's own ESLint rules changed

The three tenant rules of E82 gained behaviour after the pause, in AL-2671:

- `tenant-navigation/no-prefixless-navigation` now also reports addresses that start with an organization ID. It
  checks template literals and `+` forms and has a per-function allowlist matched on the repository-relative path.
- `own-api/no-direct-call` also matches `/admin/api` and `/missionary/api`.

Three new tests drive the ESLint engine directly: `tests/unit/front/client-base-path.test.tsx`,
`tests/unit/scripts/tenant-navigation-organization-id.test.ts` and `tests/unit/scripts/no-comments-lint-rule.test.ts`. LC-1's seeded
violations and valid twins must cover the new behaviour, and LC-1 must port or keep those three tests.
`eslint-parity.json` was not regenerated after these changes or after #2754.

### 5.6 The debt grew

<!-- prettier-ignore -->
| Measured at | Findings, every rule on | Product | Tests | Scripts and tooling |
|---|---:|---:|---:|---:|
| `71dde57a3` (20 November, the pause) | 98,639 | 28,683 | 62,045 | 7,911 |
| `eba558d56` (records refreshed 22 November) | 103,251 | 28,827 | 65,845 | 8,579 |
| `6cf20a1ea` (1 December) | 146,691 | 34,641 | 101,483 | 10,567 |

The largest increases since the pause are `anti-slop/require-readable-spacing` (+21,748), `eslint/curly`
(+4,171), `typescript/no-non-null-assertion` (+2,996), `anti-slop/require-safety-comment-for-type-assertion` (+2,603),
`vitest/prefer-expect-resolves` (+2,390) and `typescript/no-unsafe-type-assertion` (+1,868). Root `tests/` went from
60,096 to 98,762 findings. Develop is written to ESLint's rules alone, so until LC-1 gates lint, each week of delay
adds repair work, mostly in tests.

### 5.7 Upstream releases

Checked on npm and GitHub on 1 December 2026 (evidence E84):

- **Newer releases exist:** Ultracite 8.3.2, Oxlint 1.96.0, Oxfmt 0.81.0, TSRS 7.1.0-beta.tsrs7 and
  `oxlint-tsgolint` 7.0.2009.
- **TypeScript 7.1 is still beta.** npm `latest` is 7.0.2. The release candidate was scheduled for 1 December and was
  not yet published; the stable release is planned for December.
- **The anti-slop crash is not fixed upstream.** Ultracite 8.3.1 and 8.3.2 ship plugin bytes identical to 8.3.0, and
  anti-slop#60 is open. Treat the TC-2 patch as permanent for now: on an Ultracite bump, re-key it in
  `patchedDependencies` and update `quality-antislop-patch.test.ts:19-20`.
- **Oxlint 1.96 renames the type-aware backend's error messages** (oxc#30198). The launcher's crash check
  (`tooling/quality/lint.mts:148-149`) and `quality-tsrs-backend.test.ts:203` know only the old wording. An Oxlint
  bump must widen that match, or a backend crash would read as findings.
- **The tools move together.** Ultracite 8.3.2 needs Oxlint 1.95 or later and enables a typed rule that TSRS has only
  from tsrs5. Oxlint 1.95 or later needs `oxlint-tsgolint` 7.0.2008 or later, so the L4 fallback pin (7.0.2007) no
  longer installs. The new rules' findings cannot be parked in `pending.json` (section 4.1).
- **No change to `react/no-deprecated` or the import-pattern depth (E81).** Oxlint still has no `react/no-deprecated`;
  oxc#1022 names `typescript/no-deprecated` as its equivalent. The automatic `/**` expansion stays. JS plugins are
  still alpha and cannot run typed rules, so the Query bridge stays.
- **Ultracite 8.3.2's Landmines preset adds `SAFETY` to its comment allow-list.** That changes the reason design
  section 10 gives for deferring Landmines, and bears on decision 6.1.
- **Two regressions in the newest releases (10 December, E91).** Every TSRS release from 7.1.0-beta.tsrs8 to
  7.1.0-rc.3 passes a 6 GiB cap within a minute on 38 files of `tests/fixtures/base-ui-compliance`, and on the whole
  tree rc.2 was killed by the system; tsrs2, tsrs3, tsrs5, tsrs6 and tsrs7 lint those files in 5 seconds, and tsrs4
  did not install. The rule is
  `typescript/no-base-to-string` on `String()` of a recursive union, filed as
  [oxc-project/tsrs#1359](https://github.com/oxc-project/tsrs/issues/1359). Oxlint 1.97.0 crashes the anti-slop
  `require-readable-spacing` rule through `sourceCode.getNodeByRangeIndex` on eight files; 1.95.0 and 1.96.0 do not.
  That is [oxc-project/oxc#30960](https://github.com/oxc-project/oxc/issues/30960), with a fix open in
  [oxc-project/oxc#30961](https://github.com/oxc-project/oxc/pull/30961). UP-1 therefore pins Oxlint 1.96.0, Oxfmt
  0.81.0 and TSRS 7.1.0-beta.tsrs7 (decision 6.15).
- **UP-1 adds no pending entry.** The two rules new to the policy, `unicorn/prefer-export-from` and
  `typescript/no-unsafe-class-instance-assignment` (628 findings), stay off in the adaptation block until task 7.3
  repairs them. `typescript/no-meaningless-void-operator` was already in the policy, so it stays on and its 44 new
  findings are repaired in code. One false positive outside every pending scope, `unicorn/prefer-math-trunc`, takes a
  one-line directive with a seeded violation that shows the rule still fires; the one `react/invariant` finding is
  true and repaired. The 13 entries of the alias `eslint/no-negated-condition`, which the preset turns off, go,
  because `unicorn/no-negated-condition` reports the same 290 places and keeps its own 13 entries (E91).

## 6. Decisions to make before the next steps

Make each decision in the OpenSpec change (`design.md`, the spec delta, `tasks.md`, `implementation-guide.md`)
before the step that needs it. A change to a ratified decision gets a focused review by a different model; the full
council is not re-run. Decisions marked **owner** are product or protection choices; ask once, with the
recommendation. Under the owner's standing instruction, the coordinator recommends and a fresh agent makes the final
decision.

This section is current. **Status on 10 December 2026.**

- **Taken by the owner on 10 December 2026:** 6.13 (closed), 6.16, 6.17, 6.18 and 6.19. The table below quotes the
  owner's words and states each resulting decision.
- **Taken in TK-1:**
  - 6.1: option (a), by a fresh decider (E87). The rule is off, its pending entries are gone, and the directive check
    of LC-1 requires an invariant and an AL issue. The review of #3139 showed that the rule had caught 51 casts of
    `any`-typed Supabase rows that no other rule reports. A second fresh decider kept (a) and named the gap: task
    7.2 (#3142) types those reads.
  - 6.2: reasons are data, with a test (design L2).
  - 6.8: the rule is off as a convention.
- **Taken in LC-0:** 6.14, by a fresh decider (E89). An arrow that returns `undefined` is Core's one explicit no-op.
- **Taken in UP-1:** 6.15. The cohort is Ultracite 8.3.2, Oxlint 1.96.0, Oxfmt 0.81.0 and TSRS 7.1.0-beta.tsrs7
  (E91).
- **Taken, with work still to do:**
  - 6.3 is recorded in design L10 and is tried at LC-1.
  - 6.4: option (a), by the same decider; the repair is part of LC-0.
- **Replaced:** 6.6. The cohort moves once, before the formatter (UP-1, design L1), with releases at least a week old,
  and then stays frozen; the compiler does not move (6.16).
- **Reviewed:** 6.9. The independent compiler review and the record checks are in E103.
- **Open:**
  - 6.5, 6.10 and 6.11. Section 0 records the resolution of 6.12.
  - 6.7, needed before LC-1.

<!-- prettier-ignore -->
| # | Decision | Needed before | Recommendation |
|---|---|---|---|
| 6.1 | **Owner.** How `anti-slop/require-safety-comment-for-type-assertion` coexists with the comment ban | Any RS-\* repair of casts; LC-1 policy | Turn the rule off as a Core adaptation. Unsafe casts stay caught by `typescript/no-unsafe-type-assertion`, `no-chained-type-assertions` and `no-widen-then-assert`. A necessary unsafe cast carries an `oxlint-disable-next-line` directive whose text after `--` states the invariant and a tracking reference. Delete the rule's pending entries if it goes off. The options: (a) off, as recommended; (b) keep it on, and where a cast cannot be removed require `// oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- <invariant> AL-###`, which the ban allows but means up to 7,134 directives; (c) a machine-read `SAFETY:` form exempted in `no-comments.mjs`, which amends the ban. Ultracite 8.3.2's Landmines preset now allows `SAFETY` comments (section 5.7) |
| 6.2 | Where the reason for each config entry lives | FC-1 (ignores), LC-1 | As data: `{ pattern, reason }` and `{ files, rules, reason }` records mapped into `ignorePatterns` and `overrides`, with the spec delta amended to say "carries its reason in the configuration". Optionally move the 38 existing reason comments into that data and lower the baseline |
| 6.3 | How LC-1 carries the four rules of Core's own (the three of E82 and `core/no-comments`) | LC-1 | Try Oxlint's JS plugin loader first: all four are untyped, and 1.94 has the comment API. Keep it only if, in every scope, a seeded violation fires and a valid twin passes, including the AL-2671 behaviour and the comment baseline's per-file allowance. Otherwise keep them on one ESLint bridge. The `verify:comments` ratchet stays the gate either way |
| 6.4 | **Owner.** The support inbox's "Past due" count | The LC-0 redo | Either (a) the shared inbox minute clock, so Past due advances as time passes (the patch's comment-neutral hunk), or (b) compute at `new Date(query.dataUpdatedAt)`, which keeps today's cadence of updating when rows refresh. The current code cannot stay: `react/purity` is a parity rule |
| 6.5 | **Owner.** A short pause on merges into develop while the formatter pull request lands | FC-1 and FC-2 merge | Ask for a window of a few hours. The `format` job is part of `ci-gate` and branches must be up to date, so the formatting commit must be topped up after the last develop merge (section 7) |
| 6.6 | Tool versions | After FC-2 | Replaced by UP-1 (design L1) and decision 6.16. The 1 December recommendation was to stay pinned through FC-1 and FC-2 and then upgrade the cohort before BC-1. Instead the cohort moved once, before the formatter, and is then frozen; the compiler stays at 7.1.0-beta |
| 6.7 | `react/no-deprecated` | LC-1 | Clear `typescript/no-deprecated` in the four app workspaces (40 at `6cf20a1ea`, 37 of them in Admin) within LC-1 and delete those pending entries, so that the rule upstream names as the successor covers the apps. Otherwise keep the stated gap of the old decision 8.1 |
| 6.8 | `react/hook-use-state` | The LC-0 redo | Add it to the existing "Preserve Core's ... conventions" group in `oxlint.config.mts:50-58` (no new comment) and delete its pending entry. The `useSyncExternalStore` clock avoids it anyway; keeping it means re-repairing two accepted sites |
| 6.9 | An independent review of #2731's active parts | Before FC-1 | #2731 merged without one (risk 10.7). Review the compiler pins, the program checks and their unit test, and the refreshed records. It is cheap, and FC-1 builds on them |
| 6.10 | **Owner.** The stale branch `cursor/prettier-rewrite-notices-80db` (`44876dd28`, no pull request) | FC-1 | It edits the hook function FC-1 rewrites. Ask whether to delete it |
| 6.11 | **Owner.** Report the anti-slop crash to Ultracite, which bundles the plugin | None | Optional. The drafted report is `records/reports/tc-2-upstream-report.md`; anti-slop's author now recommends another config, and #60 is unanswered |
| 6.12 | **Owner.** Whether `ban-source-comments` (AL-2751; every task checked) is synced or archived before FC-1 amends its design D5, which names Prettier as the formatter | FC-1 | Let FC-1 amend D5 to "the repository formatter" and record it in both changes; ask only if the owner wants that change archived first |
| 6.13 | Whether to adopt Ultracite's Landmines preset, whole or rule by rule (design section 10) | LC-1 | Taken by the owner on 10 December 2026. The owner's words: "okay, just do what is modern best pratices here." The resulting decision: the preset is not adopted wholesale. At LC-1 the decider takes each Landmines rule on its own merits by current best practice. A rule is adopted only if it lands with zero findings or with its repairs in the same change. No Landmines rule may add or widen a pending scope. A rule that is not adopted is recorded off with a one-line reason |
| 6.14 | How a deliberate no-op is written, when the preset's `unicorn/no-useless-undefined` flags `() => undefined` and its `no-empty-function` flags `() => {}` | The LC-0 repairs | Taken: set `checkArrowFunctionBody: false`, so an arrow returning `undefined` is the no-op, and keep `no-empty-function` on to catch unfinished functions. A redundant `return undefined` or `= undefined` stays an error. Rewrite the remaining `() => {}` no-ops during the repairs (E89) |
| 6.15 | Which releases UP-1 installs, when the newest TSRS and Oxlint regress on Core | UP-1 | Taken: Ultracite 8.3.2, Oxlint 1.96.0, Oxfmt 0.81.0 and TSRS 7.1.0-beta.tsrs7. TSRS 7.1.0-beta.tsrs8 to 7.1.0-rc.3 pass a 6 GiB cap on the root files of `tests/fixtures/base-ui-compliance` through `typescript/no-base-to-string` (oxc-project/tsrs#1359); Oxlint 1.97.0 crashes `anti-slop/require-readable-spacing` through `getNodeByRangeIndex` (oxc-project/oxc#30960). Oxfmt 0.81.0 writes the same bytes as 0.82.0. Each pin is at least a week old. The two rules new to the policy (`unicorn/prefer-export-from`, `typescript/no-unsafe-class-instance-assignment`) stay off in the adaptation block until task 7.3 repairs their findings, so the pending list only shrinks; `typescript/no-meaningless-void-operator`, already in the policy, stays on with its findings repaired. A later upgrade first reruns E91's two reproducers |
| 6.16 | **Owner.** The compiler, and how long the cohort holds | UP-1 onward | Taken on 10 December 2026. The owner's words: "Just keep at TS 7.1 and continue to use TSRS ( https://github.com/oxc-project/tsrs )" The resulting decision: the change stays on the pinned TypeScript 7.1 build (`@typescript/native` = `typescript@7.1.0-beta`) with TSRS. There is no separate stable-7.1 compiler step in this change. The UP-1 cohort (Oxlint 1.96.0, TSRS 7.1.0-beta.tsrs7, Oxfmt 0.81.0, Ultracite 8.3.2) is frozen through the repairs (M1, M2, manual repairs). A newer tool needs a new, separate decision with the same qualification as UP-1 (design L1, L8) |
| 6.17 | **Owner.** The staff idle-limit sign-out retry found in #3143 | LC-0 | Taken on 10 December 2026. The owner's words: "make and move to it's own PR." The resulting decision: the retry was taken as a behavior fix, not a lint repair, and moved out of LC-0 to its own pull request, #3147, from develop. #3147 also repairs the one `eslint/no-void` in `packages/ui/components/staff-idle-limit.tsx`, so LC-0's completion depends on it. Checked on 12 December 2026 (E101): `signOutOnServer` catches its own failures, so no failed request reaches the new handler today, and the pull request holds hardening and that lint repair. The owner confirmed on 12 December that #3147 stays separate from #3143 |
| 6.18 | **Owner.** How long the donor overview's "A gift didn't go through" alert stays | LC-0 (#3144) | Taken on 10 December 2026. The owner's words: "Do modern best practice." The resulting decision: a failed gift dated D is shown from D through D+45 and removed at the start of D+46, counted in local calendar days, so a clock change neither shortens nor lengthens the window. #3144 implements it (`FAILED_WINDOW_DAYS` in `overview-model.ts`, with day-45 and day-46 tests across both clock changes in America/New_York). It changes what a donor sees and lands inside LC-0 as an owner-authorized exception to the proposal's follow-up rule |
| 6.19 | **Owner.** Report the two upstream regressions of 6.15 | None | Taken on 10 December 2026. The owner's words: "Yes go ahead. Be sure it hasn't been posted before. Make sure you are correct and accurate before you do it and don't come off as AI slop." The resulting action, done the same day after verification and a search for duplicates: oxc-project/tsrs#1359 (the `no-base-to-string` memory growth from 7.1.0-beta.tsrs8), and a comment on the existing oxc-project/oxc#30960 (the Oxlint 1.97.0 JS plugin crash; the fix is oxc-project/oxc#30961). A fixed release does not by itself end the freeze of 6.16 |
| 6.20 | The scope of a parity rule that a preset also turns on, and what becomes of the findings it hid | PS-1 | Taken on 11 December 2026 in three rulings by independent arbiters, after the coordinator's recommendation: such a rule keeps its preset's scope, with ESLint's paths as a floor. The `prefer-const`, `import/no-duplicates` and `react/jsx-key` findings are repaired. Nineteen rule and workspace pairs are listed once in the pending list, each capped at its measured count and none on a parity path; the 16 React pairs are deleted before LC-1, and the three others by close-out. A deleted one-time entry is refused if it is added back; a test pins the fixed list row for row, so restoring one means editing the script and that pin. Design L5 (the amendments of 11 December 2026), E96 to E98. |
| 6.21 | **Owner.** Move the cohort of 6.16 to TSRS 7.1.0, TypeScript 7.1.2 and Oxlint 1.98.0, run every type check on TSRS, and move Bun to 1.5.0 | The upgrade pull requests | Taken on 19 December 2026. The owner's words: "continue and fully implement this tsrs@7.1 and also update fully to bun 1.5", and, asked to approve it as an amendment to the frozen cohort and the proposal's non-goal and to say whether L1's qualification still applies: "Yes I approve. do it all". It amends 6.16, design L1 and L3 and the proposal's non-goal of newer releases; Ultracite 8.3.2 and Oxfmt 0.81.0 stay. TSRS 7.1.0 ports TypeScript 7.1.2, which the workspaces and the root native alias pin. Every type-check script runs TSRS in reference mode through `tooling/quality/typecheck.mts`, and Microsoft's compiler stays for Next builds, editors and the type tests. Oxlint 1.98.0 counts every separator as non-interactive, as eslint-plugin-jsx-a11y does; a focusable separator is a window splitter, a widget in WAI-ARIA 1.2, so `jsx-a11y/no-noninteractive-tabindex` counts `separator` as interactive beside its default `tabpanel`. L1's qualification runs in full: E91's two reproducers, VR-1 to VR-5 and VR-8 on Windows and Ubuntu, a pending list that gains no entry, and L8's rollback rehearsal. It ran on Ubuntu; its native Windows half gave no result and is recorded as not run (E139) |

Decisions taken earlier that still stand (old section 8): four import restrictions stricter than ESLint's; root
`tests/**` and `scripts/**` outside the import tiers; `tsconfig.root.json` rather than a root `tsconfig.json`; the local
`Bun` declaration in `scripts/shadcn/add-shadcnuikit.ts`; the temporary `typed-control-*` folders; and the parity test
reading the committed record. The old decision "`ci.yml` was not edited" no longer applies: its steps can be edited
(section 5.1).

## 7. What is left, in order

**History.** Section 0.3 gives the current order: UP-1 comes before the formatter, LC-0 is four pull requests, and
the compiler version stays fixed (decision 6.16). Section 0 governs the remaining verification.
The lists below still hold where section 0 does not say otherwise. Steps 0 (TK-1) and 2 (UP-1) are implemented; step 3's figures are those of 1 December.

Each numbered step is its own pull request unless noted (design L13). Every pull request follows the
implementation guide sections 3 to 4a, adds no comments, and refreshes the records of section 8.2 that it stales.

**0. Take over on a new branch from develop.**

- Install and regenerate the records of section 8.2 in one commit.
- Make the decisions of section 6 that the next steps need, asking the owner early for theirs.
- Record the decisions in one `openspec` update. It covers every edit that sections 5 and 6 call for:
  - **`design.md` and the spec delta:**
    - L2, L5 and section 4.2: reasons as data;
    - section 4.1: the `SAFETY:` repair;
    - L10: four rules of Core's own;
    - L11: WF-2 split between FC-1 and LC-1;
    - L12: the stack hold and pin comments are obsolete;
    - L4: a fallback of 7.0.2008 or later;
    - L1: the patch is permanent for now;
    - section 5 step 4: E64.
  - **`tasks.md`:**
    - 4.6 drops the wait for the stack and ships with FC-2;
    - 5.5 names four rules of Core's own;
    - 5.6 splits WF-2.
  - **`implementation-guide.md`:**
    - section 1: the model list of the pickup brief;
    - section 2: the gate time;
    - section 4 step 1: before LC-1, a repair runs `node tooling/quality/lint.mts --typed <paths>`, because
      `lint:fast` does not exist yet;
    - section 4 step 5: no `SAFETY:` comments;
    - section 5: the obsolete Shadscan, pin-comment and open-stack rows.

  The update states that where this change and `ban-source-comments` conflict over comments, the ban wins unless the
  owner rules otherwise.

- Merge that pull request, then branch each later step from develop.
- Post a short status comment on #2728.

**1. The formatter: FC-1 and FC-2 in one pull request.** A separate FC-1 merge would turn `ci-gate` red on develop and
on every open pull request until FC-2 lands. The commits, in order:

1. **FC-1.**
   - **Scripts.** `format` and `format:check` call Oxfmt from the root with
     `--no-error-on-unmatched-pattern --disable-nested-config` (design L7). Keep the script names and the existing
     `format` job.
   - **Pre-commit.** lint-staged checks with `oxfmt --check`. The hook becomes read-only (`--fail-on-changes`) and
     refuses, by name, an eligible staged file that also has unstaged changes (design L11). Decide what happens to the
     ESLint `--fix` task in lint-staged: drop `--fix` now, or add `--fail-on-changes` only in LC-1. Record the choice
     under L11.
   - **The fast preflight format stage** runs `oxfmt --check` with the same L7 flags on changed chunks.
     - Add `oxfmt.config.mts` to its shared inputs.
     - Update `ci-preflight.contract.test.ts:402-423`, `tests/unit/format-gate.contract.test.ts` and `docs/ci.md`
       (lines 107, 147 and 292-294).
     - Do not change `FULL_PASS_LINE`.
   - **The formatter half of WF-2.**
     - The edit hook runs Oxfmt with the L7 flags (detect `oxfmt` instead of `prettier`).
     - Fix its message about pre-commit fixes.
     - Update the `.codex/hooks.json` description and `tests/unit/scripts/agent-hooks.test.ts`.

     Codex users re-trust the hook after its description changes.

   - **`scripts/delete-comments.mjs`.**
     - It formats through `formatSource(..., "trusted")` with the adapter's ignore patterns.
     - Re-baseline `delete-comments.test.ts:213-250`.
     - Point the skill at the Oxfmt check, then run `bun run skills:sync` and the audit-hash refresh.
     - `ban-source-comments` design D5 names Prettier: amend it (decision 6.12).
   - **Editor settings and docs.** `.vscode/` has no tracked files, so its settings are new files. Search
     `docs/ai/skills` for `bunx prettier` too.
   - **Remove the direct Prettier dependency.** Search every tracked file for callers first. One historical call stays:
     `docs/qa/admin-workspaces-hillclimb/**/capture-analysis.mjs`, which is protected evidence. Then run
     `bun install` and the whole unit suite, plus the agent-hooks, delete-comments and format-gate tests. VR-8 needs
     that run, because only then is Prettier really absent.
   - **Optional.** Add `bunx turbo run typecheck:programs` to the pull-request branch of the existing `typecheck` job
     and the fast typecheck stage (risk 10.1).
2. **FC-2.** One writer, a clean tree, `oxfmt --write` over the repository, nothing else in the commit.
   - **Check the list first.** FM-1 counted 223 files to change; on 1 December the check lists 261, including files of
     other active OpenSpec changes, 45 under `docs/prds`, ADRs and skill provenance files. Diff the list against
     FM-1's and check each new path against `docs/ai/protected-paths.md` and the FM-1 ignore tests.
   - **In the same commit,** refresh the records that formatting stales (section 8.2; at least the skill audit hashes
     and the shadcn baseline).
   - **Run `verify:comments` as an invariant.**
3. **Blame-ignore.** Add the FC-2 commit to `.git-blame-ignore-revs` (the file does not exist yet).
4. **Top-up.** After the last develop merge, run `oxfmt --write` again. If it changes anything, add a top-up commit,
   replayed like FC-2, and list it in `.git-blame-ignore-revs` too.

Verify VR-8 and VR-9 (design section 8). A reviewer replays each formatting commit on its parent (implementation
guide section 4a).

**2. The cohort upgrade, as its own change (recommended, decision 6.6).**

1. Pick Ultracite 8.3.2 or later with matching Oxlint and Oxfmt, and TSRS tsrs5 or later, each published at least a
   week earlier.
2. Re-key the TC-2 patch.
3. Widen `lint.mts:148-149` for the renamed backend messages, and update the version-pinned tests
   (`typescript-toolchain.test.ts`, `quality-tsrs-backend.test.ts`, `quality-antislop-patch.test.ts`). Add a VR-4 case
   in which a backend failure comes with untyped findings and the launcher exits 2.
4. Add new typed rules to `typedRules`.
5. Move the L4 fallback to `oxlint-tsgolint` 7.0.2008 or later.
6. Re-measure. Repair or turn off each new rule's findings, since none can be pending.
7. Rerun VR-1 to VR-5 and VR-8 on Windows and Ubuntu.
8. If Oxfmt's output changed, reformat in the same pull request:
   - as a separate mechanical commit after the last develop merge, listed in `.git-blame-ignore-revs`;
   - rerun the five renderers with `--check`;
   - ask for another merge window (decision 6.5).

   A formatter bump without its reformat turns develop red, exactly as FC-1 would.

**3. LC-0, second half, with the new pairs.** Product code, reviewed by a different model. Repair every finding of
section 4.1:

- the four purity redos on one shared clock, and the support stats per decision 6.4;
- member care;
- the two `import/no-duplicates`;
- the 129 new-pair findings.

Delete the clean pending entries. If review needs it, split this into two pull requests: the clock and member care,
then the rest.

**4. BC-1.** One comparison of TSRS against the stock backend in a scratch copy at the cutover revision, recorded in
`evidence.md` (design L4). Use `oxlint-tsgolint` 7.0.2008 or later if the cohort moved.

**5. LC-1, the linter switchover.** The largest pull request before the repairs. This list replaces section 5.2 of
the 20 November version:

**Order within LC-1.** The parity work comes first, on the cutover revision, while ESLint's scripts, configs and
plugins are untouched. First step 8's `--check`, reviewing any drift before `--write`. Then step 9's move of the rule
list into config-owned data, with the absent-JSON comparison. Then step 8's oracle and Core-rule controls. Only after
that do the scripts change (step 1) and the general ESLint configs and plugins go (step 7). The generator reads the
workspace `lint` scripts and the ESLint configs. It throws for a workspace that keeps an ESLint config once its `lint`
script no longer runs ESLint. So a check run after step 1 or step 7 cannot show that the old policy survived.

1. **Scripts.** `bun run lint` becomes the typed launcher over the repository, then `lint:query`, then `lint:ui`. Add
   `lint:fast` and `fix`. Workspace `lint` scripts call the launcher on their own directory; `packages/eve-runtime`
   now includes `scripts/`. Turbo `lint` tasks are uncached (design L3).
2. **CI.** Everything goes in the existing `lint` job; add no job.
   - **The gate.** On every event, run `node tooling/quality/lint.mts --typed` over the repository with the pending
     list applied. Today's pull-request step covers affected workspaces only.
   - **Central tests.** Where the E41 imports listed in `records/reports/ts-3.md` resolve as `any`, the gate can miss
     findings that need the declared type, such as an unhandled promise returned by one of those imports. The VR-7
     controls cover other imports. TS-3 defers the missing declaration paths to #2732.
   - **Then** run `bun run lint:query` (the Query bridge per workspace), `bun run lint:ui` (the shadcn bridge) and
     `bun run verify:lint-pending -- --base "$PENDING_BASE"`. The last is a new package script; it checks the list
     itself, not the findings outside it.
   - **The base.** Take it as the `verify:comments` step does: `origin/<base_ref>` on `pull_request` and
     `github.event.before` on `push`. Add `github.event.merge_group.base_sha` on `merge_group`, which that step does
     not handle.
   - **Keep** the `verify:comments` step and its environment.
3. **Preflight.**
   - Decide whether `verify-lint-pending` is excluded from the fast profile or scoped by inputs. It runs typed lint over
     the repository, which takes about 25 seconds and 2 GB.
   - Change the fast `lint` stage and its pinned argv (`ci-preflight.contract.test.ts:446-455`) in step with the CI
     lint step.
   - Update the contract test's stage lists and `docs/ci.md`.
   - The PL-1 report's preflight and CI edits predate #2726 and are superseded.
4. **Pre-commit.** The untyped launcher joins the read-only check.
5. **Re-measure the pending list** on the merged tree, and repair any parity or new-pair finding that appeared since
   step 3.
6. **Directives.**
   - Convert `eslint-disable` and `eslint-enable` in authored sources to `oxlint-*`, outside the shadcn and Query
     bridge scopes.
   - Delete the `eslint-disable no-restricted-imports` comments in `tests/**`, where the import tiers do not apply:
     233 on 1 December, 19 of them in `tests/fixtures`. Decide whether fixtures are in scope.
   - The ratchet does not count directives.
   - Extend the tracking-reference check to `oxlint-*` (section 5.3, item 7).
   - The E64 override is not needed: its comment is gone.
7. **The shadcn bridge.**
   - Reduce its ESLint config to what its six rules need (E63), keeping its controls and health check.
   - Remove the general ESLint configs and plugins, **but keep** `tooling/eslint-config/no-comments.mjs`,
     `comment-baseline.json` and `@typescript-eslint/parser`, or move them with their importers.
   - Retire or repoint `verify:eslint`'s three callers: `package.json`, the `verify-eslint` preflight stage with its
     contract entries, and `ci.yml:175`.
8. **Core's own rules and the oracle rules** (decision 6.3, design L10). On the cutover revision, run
   `node scripts/verify/eslint-parity.mts --check` first, as the order above says, and review any drift before
   `--write`.
   - **The unexpected gaps.** Before the WP-B fixes, the generator reported five: the three tenant rules,
     `core/no-comments` and `react/no-deprecated` (decision 6.7). It could not see the oracle plugin, because its
     probes never named an oracle file. Since the WP-B fixes (#3139, `3ac39ed7c`), it asks ESLint for the effective
     config of every tracked file. It now reports eleven: those five, and the six oracle rules with their glob. The
     scoped incumbent config sets six oracle rules at `error` on
     `**/tests/oracles/**/*.oracle.ts` with inline configuration off: `oracle/no-disabled`,
     `oracle/no-oracle-disable`, `oracle/no-unit-test`, `oracle/oracle-property-only`, `oracle/pure-model` and
     `oracle/replayable-seed`. LC-1 carries all eleven.
   - **Oracle controls.** For each oracle rule, a failing control and a clean twin on a real oracle path through
     public `bun run lint`, and a control showing that a disable directive cannot silence it. Keep the incumbent
     ESLint oracle config until the replacement passes them.
   - **Seeds.** The seeded violations cover the AL-2671 behaviour of section 5.5.
   - **Prove them through `bun run lint`,** not only through a root run over a list of files. Such a run once skipped
     Admin's tenant-navigation rule.
   - **Tests.** Port or keep `tests/unit/front/client-base-path.test.tsx`,
     `tests/unit/scripts/tenant-navigation-organization-id.test.ts` and `tests/unit/scripts/no-comments-lint-rule.test.ts`.
   - **The public-content boundary check** in `packages/api` (PL-2 report) is handled the same way.
9. **Retire the parity generator.** `oxlint.config.mts` imports `tooling/quality/eslint-parity.json` to build its
   parity rules and scoped overrides. Before ESLint is retired or that file is deleted, move the parity rule list into
   data the config owns, and prove that public `bun run lint` runs and reports the same with the JSON absent. Then
   move the seeded violations into the config smoke test and delete the generator, its record and the test that
   compares them. The parity record is deliberately not checked in CI before LC-1: until then Oxlint gates nothing,
   and such a check would make every develop pull request that touches an ESLint config regenerate a migration
   record.
10. **`react/no-deprecated`** per decision 6.7.
11. **Docs.**
    - A first `docs/ai/rules/code-quality.md`, which links or absorbs the comment-ban rule now in
      `docs/ai/rules/general.md`.
    - The "Enforcement" section of `docs/guides/architecture/data-access-boundary.md`, which changed after the merge.
    - The AGENTS routing.
12. **WF-2, the lint half, in this pull request.** Without it, removing the ESLint configs breaks the edit hook in all
    three harnesses.
    - Swap the edit hook's ESLint call to the untyped launcher.
    - Check that it still reports `core/no-comments`.
    - Update `agent-hooks.test.ts` and the `.codex/hooks.json` description.
13. Verify VR-4, VR-6, VR-9 and VR-10.

**6. M1 and M2.**

- **M1.** Apply the fix of `anti-slop/require-readable-spacing` and format, repeating until nothing changes, as one
  commit. It clears 65,667 findings. Check typecheck, tests, unchanged test names and `verify:comments`.
- **M2.** Safe autofix rules, one commit per rule, each gated by typecheck, tests and `verify:comments`.
  - Run `--write` when a count drops.
  - Revert a file whose count rises, or that fails, and leave it to manual repair.
  - `import/consistent-type-specifier-style` (1,388 findings) needs care: a bulk trial broke 108 compile sites (E27).

**7. MK-1, then RS-\*.**

- **MK-1.** Sort the 2,036 `anti-slop/no-module-mocking` findings into mocks of an external boundary and mocks of
  Core's own modules. Add the three evasion checks, and add the payment secret key to the keys the unit setup deletes
  (design section 4.5).
- **RS-\*.** One pull request per workspace or rule group.
  - Each deletes its pending entries, adds a seeded violation per rule it turns on, and follows design section 4.5 and
    section 5.3 above.
  - Each is reviewed by a different model.
  - Section 9 sizes them.

**8. Close-out** (WF-5, WF-7, PF-1, CL-1, OS-1):

- Update the rulebook, the routing and the canonical Ultracite skill.
- Observe the edit hook in each harness.
- Record time and memory before and after.
- Delete the pending list and its check, and turn on unused-directive errors.
- Run VR-12 on a fresh install, then hold the independent final review.
- Write the final handoff. Validate and reconcile the OpenSpec change: design section 5 step 4 and E64 get a
  superseded note, and the comment baseline belongs to `ban-source-comments`, outside "No Baseline Remains".
- Keep this file, with its status note (amendment of 17 December 2026).

## 8. Resuming

### 8.1 First steps

1. Read this file, then `tasks.md`, then `implementation-guide.md`, then `records/README.md`. Read design sections as
   each step needs them.
2. Check what merged since this file's revision. `git log --oneline 6cf20a1ea..origin/develop` filtered to
   `scripts/`, `tooling/`, `package.json`, `.github/`, `.husky/`, `oxlint.config.mts` and this directory shows the
   drift.
3. Start a new branch from develop, run `bun install --frozen-lockfile`, and regenerate the records of section 8.2.
4. Run the checks of section 8.3. Fix what the drift broke before starting new work.
5. Continue with section 7 from step 0.

### 8.2 Records to regenerate

<!-- prettier-ignore -->
| Record | State on 1 December | Goes stale when | Regenerate |
|---|---|---|---|
| `bun.lock` | current | a manifest changes | `bun install`, then `bun run verify:bun-lock-drift` and `bun run verify:workspace-contract` |
| `program-inventory.json` (this directory) | **stale**: `--check` fails; it records 4,470 TypeScript files of 5,089 tracked | a tracked TypeScript file or `tsconfig` is added or removed | `node scripts/verify/typescript-programs.mts --write`, format, then `--check`. A new `tsconfig` also needs an entry in that script |
| `tooling/quality/eslint-parity.json` | **stale**: `--check` fails (`core/no-comments`, the AL-2671 changes, eve-runtime `scripts/`, two root Playwright configs) | an ESLint config changes, or a new JS or TS file appears where the root ESLint config applies | `node scripts/verify/eslint-parity.mts --write`; add `core/no-comments` to the pinned gap list in `quality-eslint-parity.test.ts`. Nothing in the unit run detects drift |
| `tooling/quality/pending.json` | **stale**: eight clean entries | develop adds or removes findings | `node scripts/verify/lint-pending.mts --base origin/develop`; delete the entries it reports as clean. It refuses added or widened entries (section 4.1) |
| `lint-counts.json` (this directory) | current at `6cf20a1ea` (this pull request) | the same | `node scripts/verify/lint-pending.mts --counts`, written to the file and formatted |
| `tooling/eslint-config/comment-baseline.json` | current (owned by `ban-source-comments`) | a commit deletes comments, or deletes or renames a commented file; or a develop merge conflicts on its lines | `bun run verify:comments -- --write`, then `bun run verify:comments`. Never to cover growth. On a merge conflict, never hand-merge: take either side, then `--write` |
| shadcn upstream baseline | current | a file it hashes changes | `node scripts/verify/shadcn-diff.mjs --refresh-local <paths>`; `--refresh-diffs <paths>` contacts the registry |
| Skill audit hashes and mirrors | current | skill tooling or a skill changes | `bun run skills:sync` on Linux, then `node scripts/update-skill-audit-hashes.mjs` |

### 8.3 Checks to run

These run on Linux:

- `bun run verify:workspace-contract`, `bun run verify:typescript-toolchain` and `bun run typecheck --force`.
- `node tooling/quality/lint.mts --typed`. Expect the findings of section 4.1 until LC-0 is done.
- `node scripts/verify/lint-pending.mts` and `node scripts/verify/eslint-parity.mts --check`.
- `bun run lint:query`. Expect member care until LC-0 is done.
- `bun run verify:comments`.
- The test files `tests/unit/scripts/quality-*.test.ts`, `typescript-*.test.ts`, `format*.test.ts`,
  `shadcn-diff*.test.ts`, `comment-ratchet.test.ts`, `delete-comments.test.ts` and `agent-hooks.test.ts`, plus
  `tests/unit/format-gate.contract.test.ts`.
- The five document renderers with `--check` (FM-3).
- `bun run ci:preflight`. Pre-push runs the fast profile; run the full profile before a pull request that changes
  gates.

## 9. Numbers

Measured on Ubuntu at `6cf20a1ea` with every policy rule on. `lint-counts.json` has every row.

- **146,691 typed findings:** 34,641 in product code, 101,483 in tests, 10,567 in scripts and tooling. 146,555 are
  under the 842 pending entries; 136 are not (section 4.1).
- **One rule is 45 percent of the total:** `anti-slop/require-readable-spacing`, 65,667, cleared by M1. About 81,000
  remain after M1. How many M2 clears is unknown until it runs.
- **The slow part** is about 26,000 findings on unsafe types and assertions. That covers `no-non-null-assertion`
  (5,794), `no-unsafe-type-assertion` (4,942), the safety-comment rule (7,134; decision 6.1), `no-unsafe-member-access`
  (3,801), `no-unsafe-assignment` (2,611) and `anti-slop/no-unsafe-dictionary-type` (2,108). Each needs a real repair,
  and many sit on money, tenant or auth paths where design section 4.5 demands a preservation test first. The 2,036
  module mocks are the other slow part.
- **Typed lint over the repository** took 25 seconds of wall time, about 158 seconds of CPU and 1.9 GB of peak memory
  on Ubuntu. `oxfmt --check` took under 2 seconds and lists 261 files.

<!-- prettier-ignore -->
| Repair task | Entries | Findings | | Largest rules (all areas) | Findings |
|---|---:|---:|---|---|---:|
| `RS-tests` | 126 | 95,274 | | `anti-slop/require-readable-spacing` (M1) | 65,667 |
| `RS-packages-api` | 53 | 12,745 | | `eslint/curly` | 11,559 |
| `RS-scripts` | 35 | 9,344 | | `anti-slop/require-safety-comment-for-type-assertion` | 7,134 |
| `RS-apps-admin` | 49 | 8,655 | | `typescript/no-non-null-assertion` | 5,794 |
| `RS-packages-ui` | 46 | 3,285 | | `typescript/no-unsafe-type-assertion` | 4,942 |
| `RS-apps-factory-console` | 44 | 2,893 | | `typescript/no-unsafe-member-access` | 3,801 |
| `RS-packages-auth` | 40 | 1,921 | | `vitest/prefer-expect-resolves` | 3,699 |
| `RS-unicorn` | 42 | 1,376 | | `typescript/no-unsafe-assignment` | 2,611 |
| `RS-typescript` | 31 | 1,345 | | `unicorn/text-encoding-identifier-case` | 2,381 |
| `RS-apps-missionary` | 35 | 1,244 | | `vitest/valid-expect` | 2,303 |
| `RS-apps-donor` | 39 | 1,173 | | `anti-slop/no-unsafe-dictionary-type` | 2,108 |
| `RS-packages-database` | 37 | 984 | | `anti-slop/no-module-mocking` (MK-1) | 2,036 |
| the other 24 tasks | 265 | 6,316 | | `anti-slop/no-runtime-typeof` | 1,533 |

## 10. Risks and known problems

1. **Pull-request CI type-checks only affected workspaces.** A change only to root configuration, `scripts/` or
   `tooling/` may select no workspace, so `typecheck:programs` does not run; the unit test
   `typescript-root-programs.test.ts` covers the gap on same-repository pull requests (design section 7, E104).
   Fork pull requests skip the unit matrix.
2. **Program coverage is checked in the unit run.** A new `tsconfig` that `scripts/verify/typescript-programs.mts`
   does not classify fails `typescript-programs.test.ts`; the message names the fix. The parity list is deliberately
   not checked there, so it goes stale unnoticed: run its `--check` on resuming.
3. **Generated output is formatted by Oxfmt while the gate checks with Prettier.** The two agree on every generated
   file today. If a regeneration produces output Prettier rejects, finish FC-1 rather than hand-format.
4. **TypeScript 7.1.0-beta is a beta.** If it blocks a gate, the rollback of design L8 is one forward commit.
5. **Develop keeps adding findings, and new pairs cannot be parked.** Section 5.6 has the growth. Every new rule and
   workspace pair must be repaired before typed lint gates.
6. **The comment ban and this plan conflict until section 6 is decided.** A brief written from the unamended design
   (a `SAFETY:` comment, a reason comment in config, a reused LC-0 hunk) fails `verify:comments` in CI.
7. **#2731 merged without an independent review of its final head.** One reviewer skipped it for size and two others
   were at their limits. Decision 6.9.
8. **The formatter landing races develop.** Strict up-to-date checks and 8 to 23 merges a day mean the formatting
   commit goes stale quickly; plan the window (decision 6.5) and the top-up commit. Open pull requests at that time
   need a develop merge and a format run.
9. **The admin build job lacks `PAYLOAD_SECRET` in `ci.yml`.** This predates the change and is still true at
   `6cf20a1ea`.

## 11. What cost time, and what to do differently

- **Verify on Linux before believing a delegate's test run.** Delegates on Windows saw 147 failures in a run that had
  one real failure on Linux.
- **Derived records multiply.** Almost every commit staled one of the records in section 8.2 and failed a hook or the
  gate once. Regenerate all of them before each commit; a single script that does so would repay itself.
- **Push one branch at a time.** Pushing two stacked branches together starts a duplicate CI run whose cancellation
  looks like failures.
- **Check the install after switching branches.** A stale `node_modules` from the other branch failed one gate run.
- **A policy change can break an earlier task's controls.** PL-1 turned off the rule TS-3's typed controls used, and
  the pending list hid it. Controls now bypass the pending list and use a rule the policy keeps.
- **Engines differ in small ways that only a comparison shows.** The import-pattern depth difference (E81) was found
  by running both engines over every import specifier.
- **Briefs must name the protected files and the comment ban.** One patch edited two acceptance pins and missed a
  third. Today the bigger trap is the ban: say in every brief that no file may gain a comment.
- **A review by a different model earns its cost on product code.** The LC-0 repairs passed typed lint, five
  typechecks and 418 tests, and the review still rejected nine of seventeen.

## 12. Records

- **In this directory:** the plan and its records (section 2).
- **`records/`:** the delegate briefs, their reports and the LC-0 patch, copied from the coordinator's private
  folder on 1 December 2026. The reports name the exact edits proposed for later steps; section 7 says where those
  are superseded. `records/README.md` is the index.
- **Not published:** the owner's assignment and research handoff (see the header of `design.md`), the council's raw
  round transcripts (summarized in `council-record.md`), the coordinator's running log and its machine-specific
  scripts. They stay with the owner.
- **Evidence added during implementation:** E80 (Vitest listing), E81 (import-pattern depth), E82 (three new ESLint
  rules and the growth in findings), E83 (the re-measurement of 1 December 2026) and E84 (upstream releases on
  1 December 2026) in `evidence.md`.
