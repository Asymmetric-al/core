# Final handoff: the quality-toolchain migration (AL-2728)

Written on 17, 18 and 19 December 2026 for task CL-1. [`design.md`](design.md) is the plan (v11) and gives the reason for
each decision. [`evidence.md`](evidence.md) records each check with its revision. `tasks.md` names, beside each task,
the pull requests that integrated it, most with the merge commit; it does not name every pull request of this change
(not #2730, #2731, #3287, #3297, #3308 or #3311, among others). Section 1 below lists the milestone and close-out pull
requests, with the develop merge commit of each close-out pull request from #3289 on. `pause-handoff.md` is kept as
history; this file supersedes it. Facts hold at develop `bf93351cd5000d09682478df96667a10999d8c35`, the merge commit of
#3320 and the final revision, unless a line gives another revision.

**Status: every task is ticked, and the definition of done is met except three VR-10 cells of item 7, which are not
met and which the owner waived on 19 December 2026, and the native Windows runs of decision 6.21, which did not run
because the owner's PC did not answer.** The cells are Codex under T3, Cursor native and Cursor under T3
(section 6; E139). Item 9 is met by the measure of decision D12 since #3318 fixed R3 C1, the last of its important
findings (E138). On 18 December 2026 the owner lifted item 9's condition of different providers and the family
condition of design L13; they were lifted, not met (section 7). On 19 December 2026 the owner's decision 6.21 moved the
cohort to TSRS 7.1.0, TypeScript 7.1.2 and Oxlint 1.98.0, made TSRS the type checker of every gate, and moved Bun to
1.5.0, after design L1's qualification on Ubuntu (#3319, #3320; E139). VR-12, both halves, and VR-2 on Ubuntu passed
on `bf93351cd5`, the merge commit of #3320 (E139). **Neither L1's qualification nor VR-2 ran on native Windows:** the owner's PC did not answer from 07:08Z to at least 07:37Z on 19 December 2026
(section 4; E139). #3318, #3319 and #3320 had no separate
fresh reviewer: the owner told the coordinator not to hold the work for one (E138). The review findings not fixed are
tracked in #3309. A production release is not part of this change (section 6). This pull request, #3312, syncs the
delta spec into the new accepted capability `code-quality-toolchain` and archives the change (section 4).

## 1. What was built, and why

Core lints with Oxlint under the Ultracite policy and its anti-slop rules (all but the `SAFETY:` comment rule, which
decision 6.1 turned off), runs type-aware lint on TSRS, formats with Oxfmt, type-checks every gate on TSRS 7.1.0 and
builds with Microsoft's TypeScript 7.1.2 (decision 6.21; until 19 December 2026 the 7.1.0-beta native compiler did both
the checks and the builds). Classic TypeScript 6.0.3 serves the compiler API, the parser and the editor. General
ESLint with its configs and plugins, the direct Prettier dependency and every Core caller of Prettier are gone. Three
narrow ESLint bridges remain: the two typed Query rules, the six shadcn rules, and a residual bridge for the six
oracle rules, three JavaScript checks and three React rules that Oxlint cannot run yet (design L10, E111).

Why: one root policy in place of a package of configs; the anti-slop rules, with their crash on an alias patched (E5,
E18, E22); typed lint far cheaper than tsgolint with the same findings (E7, E12; BC-1 found exact parity, 2.05 to 3.98
times faster and 3.6 to 5.8 times less memory, E112); and Prettier's style in about one second instead of seven minutes
(E128). The repository passes the whole policy with no baseline of this change's own. Until PR #3310 merged on 18
December 2026 (`04cf97d191`, E136), 127 call lines in 69 product files reached that result through `rpcArgs`, which
section 4.5 forbids (R1b H1, decision D9). The repair was built by D9 Q2 condition 7: the type generator writes SQL NULL
into the generated arguments, `rpcArgs` stays as an identity whose parameter and result are the function's `Args` type
itself, overloads included, and `partialRpcArgs` is removed (section 6). The pending list reached zero, and `f5b88a6007`
deleted it with its check and `lint-counts.json`. Unused disable directives are errors on the typed run.

The pins of design L1 as amended on 19 December 2026 (decision 6.21), set by hand with the lockfile. `ultracite init`
and `ultracite upgrade` are never run on Core. Bun is 1.5.0 (#3319).

<!-- prettier-ignore -->
| Package | Pin | Role |
|---|---|---|
| `ultracite` | 8.3.2, with `tooling/quality/patches/ultracite@8.3.2.patch` | presets and anti-slop rules |
| `oxlint` | 1.98.0 (1.96.0 until decision 6.21) | linter |
| `oxfmt` | 0.81.0 | formatter |
| `tsrs` | 7.1.0, which ports TypeScript 7.1.2 (7.1.0-beta.tsrs7 until decision 6.21) | typed-lint backend and the type checker of every gate, through `tooling/quality/typecheck.mts` |
| `@typescript/native` | `npm:typescript@7.1.2` (7.1.0-beta until decision 6.21) | root compiler alias, for the type tests |
| `typescript` in the 14 product workspaces | 7.1.2 (7.1.0-beta until decision 6.21) | Next builds and editors |
| `typescript` at the root | 6.0.3 | classic API, parser, editor |
| `eslint`, `@typescript-eslint/parser` | 10.13.0, 8.72.0 | the three bridges |
| `@tanstack/eslint-plugin-query` | 5.108.0 | Query rules |
| `eslint-plugin-playwright` | 2.12.2 | Playwright rules, as an Oxlint JS plugin |

`oxlint-tsgolint` is not installed. The milestones: #2730 and #2731 (tools, compiler, preparation), #3220 (formatter
cutover and the one formatting commit), #3225 (linter cutover), #3229 and #3233 (the mechanical passes), the repairs by
area, #3289 (the last 35 test rules, the pending list deleted, unused directives as errors; `96fbb474dd`), #3290
(generated database types through API reads, scripts and tests, task 7.2, with the fix for a timing-dependent Admin test
that #3287 introduced, #3291; `bfb1acc173`), the close-out #3293 (`2c531ab39d`), the seam hardening #3294 and a
development-dependency security update #3295, both through #3297 (`91e08ae833`; E129, E130), the task 7.2 closure #3302
(`4a373bbfc4`, E131), the tooling fix pull request #3308, tooling and tests only under decision D8 (`9fefef5d2e`; E134,
E135), the `rpcArgs` repair PR #3310 (`04cf97d191`, E136), and the mock gate's PR #3311, tooling and tests only under D8
(`03ac4af2cc`, E136). PR #3313, tooling and tests only, which repairs four findings of the fresh final review of 18
December, merged as `0f19749c3b` (E137). On 19 December 2026: #3318, tests and tooling only, which fixes R3 C1
(`8f45f9dcfc`, E138); #3319, Bun 1.5.0 (`87e57b6606`, E139); and #3320, the cohort of decision 6.21
(`bf93351cd5`, E139).

## 2. What was demonstrated, what passed, what remains unverified

Against design section 1. Local runs were on Ubuntu unless a line says Windows.

<!-- prettier-ignore -->
| # | Criterion | Result |
|---|---|---|
| 1 | Exact pins; no `oxlint-tsgolint` | Passed: the manifest and lockfile (TC-1, UP-1, and the pins of decision 6.21, E139). Required CI and the full preflight profile run `verify:typescript-toolchain`, which checks the TSRS pin and that tsgolint is absent (L4) and, since #3320, that TSRS ports the TypeScript the workspaces pin and that no manifest script runs a compiler directly, since this pull request also after environment assignments, after a runner's flags with or without a value, or by a `node_modules/.bin/` path (section 7, #3320; E139); the fast profile runs it only when one of its inputs changed (E134) |
| 2 | One lint and one format config everywhere | Passed. `verify:eslint` rejects an ESLint, Prettier or Biome config (E113) and, since #3308, any `.oxlintrc.json`, `.oxlintrc.jsonc`, `.oxfmtrc.json` or `.oxfmtrc.jsonc`, and any `oxlint.config.*` or `oxfmt.config.*` other than the two root files (E134). It skips build and dependency folders, and at the root the agent-skill, vendor and scratch folders. The launcher and the format scripts also pass `--disable-nested-config`. At the final revision `bun run verify:eslint` exited 0 (E137); since #3313 it also refuses any `.eslintignore` it reaches, a tracked source file that a `.gitignore` or `info/exclude` matches, and a block comment that ESLint reads as rule settings (E136) |
| 3 | TSRS is the backend that runs (VR-2) | Demonstrated on Windows and Ubuntu at TC-4 (`55bf3cb9d`) and on Windows at UP-1 (`da6acec45`), and compared with tsgolint at BC-1 (E112). Decision 6.21 moved TSRS to 7.1.0 and made it the type checker of every gate as well; design L1's qualification ran on Ubuntu; its Windows run gave no result (E139). The rerun at completion that L4 asks for, on the final revision `bf93351cd5000d09682478df96667a10999d8c35`: on Ubuntu the TSRS backend test (50 tests), the launcher test (3 tests), the toolchain verifier and typed lint of `apps/factory-console` (no finding on 88 files) passed, and on native Windows it was not run: the owner's PC did not answer from 07:08Z to at least 07:37Z on 19 December 2026 (E139). Earlier reruns: on `0f19749c3b` on Ubuntu and Windows (E137) and on `8f45f9dcfc` on Ubuntu only (E138). On the owner's Windows PC the install runs with `--backend=copyfile`, because its Bun cache reached the NTFS hard-link limit (E133) |
| 4 | Compiler (VR-7) | Passed at TS-1 (`6e24bf412`) on 7.1.0-beta, with the strict builds and the rollback rehearsal; hosted controls for the three root programs (E125, E126). Since decision 6.21 the type checks run on TSRS 7.1.0, which ports TypeScript 7.1.2, and the builds, the generators and the type tests use Microsoft's compiler 7.1.2; L8's rollback was rehearsed again (E139). On the final revision, in a fresh worktree with a frozen install and no Turbo cache: `typecheck` passed 15 of 15 tasks on TSRS, none cached, the full profile's `build` stage built the shared packages and the three apps with Microsoft's compiler (40 tasks, none cached), and the ten type-test files passed (182 tests) (E139). The eight type tests of R3 C1 assert on both compilers since #3313 and #3318 (E136, E138); their reads through the classic checker or program API in three of them stay classic-only, as classic API consumers (decision D12) |
| 5 | Zero findings; pending list deleted | Passed: on the final revision typed Oxlint reports 0 warnings and 0 errors on 6,271 files with 730 rules (E139); on `0f19749c3b` it was 6,267 files with 729 rules (E137). The 16 findings of the new cohort were repaired in code (E139). Two inherited baselines remain (section 4). Until PR #3310 merged on 18 December 2026 (`04cf97d191`, E136), that result was reached through `rpcArgs` at 127 call lines in 69 product files (R1b H1; section 6) |
| 6 | Seeded failures (VR-3, VR-4, VR-5) | Passed on the final revision: the three unit shards passed in CI's push run on `bf93351cd5`, and the 52 test files of VR-1 to VR-5 and VR-8 passed for the new cohort on Ubuntu; the Windows run gave no result (E139). #3320 removed the `react/invariant` preview-state case and its two fixtures, which Oxlint 1.98.0 no longer reports, and added a failing and a clean case for the `separator` role (E139). Since PR #3313 the three unit shards also passed in CI's push run on `0f19749c3b` (E137). Before #3313 the item was not complete: `anti-slop/no-reduce-accumulator-copy`, `anti-slop/no-unknown-type-aliases` and `anti-slop/no-widen-then-assert` had no seeded failing fixture, nothing checked that every tracked source file is linted, and an inline ESLint comment could turn a shadcn rule off (findings A1, A2 and A3 of the fresh final review of 18 December, E136). #3313 added a failing and a clean example of each of the three rules (`f8d2b26ee1`) and the checks of A2 and A3 to `verify:eslint`; what it does not cover is in #3309 (E136). In #3313's pull-request run on `384a215b19`, GitHub's merge of `a3dbf56a1d` into `03ac4af2cc`, `quality-lint-scopes.test.ts` passed 84 tests and `script-verifiers.test.ts` 116 (E136). The seeded failures that existed earlier passed locally at LC-1 (E113) and in the required unit shards on `d0aa4b3eaf` |
| 7 | VR-8, VR-9, VR-6, VR-10 | VR-8 passed (E108 to E110), and again for the cohort of decision 6.21 on Ubuntu, but not on Windows (E139). VR-9 passed on Linux (E108) and Windows (E109). LC-1 then replaced the lint step of `lint-staged` with the Oxlint launcher (`7dd74de8a1`, E113); task 5.5 lists VR-9 among LC-1's checks, and no staging run on native Windows is recorded after E109. VR-6 passed: the `typecheck` cache probes at `980894306a` (E104), and `turbo.json` has not changed the `typecheck` task since; every lint task is uncached since LC-1 (`lint.cache: false`, E113). Since #3320 an edit to the type-check launcher re-keys every `typecheck` task, through `//#typecheck:programs`, but not the nine package `build` tasks, whose command is their `typecheck` command (E139). **VR-10: three cells are not met, and the owner waived them on 19 December 2026 (section 6; E139).** Observed as designed: VS Code with the committed settings (E124), Codex native (E127), and Claude Code under T3 and native (E132; the native run was in print mode, started by the coordinator and not interactive, as decision D5 asked for that cell). The hook script changed after two of these runs: Codex native ran blob `8b006adba9` (`87ba76a565`, E127) and the Claude Code runs of 17 December blob `eb16af8145` (`2c531ab39d`, E132); the final revision holds `5eabf57025`, which the T3 runs of 18 December used at `9fefef5d2e` (E136). The two commits between, `b4b8946de5` and `9338600b1f`, change what the hook does only when Oxfmt or Oxlint is not installed; with both installed it runs the same commands, and the three files that register the hook (`.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`) and `.vscode/settings.json` are the same from `87ba76a565` to `0f19749c3b`. Codex native and Claude Code native were not observed again on the final script. No live run had the network off: a live harness needs it to reach its model, and decision D5 has live runs recorded as network on. The hook with the network off is shown by one scripted run under `unshare -rn` at `fc290c5288`, which shows that the hook needs no network, not what a model received. The network state of the Codex native run was not recorded, though D5 took E127 to state it, and the worktree path and profile name of the 17 December runs are in the coordinator's private record, not in `evidence.md` (E132). Observed failing: Codex under T3 delivers no report in linked worktrees (E124, E127), and under T3 Cursor runs the hook once per edit and formats the file, but its report does not reach the model (18 December, E136); each cell of 18 December is one run, and its count of hook runs comes from a process poll every 150 ms, which can miss a short run (E136). Claude Code under T3 was observed again on 18 December (E136). Not observed: Cursor native. The run of Codex under T3 that was scheduled for 23 December 2026 was paused on 19 December 2026 and does not run (section 6) |
| 8 | VR-12 | Passed on the final revision `bf93351cd5`, the merge commit of #3320, by the same arrangement: the local half in a fresh worktree, where `format:check`, `typecheck`, `lint`, `ci:preflight -- --fast`, `db:types --check` and the full profile's `build` stage exited 0, and the CI half read from GitHub, where `test:unit`, `test:acceptance`, the full browser job `test-e2e` and the job of every required check succeeded in the push runs on that commit, each at its first attempt, with the full `ci:preflight` as one command marked not run (E139). Before it, on `8f45f9dcfc` (E138), and on `0f19749c3b`, by the arrangement of decision D6, a delegated decision by a Claude model: the local half in a fresh worktree, the CI half read from GitHub, and the full `ci:preflight` as one command marked not run, for the rule that keeps whole suites off a shared machine. Of the 27 stages the full profile selects on that commit, each ran in CI's push run, 19 also in the local fast profile and 5 as separate local commands; its `build` stage selects nothing there (E137). `lint`, `format:check` and `typecheck` passed on a fresh frozen install of `d0aa4b3eaf`, whose tree is develop `96fbb474dd` (E128). `test:unit`, `test:acceptance` and the eight required checks (`ci-gate`, `e2e-smoke-gate`, `migrate`, `smoke`, `local-supabase`, `local-supabase-auth-mail-a`, `local-supabase-auth-mail-b` and `api-contract`, as develop's branch protection lists them on 17 December; E134; `docs/ci.md` lists four of them as live and `api-contract` as planned, and `tests/unit/helpers/required-ci-checks.ts` lists five, #3309 item 5) passed in CI on `d0aa4b3eaf`, on `619ce05d40` (the head of #3290) and on `065013c592` (the head of #3297). The full `ci:preflight` was not run locally as one command, on a shared machine; the fast profile ran at every push. On `0f19749c3bb9b6bc4e44abb252c7fdd4ddd2e4bf`, the merge commit of #3313, in a fresh worktree with a frozen install and no Turbo cache: `format:check`, `typecheck`, `lint`, `ci:preflight -- --fast` and `db:types --check` exited 0, and the full `ci:preflight` was not run locally as one command. In CI on that commit's push runs, `test:unit`, `test:acceptance` and the job of every required check succeeded. The eight required checks succeeded on #3313's merged head `a3dbf56a1d`, which has the same tree (E137, which also records where each stage of the full profile ran on that commit). The earlier runs are E135 on `9fefef5d2e` and E133 on `4a373bbfc4`; on `4a373bbfc4` the advisory full browser job `test-e2e` failed once at one test, a race in a test helper (#3305), and passed when re-run |
| 9 | Independent final review | **Met by the measure of decision D12 since #3318** (E138). The important finding R3 C1 of 17 December, that eight type tests compile their fixtures only on the classic compiler (E134; #3309 item 11), is fixed: since #3318 the diagnostics assertions of seven of them run on both compilers, and the eighth, `patch-avatar-url.test.ts`, has none (its read through the classic program API stays classic-only); `rpc-args-compiler.test.ts`, added by #3310, has done so since #3313. On 18 December 2026 the owner lifted the condition that the reviewers be on different providers ("Don't worry about using the exact model seats anymore. just get it done. Just use whatever models are available with Claude code."); it was lifted, not met (design, amendment of 18 December 2026 to item 9). The rest of the item stands: it asks that the review has run and that its findings are fixed. The review has two parts. The Claude half read `4a373bbfc4`, the final revision of that day, on 17 December (E134). In place of the lifted half, three fresh Claude Opus 5.5 readers at xhigh, not shown the earlier reports, read develop `04cf97d191` on 18 December, and the coordinator, Claude Fable 5.2, checked each finding above minor: 0 blocking, 4 important, 4 minor (E136). #3311 and #3313 are not in that revision; each diff had its own fresh reads before it merged. Decision D12, a delegated decision by a Claude model, measures the findings of both parts by ruling D3, a delegated decision of 17 December 2026, also by a Claude model: "Blocking and important findings are fixed in follow-up pull requests; the rest are fixed or declined with recorded reasons." Of 17 December: R1b H1 repaired in #3310 (`04cf97d191`), R1b H2 in #3311 (`03ac4af2cc`), R1b H3 corrected in the documentation (decision D9, Q5), and W1, W3, G1 and task 7.2's C1 fixed in #3308, with the minor A2, A3, A4, A6, W2, W5, W6 and C6; A1 refuted (decision D8); the twelve minor findings named in #3309 declined for this change with decision D8's reasons (D12). Of 18 December: A1, A2, A3 and C1 repaired in PR #3313, merged as `0f19749c3b` (E136, E137); reader C's finding D2 corrected in this record; reader C's D1 and reader A's H1 and H2 declined with the reasons E136 records, which D12 upholds. #3318 was the tests pull request that D12 asked for, and it moved the final revision (decision D6; E138). Their reads through the classic checker or program API stay classic-only, as classic API consumers under item 4 (D12). #3318, #3319 and #3320 merged after the reviewed revision with no separate fresh read, by the owner's instruction of 18 December 2026 (E138). Earlier, the final review of #3289 used Claude Opus 5.5 reviewers and Claude Fable 5.2 verifiers (section 7) |
| 10 | Unfinished work named | Done: each item not finished is named, in the status paragraph and sections 2, 4 and 6; section 4 gives each of its items an owner |

**Financial precision and accessibility.** Design section 1 has no item for either. Financial precision rests on the
money rules of design section 4.5, on review, and on the unit, acceptance and browser suites that passed in CI on
the final revision (E139); a read of #3290's product diff found that no money conversion changed (E131), and #3310 lets two
bigint RPC arguments also accept a decimal string (decision D9). Accessibility rests on the `jsx-a11y` rules that the
Ultracite presets turn on in their own scopes (E134; section 5 names `jsx-a11y/prefer-tag-over-role` and
`jsx-a11y/no-autofocus` as off) and on the same suites; two mid-test focus assertions were removed in `65139b83b4`
(section 6). Since #3320 `jsx-a11y/no-noninteractive-tabindex` counts a focusable `separator` as interactive, as WAI-ARIA
1.2 does for a window splitter; the data-table column resizer is such a separator without the `aria-valuenow` a
splitter needs (section 4; E139). No accessibility audit is recorded in `evidence.md`.

VR-12 was run on `bf93351cd5000d09682478df96667a10999d8c35`, the develop merge commit of #3320, the last pull request
before this one that changes anything but Markdown and this change's own records (E139). A later pull request that
changes nothing but Markdown and this change's own records leaves the final revision where it is (decision D6): VR-12
is not run again on its merge commit, its checks are read from GitHub on its head and on its merge commit, and the two
run links are posted on it. This pull request changes more: it fixes the pattern of `verify:typescript-toolchain` that
finds a compiler run directly (section 7, #3320, and the second OpenSpec Verify, E139), makes two tests assert more (the workspace that a stale pin names,
and every step of the root `lint` script), moves the three records that live checks read to `tooling/quality/` and
repoints their readers, and archives this folder. On 19 December 2026 the coordinator amended decision D6 so that
it, too, leaves the final revision where it is and is checked the same way: it changes no product code, no pin and no
gate's command, the readers read the same records at their new paths, and the one changed pattern refuses more
ways to run a compiler and every script it refused before. Its new tests and every test file that names a file it changes ran on its head (E139).
E138, E137, E135 and E133 hold the earlier runs on `8f45f9dcfc`, `0f19749c3b`, `9fefef5d2e` and `4a373bbfc4`; each is
marked superseded.

## 3. Daily commands and workflow (design L3, L11)

<!-- prettier-ignore -->
| Command | What it does |
|---|---|
| `bun run lint` | The gate, uncached: typed Oxlint over the repository, then `lint:residual`, `lint:query` and `lint:ui`. Set `CORE_LINT_PARALLEL=1` on a shared machine |
| `bun run lint:fast -- <paths>` | Untyped Oxlint on named paths |
| `bun run fix -- <paths>` | Oxlint's safe fixes, then Oxfmt, on named paths; it refuses the root. Run `bun run typecheck` and the affected tests after it (`docs/ai/rules/code-quality.md`, "Autofix Caveats") |
| `bun run format`, `bun run format:check` | Oxfmt from the root |
| `bun run lint:ui <path> --raw` | The shadcn findings behind the ledger |
| `bun run typecheck` | Workspaces and `typecheck:programs` (root config, `scripts/`, `tooling/`), cached by Turbo. Each runs TSRS through `tooling/quality/typecheck.mts`, as do the nine package builds that type-check and `test:e2e:base-ui` (decision 6.21, E139) |
| `bun run db:types`, `bun run db:types --check` | Replays the migrations into a disposable Postgres container, so it needs a local Docker daemon. Without the flag it writes `packages/database/types/supabase.generated.ts`; the generator adds the SQL NULL arguments of decision D9, so a bare `supabase gen types` does not produce the same file. With `--check` it leaves the committed file as it is and fails with "Generated Supabase types are stale" when the committed file differs. Manual; no gate runs it |
| `git push` | Runs `ci:preflight` in its fast profile, which leaves out `skills:verify`, `verify:supabase-client-inventory`, `verify:eslint`, the build and the unit, acceptance and oracle suites. Required CI runs the suites and those three verifiers on every pull request, and the build when the compilation plan selects an app (`docs/ci.md`, "Fast profile"). A push to `production` runs the full profile |

- **A new checkout or worktree** needs Bun 1.5.0 (`.bun-version`, since #3319) and `bun install --frozen-lockfile`
  first, on the owner's Windows PC with `--backend=copyfile`, because the Bun cache reached the NTFS hard-link limit
  (E133). A checkout last installed with an older Bun also needs `node_modules/.vite`, `node_modules/.vite-temp` and
  `node_modules/.vitest-cache` deleted, or Vitest fails with "Vitest failed to find the runner" (`CONTRIBUTING.md`,
  E139). Until the install it has no Git hooks,
  because the install creates `.husky/_`, so only CI checks: a commit of an unformatted file succeeds with no hook
  output (E134). The edit hook names the missing tool and the files it did not check, says that only CI checks until
  `bun install`, and exits 0.
- **Pre-commit** is read-only. It refuses a staged file with unstaged changes, runs untyped Oxlint on staged JS and
  TS and `oxfmt --check` on every staged file, and writes nothing. Repair with `bun run format <paths>` or
  `bun run fix -- <paths>`, then stage again.
- **Agent edits, native or under T3.** `scripts/agent-hooks/after-edit.mjs` runs after each edit. Oxfmt writes the
  file, and untyped Oxlint findings go back to the model. It applies no lint fix and never blocks. It is registered in
  `.claude/settings.json`, `.codex/hooks.json` and `.cursor/hooks.json`. Codex runs it only after you trust it with
  `/hooks` in that checkout, and a linked worktree can show an empty hook list (E127). When no report arrives, which is
  the case today for Codex under T3 (E124, E127) and for Cursor under T3 (E136), and has not been observed for Cursor
  native (section 6), run `bun run format:check <paths>` and `bun run lint:fast -- <paths>`.
- **Antigravity.** No edit hook is registered for it, and it is not one of the six agent cells of VR-10 (Claude Code,
  Codex and Cursor, each native and under T3; decision D5). The council declined an Antigravity end-to-end run, because
  Antigravity is documented as explicit-command only (`council-record.md`, H-26); no Antigravity edit is recorded in
  `evidence.md`. After an edit there, run `bun run format:check <paths>` and `bun run lint:fast -- <paths>`.
- **Editors.** VS Code and Cursor use the Oxc extension that `.vscode/` recommends. Format on command; nothing runs on
  save. Select the workspace TypeScript version once (the root 6.0.3). Typed lint and the three bridges give no
  editor feedback, so run `bun run lint`.
- **Pushing from Windows.** On the final revision the fast pre-push profile was run on Ubuntu only (E139).
  `implementation-guide.md` section 2 says to commit and push from a standalone clone in WSL.

## 4. Not done here, with owners

<!-- prettier-ignore -->
| Item | Owner | State |
|---|---|---|
| Compiling the central tests | this change's coordinator, #2732 | Not done. Nine lint-context programs held 3,098 tracked files at `bfb1acc173`: `tests/`, and under `tests/unit/` the `apps/admin`, `apps/donor`, `apps/missionary`, `acceptance/issue-2364`, `packages/ui`, `cms`, `packages/api/principal` and `packages/api/projection` groups. Typed lint checks them strictly; no gate compiles them. `program-inventory.json` lists every file |
| The Base UI compliance fixtures | this change's coordinator; #3309 | Not done. About 60 test files under `tests/fixtures/base-ui-compliance/` are compiled by no automatic gate: the 31 in its program only by `bun run test:e2e:base-ui`, which no CI job or preflight stage runs, and 29 in no program, which typed lint reads without type information. `program-inventory.json` lists every file (R3 C2, E134) |
| Six hand-written declaration files | this change's coordinator; #3309 | Not done. `apps/admin/static-images.d.ts`, `packages/api/src/health/release-contract.d.mts`, `packages/auth/policy-pages.d.mts`, `packages/env/src/database-url.d.mts`, `scripts/lib/published-passwords.d.mts` and `tests/fixtures/base-ui-compliance/styles.d.ts` are in programs, but `skipLibCheck: true` skips their bodies, so a declaration naming a missing type passes the typecheck (R3 C4, E134). The setting predates this change |
| The mock and program records | this change's coordinator; #3309 | Dated, not gated. Since this pull request they are `tooling/quality/module-mock-inventory.json` and `tooling/quality/program-inventory.json`. Each has a `--check` that no gate runs; both matched the tree at `4a373bbfc4` (E134), and both fail at `bf93351cd5`: the program record counts 6,107 tracked files where the tree has 6,109, and one mock line moved by a line (E139). Section 5 says what refuses a mock of Core's own module. The program coverage unit test counts membership in any program as coverage (R3 C5, R4 G5) |
| The run-time refusal of a namespace spy in the unit setup | this change's coordinator; #3309 item 1a | Not done, and not part of this change's definition of done (D10 Q3): its own pull request, of the High class. It is built once a review sees such a form in a diff or in the tree (decision D10; #3309 item 1a); until then review is the control (section 5). A spy on a module namespace reached through another value is read by neither lint nor the module mock gate (probes P4 and P5 pass, `x14`). The follow-up makes `tests/setup/unit-env.ts` refuse such a spy at run time; it is accepted when P4 and P5, as tests, throw at the spy, the unit and oracle suites are green in CI, and the setup file gains no cast and no disable directive (D10 Q3 condition 1) |
| The legacy shadcn repair and the ledger's retirement | `integrate-design-system-lint`, tasks 5.4 to 5.10; #1864 | Not done; enforcement is preserved through `lint:ui`. At `bfb1acc173` the ledger `tooling/eslint-config/suppressions.json` allowed 1,094 findings in 83 files. Raw count: 1,098 in 84 files at LC-1 (E113), 1,094 in 83 files on `4a373bbfc4` (E133; posted on #1864) |
| The comment baseline | `ban-source-comments` | Inherited. At `065013c592`, `comment-baseline.json` allowed 17,727 comments in 2,250 files; `verify:comments` keeps it from growing |
| The factory pack release | the factory | `scripts/archon-factory/pack/**` stays in the ignores of `oxlint.config.mts` and `.prettierignore`, and `scripts/tsconfig.json` excludes it. Its 13 files that tests import are classed lint-context in `program-inventory.json`, but they are neither compiled nor linted (R3 C3, E134; the class is in #3309). Neither cleanup is done here |
| A gate for the generated database types | whoever owns `supabase/` migrations; #3298 | Nothing automatic checks that the generated Supabase types match the migrations; `bun run db:types --check` is manual. #3309 item 14 names the same gap, with the same owner and whoever owns CI for the job |
| Import and Tailwind class sorting; `prefer-query-options`; a process-wide network guard for unit tests | #3301; #3300; #3299 | Deferred (design section 10) |
| Other active changes that still name ESLint | their owners | `enforce-jsx-a11y-lint` targets the retired ESLint config and is the owner's to decide (design section 13). The designs of `ban-source-comments` and `adopt-tanstack-oracles` name the retired ESLint base; their requirements agree with what is built. `speed-up-local-gates` was amended to name Oxlint. One clause of its edit-hook scenario, "misordered imports are reported", was replaced by "the hook applies no lint fix, so no import is removed, merged or reordered": import sorting is outside this change (the proposal's non-goals), no Oxlint rule orders imports and the formatter does not sort them. The requirement "The Edit Hook Reports Every Outcome" and its scenario "ESLint exits 2 after printing its results" said the hook reports the results ESLint printed when ESLint exits 2; they now say that when the linter fails or prints no readable results the hook names the files it did not lint and why, and reports none of them as clean (scenario "The linter fails or prints no readable results") |
| Splitting the generated-types compiler fixture by read family | #3303 | Deferred. `supabase-generated-types-compiler.test.ts` is over the 1,000 lines the code-quality review skill names; CodeRabbit raised it on the task 7.2 closure and agreed with the deferral, because each fixture compile builds a new TypeScript program |
| The race in the browser-test helper `documentScope` | the owner of the tenant-address browser tests; #3305 | Not done. On the push of `4a373bbfc4` the advisory job `test-e2e` failed once at `missionary-tenant-address.spec.ts:158`, because the helper read the tenant marker while a streamed second copy existed, and passed when re-run (E133). The job gates production through `e2e-gate`, so the race can fail a release run |
| A hydration wait and a tenant-address match in the browser tests' sign-in setup (`tests/e2e/global-setup.ts`) | the owner of the browser tests; #3306 | Not decided. An unpushed branch of this change held the hardening; develop rewrote that branch's smoke test another way and the sign-in part never landed. No browser test was run to show whether it is needed |
| A mark on the inbound email row when routing fails for good | the Support Hub's owner; #3304 | Not done. When the routing step throws and the retries run out, the Inngest run fails and nothing is written to the inbound email row. That was so before the closure; the closure adds one more way to reach it (E131) |
| Archiving this change | the coordinator | Done in this pull request, by `docs/ai/skills/openspec-archive-change/SKILL.md`, the last step of the close-out plan. It creates the accepted capability `code-quality-toolchain` from this change's delta spec and moves this folder to `openspec/changes/archive/2026-12-19-adopt-ultracite-quality-toolchain/`. First it moved the three records that live checks read to `tooling/quality/` (`supabase-client-inventory.json` for `verify:supabase-client-inventory`, `module-mock-inventory.json` and `program-inventory.json`) and repointed their readers, and `quality-policy-reasons.test.ts` now reads `design.md`, `tasks.md` and `pause-handoff.md` at their archive path (E139). That a live test reads the archived folder is named in #3309. The change is archived with two things recorded as not met or not run, not as passed: the three VR-10 cells of item 7, which the owner waived, and the native Windows runs of decision 6.21 (the row below; #3309 item 20) |
| Whether the research handoff and assignment join this repository | the owner | Open, not blocking (design section 13) |
| The final-review findings not fixed in the fix round | the owner each item of #3309 names | Item 11 (R3 C1, eight type tests that compile only on the classic compiler) is done: since #3318 the diagnostics assertions of seven of the eight run on both compilers, the eighth has none, and their reads through the classic checker or program API stay classic-only (decision D12), so design section 1 item 9 is met by D12's measure (E138); `rpc-args-compiler.test.ts`, added by #3310, has run on both since #3313. The twelve minor findings of 17 December are declined for this change with decision D8's reasons and stay in #3309 as later work (D12). #3309 lists them in the order of decision D8, and as item 13, in five points, the minor findings of the review of #3308 left as they are, with the reasons its confirmation corrected; A5, the shadcn ledger's growth, is on #1864 (E134). #3309 holds items 1 to 15 and item 1a. Item 1, the mock gate, is done (#3311, `03ac4af2cc`); item 1a is the run-time refusal above. Item 14 holds the four limits the repair of `rpcArgs` leaves (#3310): the transform passes over a shape it does not recognize without saying so; the `Returns` side of the three generic RPC wrappers is not compared; `db:types --check` is no CI gate (#3298); and a tenant id is known by its name. Item 15 holds the minor findings of 18 December, listed below |
| Showing a `$0` gift amount where the Admin CRM detail drawer shows none today (`apps/admin/app/(app)/crm/detail-drawer.tsx:533`) | the product owner; #3317 | Not done here: the change keeps today's output, and the council left showing `$0` to a product follow-up (`council-record.md` sections 9 and 10). Filed as #3317 on 18 December 2026. |
| The three VR-10 cells of item 7: Codex under T3, Cursor native and Cursor under T3 | the owner; T3's providers for the two cells under T3 | Not met, and waived by the owner on 19 December 2026; tasks 5.6, 8.2 and 8.4 are ticked (section 6; E139). Where no report reaches the model, the fallback is `bun run format:check <paths>` and `bun run lint:fast -- <paths>` (section 3) |
| Bun 1.5.0 on the factory VM | the factory's operator | Not done. #3319 moved the repository, its workflows and the Vercel installs to Bun 1.5.0; the factory VM's own Bun (`/opt/bun-1.4.3`) and its check image stay on 1.4.3, and its version tests expect 1.4.3. The operator's steps, in order: download `bun-linux-x64.zip` of release `bun-v1.5.0`, verify it against `SHASUMS256.txt` and its signature, and install it root-owned as `/opt/bun-1.5.0/bun`, keeping `/opt/bun-1.4.3`; build the check image `core-archon-checks:node24.22.3-bun1.5.0-jq` from the recipe of 18 November on the same pinned Node base, and record its image ID, config digest and in-image hash; run `qualification/check-executor.mjs` against it from a tree that expects 1.5.0, with `verify:bun-version` and `node scripts/verify/bun-version.mjs --runtime` in the executor; land one reviewed commit that moves `PIN.checkImage` (`scripts/archon-factory/installation/install-logic.mjs`), `install.mjs`'s `BUN_DIR` and `IMAGE_TAG`, `check-executor.mjs`, `README.check-executor.md`, `docs/ops/archon-vm100-factory-runbook.md` and `archon-ops-install.test.ts`, with a dated section in `docs/ops/archon-vm100-commissioning.md`; run the installer, reload and restart the engine; reinstall `node_modules` in every reused clone and workspace (the executor's scratch list, `pack/.shared/executor.mjs`, does not name `.vitest-cache`); then run `qualification/publication.mjs`. No image ID or digest is recorded here, because none was built |
| A focusable column resizer without `aria-valuenow` | the owner of `packages/ui` | Not done. The data-table column resizer (`packages/ui/components/shadcn/data-table/hooks/use-column-resizing.tsx:253-256`) is a focusable `separator`, a window splitter in WAI-ARIA 1.2, which needs `aria-valuenow`. #3320 made Oxlint 1.98.0 count it as interactive and left the attribute to its owner (E139) |
| "Keep Bun 1.4.3" in `complete-repository-modernization` | that change's owner | `openspec/changes/complete-repository-modernization/design.md:21` still says "Keep Bun 1.4.3"; since #3319 the repository is on Bun 1.5.0. Not this change's document to amend |
| A TS2322 that only the classic compiler reports | the API owner; #3309 | Not done. The classic TypeScript 6.0.3 reports `packages/api/src/admin/contribution-operations/detail-get.ts(221,9): error TS2322`; TypeScript 7.1.2 and TSRS 7.1.0 do not, and no gate type-checks `packages/api` on the classic compiler, so nothing fails. Seen on 19 December 2026 while comparing the compilers; named in #3309 |
| VR-2 and L1's qualification on native Windows | the owner; the coordinator runs them when the PC answers; #3309 item 20 | Not run: the owner's PC did not answer from 07:08Z to at least 07:37Z on 19 December 2026. On the PC, with Bun 1.5.0 and `--backend=copyfile`: VR-2 at `bf93351cd5` (the toolchain verifier, `bun-version.mjs --runtime`, the TSRS backend and launcher tests, typed lint of `apps/factory-console`, `rpc-args-compiler.test.ts` and the ten type tests, 10 to 20 minutes), and E91's two reproducers, VR-1 to VR-5 and VR-8 (E139). #3320 merged before the Windows half of L1's qualification reported, so the cohort is on develop already; if a Windows run fails, the remedy is a fix or the rollback of design L8 as amended |

Named in #3309 on 18 December 2026, one line each (E136):

- #3310, part G's G1: a test title claims a member-level check.
- #3310, T2's observation 1 and reader A's H2: the exported name `NullableRpcArgs` no longer adds null.
- #3310, T2's observation 3: the rule knows tenant ids by name, so a tenant id whose name holds no "tenant" is not
  caught.
- #3310, the SQL probe part T2 offered: a null tenant id against a local stack, not run.
- Reader A's open question, run on 18 December 2026 on `0f19749c3b`: 7 of the 611 functions of `public` are strict, so
  they return NULL without running when an argument is null; none takes a money amount or a tenant id, and each of the
  four call sites passes a `string` and validates the answer at run time. Left, minor: the generated `Returns: string`
  of `mail_suppression_key`, `normalize_email` and `normalize_currency_code` beside an argument that accepts `null`.
- #3310, part G's G2: the one new `@ts-expect-error` and the `satisfies` in
  `tests/unit/acceptance/issue-3013/dispatch-outcome-command.postgrest.acceptance.test.ts` are compiled by no gate, like
  every central test until #2732.
- #3310: the tenant guard's test and its fix share one commit, so red-first rests on the builder's record, not on commit
  order; the coordinator ran the test on develop before the branch, and it failed.
- Reader A's H1: the two acceptance test files of `938d72f35b` do not repeat, beside their `windows` constant, the
  reason their harness gives for the skip on Windows.
- Reader C's D1: `rpcArgs` returns the caller's own object, not a copy; no caller changes it afterwards.
- #3311: narrowing the link scope to the links on the way to a Vitest include root.
- #3311: `gitTree` leaves a temporary folder when its own setup fails; no test pins Vitest's alias table to the
  classifier.
- #3311: an offender line can start with text a tracked folder name controls.
- #3311: an encoded `?` or an upper-case scheme in a `file:` URL is classed as external.
- #3311: a tracked name that is not UTF-8 is not read.
- #3311, from CodeRabbit on `b2482d7b54`: a linked workspace `package.json` is read before the policy refuses the link.
- #3311, from CodeRabbit on `b2482d7b54`: a local run does not read a tracked test file missing on disk.
- #3311, from CodeRabbit: a local run reads through a regular index entry that is a link on disk.
- #3311, from CodeRabbit on `b2482d7b54`: the 1,496-line test file; the two passages of `docs/ci.md` to link.
- #3311: the gate lists the index twice under `--policy`.
- #3313: an `.eslintignore` inside a folder `verify:eslint` does not walk.
- #3313: `global`, `globals`, `exported` and `eslint-env` comments are not refused.
- #3313: the comment refusal covers paths the UI bridge itself ignores.
- #3313: a tracked source file force-added under a git-ignored folder Oxlint skips fails the check.
- #3313, the second reader's M1: the new git-backed tests stage with `git add .`, so a global git ignore can fail one
  locally.
- #3313, from the second reader: `docs/ci.md` does not name the three new refusals of `verify:eslint`.
- #3313: whether Oxlint reads an `.eslintignore` under a differently cased name on a case-insensitive file system was
  not tested.
- #3313: in `rpc-args-compiler.test.ts` the refusal test asserts message patterns, not codes (TS2345 on the classic
  compiler, TS2741 on the native one).
- #3313: the native program of the helper-body test holds one file more than the classic one, the tracked
  `supabase.generated.ts`; no test asserts it beyond the guard that the tracked `rpc.ts` is absent.

Named in #3309 on 19 December 2026, one line each (E139):

- The second OpenSpec Verify's W3: the scenario "An authored route contradicts its generated types" holds because each
  app's `typecheck` script runs `next typegen` before TSRS, and only hand-run controls show it (E104; E139 on TSRS). No
  test seeds such a route, and no test pins the `next typegen` step of the four app scripts.
- `verify:typescript-toolchain` does not see a compiler run behind a wrapper such as `env`, `cross-env` or `sh -c`, or
  after a pipe.
- The program and mock records in `tooling/quality/` are stale, and no gate runs their `--check` (the row above).
- `quality-policy-reasons.test.ts` reads `design.md`, `tasks.md` and `pause-handoff.md` from this change's archive
  folder.

The four decisions that `pause-handoff.md` section 6 left open:

- **6.5**, a short pause on merges into develop while the formatter landed: moot, because the formatter landed in #3220.
- **6.7**, `react/no-deprecated`: settled at LC-1. The residual bridge keeps the rule on in the app scopes (E111;
  `tooling/quality/eslint-residual.config.mjs:58` at `0f19749c3b`).
- **6.10**, the stale branch `cursor/prettier-rewrite-notices-80db`: the owner's. On 18 December 2026 GitHub still held
  it at `44876dd280`, with no pull request; it is not deleted.
- **6.11**, reporting the anti-slop crash to Ultracite: the owner's, and optional. The draft is
  `records/reports/tc-2-upstream-report.md`; no record says it was sent.

## 5. The two exceptions to the no-growth rule (design L5)

- **E96, three entries** (first amendment, 11 December 2026): `typescript/no-explicit-any` in `tests` (185 findings)
  and `eslint/no-unused-vars` in `tests` (57), owned by RS-tests, and `eslint/no-unused-vars` in `scripts` (6), owned
  by RS-scripts. #3239 deleted the scripts entry with its row in the fixed list (`5acee92b8d`). #3243 deleted the
  two test entries and added a failing and a clean seed for each rule (`e3c096a0fb`).
- **E97, sixteen entries** (second amendment): 12 RS-react pairs in `packages/*` and 4 RS-tests pairs in `tests`,
  55 findings. #3216 deleted all sixteen before LC-1 (`b0d4d03946`, E106). The seed reduced from the data grid also
  fails under the incumbent ESLint rule, which closes PL-0 F2 (E106, E107).

The fixed list that admitted these entries was empty when `f5b88a6007` deleted it with the pending list. No rule is off
for having findings: every rule turned off or narrowed carries its reason as data in `oxlint.config.mts`, the category
setting included since #3308. Three settings are named here.

- **Inherited:** `react/exhaustive-deps` is off in the nine vendored ReUI grid files, as the incumbent root ESLint
  config had it (`8241b7b8f0`), so the files re-sync from the registry. ESLint did not enforce
  `react-hooks/exhaustive-deps` in the nine vendored grid files (`8241b7b8f0:eslint.config.mjs`, kept to `7dd74de8a1^`);
  the grid keeps every parity rule ESLint enforced there (R1a A1, refuted; E134).
- **Policy scope:** `categories: { correctness: "off" }` keeps Oxlint's default category from running plugin rules
  outside the scopes the presets give them; rules it alone turns off: 104 correctness rules of the jsx-a11y, React, Next
  and Vitest plugins, each decided by an Ultracite preset: 101 are turned on by a preset in its own scope (99 stay on
  there; Core's adaptations block sets `jsx-a11y/prefer-tag-over-role` and `vitest/require-mock-type-parameters` off in
  every source file), and three are set off by their preset everywhere (`jsx-a11y/no-autofocus`,
  `react/forward-ref-uses-ref` and `vitest/valid-title`); none is named by no preset, and the body of #3308 lists
  all 104. Without it the root typed run loads 732 rules instead of 729 and reports 91 warnings from ten preset-scoped
  rules (E134). So no rule is left for the tracking issue to consider adopting (D8 Q3 condition 4).
- **Added during the repairs, two overrides.** `unicorn/prefer-import-meta-properties` is off in bundled Next.js app
  modules, because Turbopack leaves `import.meta.dirname` undefined at runtime (`fac2973ee6`). Typed rules are off for
  the 17 root TypeScript configuration files (`oxlint.config.mts:1011-1019`, added in `ab3f54cc15`): no `tsconfig.json`
  covers them, so TSRS would check them against a non-strict inferred program, and `tsconfig.root.json` typechecks them.
  E117 retired the six `(root)` pending entries this way (743 to 737), without repair. With the override removed, typed
  lint reports 11 findings in six rules in six of the files, measured against that non-strict inferred program, the
  condition the override exists to avoid (E134). #3309 carries letting TSRS check these files against
  `tsconfig.root.json` and then deleting the override.

Each remaining `oxlint-disable` names its rule, an invariant and an AL issue (`verify:eslint`). At `bfb1acc173` product
code held 26 such lines in 15 files. At `4a373bbfc4` the tests held 333 `anti-slop/no-module-mocking` directives, and
the mock inventory counts 333 module mocks, all external boundary, 0 namespace spies and `core-internal` 0 (E134). That
0 is the gate's own reading. PR #3311 brought the gate, `verify:module-mocks`, which counts a module reached through
`node_modules/@asym/` as Core's own (D9). In the trees the gate reads, direct mocks of Core's own modules and direct
namespace spies are refused by `verify:module-mocks` in CI and the fast pre-push profile. A mock or a spy reached
through another value is read by neither the gate nor lint (probes P4 and P5 pass, `x14`); section 4.5 forbids it,
review is the control, and #3309 tracks a run-time refusal. A search at `b2482d7b54` found none in the tree. The search
tool listed one file to be read,
`tests/unit/acceptance/issue-2681/wp8b-3-inbound-lifecycle.realstack.acceptance.test.ts`, which returns a module
namespace inside an object and holds one spy. That spy is on a database client the test harness builds, not on the
namespace, so the file holds no mock or spy of that kind (D11). The search parses tracked script files for the forms it
lists; it does not follow a value through a later assignment, a parameter or a closure, nor see which module a computed
import loads. Ruled in D10 and D11 by a Claude model; not a different-family review. Section 9 of the coordinator's
search report, `f4-search.report.md`, kept outside the repository, lists all its limits. The record's `--check` is not
gated (section 4).

## 6. Blockers, unfinished goals, fallbacks and manual steps

No blocking or important finding is open. PR #3310 repaired R1b H1 and merged on 18 December 2026 as `04cf97d191`
(E136), and #3318 closed R3 C1, the last important finding, by decision D12's measure (E138). Three VR-10 cells are not
met. Asked on 19 December 2026 whether they could be named as not met so that tasks 5.6, 8.2 and 8.4 close, the owner
wrote: "I don't care about any of this. Just get the work done. I don't care for all those dumb rules." They are
recorded as not met and waived by the owner, the three tasks are ticked, and decision D5's rule that such a finding
ticks no box is set aside for these three cells only (design section 1, amendment of 19 December 2026 to item 7; E139).
The cells:

- **Codex under T3.** E124 and E127 record that its linked worktrees list no hook, so no report reaches the model. A
  run scheduled for 23 December 2026 was to observe it once more and then close the change. After the waiver the
  coordinator paused that scheduled task on 19 December 2026; it does not run unless someone turns it on again. In
  decision D5's words, "no further engineering on it is done in this program".
- **Cursor native.** Not observed. Observing it needs one agent edit in Cursor with the owner's own profile and
  window, recording the settings file, profile and worktree, whether the hook ran once per edit, whether Cursor also
  fired the Claude registration it reads (L11), and whether the report reached the model. The owner did not run it and
  waived the cell.
- **Cursor under T3.** Observed on 18 December: Cursor ran its own registration once per edit and formatted the file,
  and the report did not reach the model (E136). By the coordinator's reading this cell changes only if T3's Cursor
  provider passes the hook's output to the model, which no change in this repository can make it do.

Until each cell delivers its report the fallback is the rulebook's: `bun run format:check <paths>` and
`bun run lint:fast -- <paths>`. The Claude Code native run was a print-mode run started by an agent, not an interactive
session (E132).

**How the change closed.** This section asked for the owner's decision if a cell could not deliver its report, because
that changes what design section 1 item 7 asks. The owner's waiver of 19 December 2026 is that decision: item 7 is
amended so that the three cells stay recorded as not met, with the rulebook's fallback, and the rest of item 7 is met.
Every box of `tasks.md` is ticked. By the coordinator's reading, Codex under T3 and Cursor under T3 fail for reasons
outside this repository; if T3's providers later pass the hook's output to the model, a recorded run can say so in a
later change. Archiving follows as section 4 says.

Unfinished:

- **R1b H1 (blocking, confirmed; repaired):** until PR #3310 merged on 18 December 2026 as `04cf97d191` (E136),
  `rpcArgs` and `partialRpcArgs` turned arguments that may be null or missing into the generated argument types,
  unchecked, on 127 `rpcArgs` call lines in 69 product files and 2 `partialRpcArgs` call lines, and release 12 still
  holds that form. The repair corrects the `Database` type once (D9). It is built by D9 Q2 condition 7, because the
  mapped type of condition 1 failed condition 8. A transform in the type generator, `scripts/db/sql-null-arguments.mts`,
  called from `scripts/db/generate-types.mjs`, with its rules as data in `scripts/db/sql-argument-rules.mts`, writes SQL
  NULL into the generated arguments, and the generated file is regenerated through it. `rpcArgs` stays as an identity
  whose parameter and result are the function's `Args` type itself, overloads included; `partialRpcArgs` and
  `BigintKeys` are removed; and the tenant guard refuses a short claim payload with `TenantGuardError` before any client
  call. A tenant id (a name ending in `_tenant_id`, `p_tenant` or `target_tenant`) keeps its non-null type except in 15
  listed `function.argument` pairs: ten where null has a meaning and five where it looks unintended. VR-12 and VR-2
  passed on `0f19749c3b`, the merge commit of PR #3313, which holds `04cf97d191` (E137). VR-12 did not run on
  `04cf97d191` itself. Between the two commits no file under `apps/` or `packages/` differs
  (`git diff --stat 04cf97d191 0f19749c3b -- apps packages` prints nothing), so the product code at both is the same.
  The coordinator reads this as meeting D9 Q6 condition 2, and task 7.1 is ticked. Five calls pass a null tenant id to
  SQL functions that always refuse it, so they fail closed today: the four Eve admin-memory calls at
  `packages/api/src/eve/admin-memory/control.ts:196,289,373,411` and `set_eve_kill_switch_for_operator` at
  `packages/api/src/eve/governance/control.ts:54`; they are the five unintended entries, and #3307 names them for the
  owner.
- **The review by another provider** (section 2, item 9). The close-out pull requests that carry product code, #3294 and
  #3302, merged under the exception of 17 December to design L13. On 18 December 2026 the owner lifted the family
  condition for the rest of this change, so no review by another provider follows; it was lifted, not met (E136).
  #3290's product diff: which model wrote each of its files is not recorded; two Claude models read it after the merge
  (E131), and reader C of the fresh final review read it again (E136). PR #3313 merged on 18 December 2026 as
  `0f19749c3b`, and VR-12 and VR-2 passed on its merge commit (E137). #3318, #3319 and #3320 were built and merged
  under the owner's instruction of 18 December quoted in section 7, with no separate reviewer (E138, E139). Item 9 is
  met by decision D12's measure since #3318, and task 8.4 is ticked (section 2, row 9; E139).
- **Task 7.2** is ticked. It rested on the different-family final review (design L13, amendment of 17 December 2026),
  which the owner lifted on 18 December 2026; it was lifted, not met (design, amendment of 18 December 2026 to L13). In
  its place reader C of the fresh final review of 18 December, one Claude Opus 5.5 session, had task 7.2's product
  diffs, #3290 and #3302, in its brief, among the six pull requests merged after `96fbb474dd`; readers A and B had other
  briefs (E136). The review's four findings above minor were repaired in PR #3313, which merged on 18 December 2026 as
  `0f19749c3b` (E136, E137). One of the eight type tests of R3 C1,
  `tests/unit/packages/database/admin-read-projections.test.ts`, came with #3290 (`f944129c82`): its diagnostics
  assertions run on both compilers since #3318 (E138), and its reads through the classic checker or program API stay classic-only
  (decision D12). No per-cast list exists for the casts removed before #3290 (E87's 51 and those outside
  `packages/api/src`); their reads are covered by the generated client types, the inventory check and typed lint, not by
  a test per read. The inventory script follows a cast back to its read only along some paths: it does not follow a
  value returned by a method call on an object or class, a value passed through a call such as `structuredClone`, a
  later assignment, or a port whose `from` or `rpc` is a class method or a `vi.fn()`, and it counts assertions only, so
  a type given by annotation over an `any` row is not an entry. The script is unchanged by the closure, and those limits
  hold in production scope too (E131). Of the 25 production entries of the older record, nine got a compile case in the
  closure and sixteen did not. A reading of the code, with nothing run, found a test that feeds a wrong-shaped row to
  the parser for fifteen of the sixteen. The last, the gift holds in `packages/api/src/shared/line-based-gifts.ts`, has
  a compile case only and checks less at run time than it did before the casts went: `id` and `reason` are no longer
  coerced (E131, row T14). In the closure's fixture, two of the nine cases prove less than the others (rows R2 and R4),
  and the adapter's client type is a copy, because the adapter does not export it.
- **Accepted from the two reads of #3290's product diff, and not changed** (E131). The missionary portal context now
  turns a malformed stored profile value into null without a log. Two tests in `board-lane-jump.test.tsx` each lost
  one mid-test focus assertion in `65139b83b4`, the repair of a focus flake; each still asserts its named claim.
- **An unreadable routing reply** now fails the Support Hub routing step (`inbound_route_reply_invalid`) instead of
  being reported as routed. No reply the merged SQL returns triggers it. When any routing error runs out of retries,
  the Inngest run fails and nothing is written to the inbound email row (#3304, section 4).
- **Two product decisions the owner took on 10 December** (design, decisions 6.17 and 6.18; both merged through #3202,
  `da515a51e1`): the staff idle-limit sign-out retry, taken as a behavior fix in #3147, which no failed request reaches
  today (E101); and the donor overview's failed-gift alert, which shows a gift dated D from D through D+45 and removes
  it at the start of D+46 (#3144).
- **Lint is not faster:** 127.8 s against 122.1 s. Typed Oxlint takes 24.9 s, and the bridges most of the rest (E128).
  Memory fell 32% and CPU 44%. Retiring the bridges is what would shorten it.
- **Residuals of the final review.** #3294 left four seams, with reasons (E129): `postedChangesHandler` in
  `packages/api/src/admin/contribution-operations/posted-change-routes.ts` still takes its capability check as a
  parameter, its test grants one capability at a time, which no real role holds, and its production wiring passes
  `requireCapability`; the `recordApproval` option of the document cutover command goes with #2066's deprecated field;
  and the `requestEmailChange` password check and the `processResendWebhook` verifier need large or stack-only test
  rewrites. At `065013c592` a text search finds 30 product files that take the auth reader as a parameter or option
  (42 lines, not read one by one); production passes the real reader. Four minor findings of the last review round are
  accepted and not fixed (E129). The four seams are left as they are with the reasons above, and no issue tracks them.
- **Residuals outside this change's scope.** CodeRabbit's finding on #3293, that `packages/env/src/schema.ts` accepts an
  `http:` Supabase URL that is not loopback, was declined there and is not changed. Vulnerable `glob` copies stay
  installed under other packages (E130). The three JavaScript checks Oxlint cannot run are held by the residual bridge
  (E111); no upstream report of that gap is recorded, and none is posted without the owner. A review of an early
  test-integrity lane, delivered on 18 December after a usage limit, named a limit in product code that this change did
  not introduce: `assertNoError` in `packages/api/src/admin/contribution-operations/operations.ts:91-98` (`cf3c54ff41`,
  June 2026; 18 calls in that file) re-throws a database error as `new Error(error.message ?? fallback)`, which drops
  its `code`, `details` and `hint`. `authRefusal` in `packages/api/src/shared/http-errors.ts:171-187` declines to read a
  message as a refusal only when one of those fields is present (`hasDatabaseErrorFields`, `:155-169`, added by
  `9bd62690f2` of AL-2671). So a database message that starts with "Forbidden: " and passes through such a re-throw
  becomes a 403 that carries the message. At `0f19749c3b`, 95 lines in 30 files under `packages/api/src` re-throw
  `new Error(error.message…)`, and 17 lines in 10 files under `supabase/migrations` raise a message that starts with
  "Forbidden" on purpose (an 18th match of the search is a SQL comment). The coordinator rates it low. It is the API
  owner's, under AL-2671; no issue is filed (E136).
- **A wrong commit message.** `464b222430` blames a one-second wait. The real cause, an environment override that the
  factory's identity check refuses, is in `370fedf7a2` and on #3289.

Fallbacks: the backend fallback of L4 was not needed, because TSRS stayed qualified (E112) and qualified again on the
cohort of decision 6.21 (E139). The Ultracite patch stays until an upstream release passes VR-1, and each Ultracite
update re-keys it (L1). Upstream reports: oxc-project/tsrs#1359, closed on 11 December 2026 by oxc-project/tsrs#1370,
and a comment on oxc-project/oxc#30960, closed the same day by oxc-project/oxc#31178; oxc-project/oxc#30961 was closed
without being merged (decision 6.19; E139). TSRS 7.1.0 and Oxlint 1.98.0 hold both fixes. Rollback follows design
section 9; the rollback to the earlier cohort was rehearsed on 19 December 2026 (L8, E139).

Manual steps: install in each new checkout with Bun 1.5.0 (with `--backend=copyfile` on the owner's Windows PC, E133;
after a Bun upgrade delete the Vite caches, section 3); trust the Codex hook; select the editor's TypeScript version;
typecheck and run the affected tests after `bun run fix`; after a migration that changes a table or function, run
`bun run db:types` (it needs Docker) and commit the regenerated file; `bun run db:types --check` shows whether the
committed file is stale. A cohort upgrade is its own change: the four tools together, E91's reproducers, VR-1 to VR-5
and VR-8 on Windows and Ubuntu, and L8's rollback rehearsal, as decision 6.21 did on Ubuntu (E139). The OSS scanner's image
(`.oss-scanner/Dockerfile`) has not been rechecked since #3319 moved its runtime to Bun 1.5.0 and #3320 changed the
lockfile. `.oss-scanner/README.md` asks for a recheck after either; it needs a Docker build, which the shared machine
does not run, so the check is the owner's (E139). The
factory VM keeps Bun 1.4.3 until its operator moves it (section 4). Security updates are by hand, as there is
no `.github/dependabot.yml` (the owner's decision). AL-2728 ran no production release. Release 12, the release of
AL-2671, shipped on 17 December from `093a576c44`, a develop commit that holds 41 of this change's first-parent merges
into develop (merges whose subject names AL-2728), the last of them #3287: the formatter cutover (#3220), the linter
cutover (#3225), the native compiler and the `rpcArgs` helper of R1b H1 (127 call lines) are in it. #3289, #3290, #3293,
#3297, #3302 and #3308 are not, and neither are #3310, #3311 and #3313, merged on 18 December, nor #3318, #3319,
#3320 and this pull request, merged on 19 December; they reach production with the next release, which also moves the
Vercel installs to Bun 1.5.0 (#3319). Asked whether a complete cutover includes a production release, the owner wrote
"You decide." The coordinator decided that it does not: design section 1 asks for no release, section 5's cutover ends on
develop, and a release is the release owner's, through the usual path (E139). Production was last read from GitHub at
07:10Z on 19 December 2026 and was still `093a576c44`.

Cleanup: GitHub lists no branch of #3302, #3308, #3310, #3311 or #3313 (read at 16:03Z on 18 December 2026), nor of
#3318, #3319 or #3320 (read at 07:10Z on 19 December 2026). Owed after this documentation pull request merges: its branch. `test/AL-2728-rpc-args-native-compiler` exists only on the
coordinator's machine; its head `6ef69c3454` is in develop through #3313. On the coordinator's machine, the eleven local
branches that never merged and the two worktrees with staged files were compared with develop one by one on 17 December.
Ten branches and both worktrees held rehearsals or earlier copies of work that is in develop. The eleven branch heads
were saved to a Git bundle and the two worktrees' staged files to patch files, outside the repository, and the ten
branches and both worktrees were removed. One branch is kept, `chore/AL-2728-support-smoke` (one commit, never pushed):
#3306 asks its owner to decide (section 4).

## 7. Council and reviews (design section 12)

- **The council** (18 and 19 November 2026, `council-record.md`): round 1 investigated the research handoff, and
  rounds 2 to 10 scored plans v1 to v9. Claude Opus 5.5 at xhigh and GPT 6.2 Astra at max reviewed every round. The
  third seat was Gemini 4 Carbon at high, its highest effort, in rounds 1 to 7, and Gemini 4 Neon at xhigh in rounds 8
  to 10, the owner's choice of model. Substitutions: in rounds 2 and 9 a Claude subscription hit its weekly limit
  before writing, and a fresh reviewer on another subscription reviewed the same frozen plan; the round 10 Codex
  review ran again after the coordinator's limit. Where a provider did not report the model and effort it ran, the
  selection is all that is known. The pass rule (a mean of 24 scores of at least 9.2 and no hard gate) was never met.
  Means of rounds 2 to 10: 8.01, 8.69, 8.44, 8.59, 8.77, 8.66, 8.52, 8.55, 8.63. Round 10: Claude 8.71, Gemini 8.55,
  Codex 8.63, with 0, 4 and 3 hard gates. The owner made round 10 the last and ratified v10, unscored, on 19 November.
- **The simplification** (E79, `council-record.md` section 10): GPT 6.2 Astra (lean plan, then arbiter), Claude Opus
  5.5 (inventory, then skeptic) and Gemini 4 Neon (end state), all at xhigh; Claude Fable 5.2 wrote v11, unscored.
- **Implementation reviews:** design L13 required builder and reviewer from different model families. `tasks.md` names
  the reviewing model beside #3229, #3231, #3233, #3235, #3236 and #3238, beside #3310 (task 7.1) and #3290 and #3302
  (task 7.2), and for the final review of #3289 (task 8.4). Beside #3220, #3225 and #3227 it records a different-family
  review without naming the model, and beside its other pull requests it names no reviewer. The bullets below name the
  reviewers of #3289, #3302, #3308, #3310, #3311, #3313, #3318, #3319 and #3320. The amendment of 17 December covers #3294 and #3302 only
  (section 6). Under decision D8 (17 December) the wait in L13 binds product code as L6 defines it, and the tooling fix
  pull request #3308 takes the review class `docs/ai/rules/general.md` gives it. On 18 December 2026 the owner wrote:
  "Don't worry about using the exact model seats anymore. just get it done. Just use whatever models are available with
  Claude code." The owner so lifted L13's family condition and the other-provider half of section 1 item 9 for the rest
  of this change (design, amendments of 18 December 2026). They were lifted, not met: Claude Opus 5.5 built PR #3310,
  repair sets 4 and 5 of PR #3311 and PR #3313, and on 18 December Claude Fable 5.2, Claude Opus 5.5 and Claude Sonnet
  5.5 read, with CodeRabbit, whose models the record does not show (E136). On #3310, #3311 and #3313 the Codex code
  review and the Codex security review did not review, for their usage limits, and the Claude code review was skipped
  for lack of usage; no usage was bought. CodeRabbit reviewed #3311 and #3313 and commented on #3310 (E136).
- **Decisions D1 to D12** (17 and 18 December 2026) were made under the owner's standing instruction that the
  coordinator recommends and a fresh agent makes the final decision (`pause-handoff.md` section 6). Each was ruled by a
  delegated decision agent, a Claude model, not by the owner: D1 to D7, D10 and D11 by Claude Fable 5.2; D8, D9 and D12
  by Claude Opus 5.5. None is a different-family review or the owner's review of code. Of the decisions numbered in
  `pause-handoff.md` section 6, the owner took 6.13 and 6.16 to 6.19 on 10 December 2026; on 18 December 2026 the owner
  gave the instruction quoted above, and on 19 December 2026 took decision 6.21 and waived the three VR-10 cells (E139).
- **The task 7.2 closure** (#3302, E131) was built by Claude Opus 5.5, reviewed by Claude Opus 5.5 in a fresh context
  and read adversarially by Claude Fable 5.2. Each found one important gap in the tests; one fix round closed both,
  and Claude Fable 5.2 confirmed it with nothing blocking or important left. CodeRabbit raised one trivial point on
  the first head, declined with its reason (#3303), and nothing on the second. No reviewer outside the Claude family
  has read it.
- **The final review** used Claude models only, because the other providers had no usage left. Claude Opus 5.5, at
  xhigh and high, read #3289's product diff in slices and swept it for injectable security checks and blinded guards;
  Claude Fable 5.2 verifiers checked each finding. Nothing was blocking. Confirmed and fixed in #3294 (E129): a
  refund-proof guard that read only exported initializers in files named `route.ts`, Web Studio endpoints whose
  tenant-scoping ports had lost test coverage, and an auth-read guard that missed `readAuth()`, with three minor ones.
  The close-out's own review found three important documentation and test points, fixed in #3293. On GitHub,
  CodeRabbit skipped #3289 (725 files, over its limit of 100), found one point on #3290, fixed in `619ce05d40`, raised
  one trivial point on #3294, declined with its reason (E129), and raised nothing on #3295. The Claude and Codex
  GitHub reviews did not run. This review does not meet section 1 item 9 (section 2).
- **The Claude half of the independent final review** (E134, 17 December): five Claude reviewers and a branch inventory
  read `4a373bbfc4`, the final revision of that day, and the coordinator ran the experiments they listed. R1b H1 was
  rated blocking and confirmed (decision D9); A1 was refuted (decision D8); the other findings were fixed in #3308,
  corrected in this record or named in #3309. This review is one provider and does not meet section 1 item 9. Since the
  owner's lift of 18 December it is one of the two parts of item 9's review. Its important finding R3 C1, eight type
  tests that compiled their fixtures only on the classic compiler, is fixed since #3318 by decision D12's measure
  (section 2, row 9; E138; #3309 item 11).
- **The fix round** (#3308, E134): tooling and tests only, under decision D8; merged on 17 December as `9fefef5d2e`
  (E135). Claude Opus 5.5 built it in three lanes; Claude Fable 5.2 and a fresh Claude Opus 5.5 session read its first
  head, a fresh Claude Opus 5.5 session confirmed the fix round on the head that merged, and CodeRabbit reviewed both
  heads. The mock gate's PR #3311, tooling and tests only under D8, carries the gate that one revert commit took out of
  #3308 (item 1 of #3309; D9). Claude Opus 5.5 built it; fresh Claude Fable 5.2 and Claude Opus 5.5 sessions read its
  rounds, CodeRabbit reviewed each head, and it merged on 18 December as `03ac4af2cc` (E136).
- **PR #3310** (the repair of R1b H1; E136): built by Claude Opus 5.5 and read before the merge by Claude Sonnet 5.5 and
  Claude Opus 5.5 sessions that were not shown the earlier reviews (a Claude Fable 5.2 part was cut off by a usage
  limit): 0 blocking, 0 important, 2 minor. Merged on 18 December as `04cf97d191`.
- **The fresh final review** (18 December; E136): three fresh Claude Opus 5.5 readers at xhigh, not shown the earlier
  reports, read develop `04cf97d191`, and the coordinator, Claude Fable 5.2, checked each finding above minor: 0
  blocking, 4 important, 4 minor. #3311 and #3313 are not in that revision. #3311's diff had fresh reads at `e1e42a93bb`
  and, of its last repair set alone, at its merging head `b2482d7b54`; #3313's are in the next bullet (E136).
- **PR #3313** (merged as `0f19749c3b`, E136, E137): A1, A2, A3 and C1 of that review, tooling and tests only. Built by
  Claude Opus 5.5. A fresh Claude Opus 5.5 session read both lanes and found one blocking defect, repaired before the
  pull request opened; Claude Fable 5.2 read each round's diff and ran a test in a fresh normal clone and the probes. A
  second fresh Claude Opus 5.5 session read the repair and the two merges: 0 blocking, 1 important, a false sentence in
  the pull request's body, corrected, and 3 minor. CodeRabbit rated the merge risk minimal.
- **PR #3318** (item 9's last finding; E138): tooling and tests only, built by Claude Opus 5.5 in two lanes on 18
  December. The coordinator, Claude Fable 5.2, read the whole diff and ran the checks its body lists; CodeRabbit
  reviewed it. At about 18:10Z on 18 December 2026 the owner wrote to the coordinator: "I told you don't worry about
  doing the different seat thing. JUST DO IT. GET IT DONE." So no separate reviewer read #3318, #3319 or #3320: the
  coordinator read each diff and ran focused checks, then CI and CodeRabbit ran. The review conditions were lifted, not
  met. Merged on 19 December 2026 as `8f45f9dcfc`.
- **PR #3319** (Bun 1.5.0; E139): built by a Claude Opus 5.5 sub-agent of the coordinator; the coordinator read the
  diff. CodeRabbit raised one point, the OSS scanner's rebuilt-image check, left to the owner (section 6). Merged on 19
  December 2026 as `87e57b6606`.
- **PR #3320** (decision 6.21; E139): built by the coordinator, Claude Fable 5.2 until about 03:28Z and Claude Opus 5.5
  from 04:55Z, which read its diff. CodeRabbit rated its merge risk Moderate and its security architecture risk Low, and
  raised one trivial architecture point: Turbo's `build` cache does not track the launcher. The coordinator declined
  it, because the nine package builds that run the launcher run exactly their `typecheck` command, and the `typecheck`
  key does track it. With a line added to the launcher, a Turbo dry run re-keyed `//#typecheck:programs`
  (`c90f0faf72cd755f` to `8ef86368b4725ab8`) and `@asym/env#typecheck` (`a6a0e5f0f33bb667` to `ea84b89fd702ff07`) and
  left `@asym/env#build` at `2f067a5b0e24a00c`, so a launcher change runs every type check again even where a package
  build comes from the cache. CodeRabbit's review of the head that merged, `8771b53409`, was rate-limited. On the head
  before it, `426c4634cb`, it raised three minor points, which the coordinator answered and resolved before the merge.
  The rollback of design L8, which the implementation guide follows, still went to 7.0.2 without TSRS: amended here
  (L8). The roles setting of `jsx-a11y/no-noninteractive-tabindex` applies to every source file, not only to the React
  scope: declined, because design 4.2 keeps every written adaptation in one block (`quality-policy-reasons.test.ts`)
  and every `.tsx` or `.jsx` file outside `apps/`, `packages/` and `tests/` is ignored; CodeRabbit withdrew it. The
  pattern that finds a compiler run directly missed `npx --no-install tsc` and `./node_modules/.bin/tsc`: this pull
  request fixes it, with a test for each form, and no script used either. The second OpenSpec Verify found two more
  forms, a runner flag with a separate value and an environment assignment before the compiler; this pull request
  refuses them too (E139). Merged on 19 December 2026 as `bf93351cd5`.

## 8. The research handoff

Its recommendations went as design section 10 lists. Kept and built: Ultracite with Oxlint and Oxfmt, the anti-slop
rules, TSRS, the TypeScript 7 compiler beside the classic API (7.1.0-beta, and 7.1.2 since decision 6.21), the two-rule Query bridge, Playwright through the JS
plugin, two formatter profiles and partial staging preserved. Changed and built: one root config with typed flags per
run, TSRS in reference mode, Prettier's style under Oxfmt with import and Tailwind sorting off, general ESLint retired
with the shadcn bridge kept, staged enablement with no baseline file, `lint-staged` kept, and the existing edit hook
adapted. Rejected, and still absent: any suppression baseline (design L3 and L5; the launcher refuses
`oxlint-suppressions.json`), a fixer in the staged hook (L11), nested configs (L2), co-installed tsgolint (L1, L4),
`ultracite fix --hook` (L11 keeps one edit hook per harness), and the rest of section 10's list. Deferred: section 4.
Landmines was not adopted wholesale; its ten rules were decided one by one, and none is on (`reasons.landmines`, E111).

The research handoff of 18 November 2026 still matches the digest in the design header: on 17 December 2026 its
SHA-256 is `1ba77b0e3d5c129e8697fffb114e5e59470f2b67494ea9f007d1ad7d39b42c20` (154,809 bytes). It was hashed again on 18
December 2026 at about 16:26Z, unchanged (E136). It is not copied into this repository.
