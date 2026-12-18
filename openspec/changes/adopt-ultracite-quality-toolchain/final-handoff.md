# Final handoff: the quality-toolchain migration (AL-2728)

Written on 17 and 18 December 2026 for task CL-1. [`design.md`](design.md) is the plan (v11) and gives the reason for
each decision. [`evidence.md`](evidence.md) records each check with its revision. `tasks.md` names every pull request
with its merge commit. `pause-handoff.md` is kept as history; this file supersedes it. Facts hold at develop
`9fefef5d2ef02422c95b3fc86e7011a460c1d2ea`, the merge commit of #3308, unless a line gives another revision.

**Status: the cutover is integrated and the definition of done is not met.** Open against design section 1: item 9,
the independent final review on a different provider (its first seat 20 to 23 December); R1b H1, a cast helper that
design section 4.5 forbids, whose repair in PR #3310 waits for that review (decision D9); and in item 7, three
VR-10 cells (Cursor native, Cursor under T3, Codex under T3). The review findings not fixed in the fix round are
tracked in #3309. Open tasks: 5.6, 7.1, 7.2, 8.2 and 8.4. Sections 2 and 6 give each with its date and reason.

## 1. What was built, and why

Core lints with Oxlint under the Ultracite policy and its anti-slop rules (all but the `SAFETY:` comment rule, which
decision 6.1 turned off), runs type-aware lint on TSRS, formats with Oxfmt, and compiles with the TypeScript
7.1.0-beta native compiler. Classic TypeScript 6.0.3 serves the compiler API, the parser and the editor. General
ESLint with its configs and plugins, the direct Prettier dependency and every Core caller of Prettier are gone. Three
narrow ESLint bridges remain: the two typed Query rules, the six shadcn rules, and a residual bridge for the six
oracle rules, three JavaScript checks and three React rules that Oxlint cannot run yet (design L10, E111).

Why: one root policy in place of a package of configs; the anti-slop rules, with their crash on an alias patched (E5,
E18, E22); typed lint far cheaper than tsgolint with the same findings (E7, E12; BC-1 found exact parity, 2.05 to 3.98
times faster and 3.6 to 5.8 times less memory, E112); and Prettier's style in about one second instead of seven minutes
(E128). The repository passes the whole policy with no baseline of this change's own, except that, until PR #3310
merges, 125 call lines in 68 product files reach that result through `rpcArgs`, which section 4.5 forbids (R1b H1,
decision D9). Built by D9 Q2 condition 7: the type generator writes SQL NULL into the generated arguments, `rpcArgs`
stays as an identity whose parameter and result are the function's `Args` type itself, overloads included, and
`partialRpcArgs` is removed (section 6). The pending list reached zero, and `f5b88a6007` deleted it with its check and
`lint-counts.json`. Unused disable directives are errors on the typed run.

The pins of design L1, set by hand with the lockfile. `ultracite init` and `ultracite upgrade` are never run on Core.

<!-- prettier-ignore -->
| Package | Pin | Role |
|---|---|---|
| `ultracite` | 8.3.2, with `tooling/quality/patches/ultracite@8.3.2.patch` | presets and anti-slop rules |
| `oxlint` | 1.96.0 | linter |
| `oxfmt` | 0.81.0 | formatter |
| `tsrs` | 7.1.0-beta.tsrs7 | typed-lint backend only |
| `@typescript/native` | `npm:typescript@7.1.0-beta` | root compiler |
| `typescript` in the 14 product workspaces | 7.1.0-beta | workspace compiler |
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
E135), and the mock gate's PR #3311, tooling and tests only under D8, which is open.

## 2. What was demonstrated, what passed, what remains unverified

Against design section 1. Local runs were on Ubuntu unless a line says Windows.

<!-- prettier-ignore -->
| # | Criterion | Result |
|---|---|---|
| 1 | Exact pins; no `oxlint-tsgolint` | Passed: the manifest and lockfile (TC-1, UP-1). Required CI and the full preflight profile run `verify:typescript-toolchain`, which checks the TSRS pin and that tsgolint is absent (L4); the fast profile runs it only when one of its inputs changed (E134) |
| 2 | One lint and one format config everywhere | Passed. `verify:eslint` rejects an ESLint, Prettier or Biome config (E113) and, since #3308, any `.oxlintrc.json`, `.oxlintrc.jsonc`, `.oxfmtrc.json` or `.oxfmtrc.jsonc`, and any `oxlint.config.*` or `oxfmt.config.*` other than the two root files (E134). It skips build and dependency folders, and at the root the agent-skill, vendor and scratch folders. The launcher and the format scripts also pass `--disable-nested-config` |
| 3 | TSRS is the backend that runs (VR-2) | Demonstrated on Windows and Ubuntu at TC-4 (`55bf3cb9d`) and on Windows at UP-1 (`da6acec45`), and compared with tsgolint at BC-1 (E112). The pins have not moved since UP-1. The rerun at completion that L4 asks for, on `9fefef5d2ef02422c95b3fc86e7011a460c1d2ea`: the backend test (50 tests) and the toolchain check passed on Ubuntu and on native Windows; on Windows the install ran with `--backend=copyfile`, for the reason E133 records (E135). At `4a373bbfc4` the Windows install needed `--backend=copyfile`, because this machine's Bun cache had reached the NTFS hard-link limit (E133) |
| 4 | Compiler on 7.1.0-beta (VR-7) | Passed: TS-1 at `6e24bf412` with the rollback rehearsal; hosted controls for the three root programs (E125, E126) |
| 5 | Zero findings; pending list deleted | Passed: typed Oxlint reports nothing on 6,249 files with 729 rules at `d0aa4b3eaf` (E128). Two inherited baselines remain (section 4). At 125 call lines that result is reached through `rpcArgs` (R1b H1, open; section 6) |
| 6 | Seeded failures (VR-3, VR-4, VR-5) | Passed locally at LC-1 (E113) and in the required unit shards on `d0aa4b3eaf` |
| 7 | VR-8, VR-9, VR-6, VR-10 | VR-8 passed (E108 to E110). VR-9 passed on Linux (E108) and Windows (E109). VR-6 passed (E104), and every lint task is uncached. **VR-10 is not met.** Observed as designed: VS Code with the committed settings (E124), Codex native (E127), and Claude Code under T3 and native (E132; the native run was in print mode, not interactive). Observed failing: Codex under T3 delivers no report in linked worktrees (E124, E127). Not observed: Cursor native and Cursor under T3. The Cursor seat returns on 22 December and the Codex seat on 23 December |
| 8 | VR-12 | `lint`, `format:check` and `typecheck` passed on a fresh frozen install of `d0aa4b3eaf`, whose tree is develop `96fbb474dd` (E128). `test:unit`, `test:acceptance` and the eight required checks (`ci-gate`, `e2e-smoke-gate`, `migrate`, `smoke`, `local-supabase`, `local-supabase-auth-mail-a`, `local-supabase-auth-mail-b` and `api-contract`, as develop's branch protection lists them on 17 December; E134) passed in CI on `d0aa4b3eaf`, on `619ce05d40` (the head of #3290) and on `065013c592` (the head of #3297). The full `ci:preflight` was not run locally as one command, on a shared machine; the fast profile ran at every push. On `9fefef5d2ef02422c95b3fc86e7011a460c1d2ea`, the merge commit of #3308, in a fresh worktree with a frozen install and no Turbo cache: `format:check`, `typecheck`, `lint`, `ci:preflight -- --fast` and `db:types --check` exited 0, and the full `ci:preflight` was not run locally as one command. In CI on that commit's push runs, `test:unit`, `test:acceptance` and the job of every required check succeeded. The eight required checks succeeded on #3308's merged head `a350f980ae`, which has the same tree (E135, which also records where each stage of the full profile ran on that commit). The earlier run on `4a373bbfc4` is E133; there the advisory full browser job `test-e2e` failed once at one test, a race in a test helper (#3305), and passed when re-run |
| 9 | Independent final review | **Not met.** The final review of #3289 used Claude Opus 5.5 reviewers and Claude Fable 5.2 verifiers, one provider. CodeRabbit skipped #3289 and is not a fresh briefed reviewer. From 17 December only Claude models were reachable. The least that meets the item: one fresh reviewer on a provider other than Anthropic, at the first seat that returns (Gemini between 20 and 22 December, a model other than Claude in Cursor on 22 December, Codex on 23 December), reviews the final revision with the brief of the #3289 review and the product diffs merged after `96fbb474dd` (#3290, the task 7.2 closure and the seam hardening), with PR #3310, the `rpcArgs` repair, read first, the tooling fix pull request #3308 in it, and the mock gate's PR #3311 joining it under decision D8's terms as tooling of the High class (decisions D8, D9), and its findings are fixed in follow-up pull requests. The Claude half of an independent final review read the final revision on 17 December; it is one provider and does not meet this item (E134) |
| 10 | Unfinished work named | Sections 4 and 6 |

VR-12 was run on `9fefef5d2ef02422c95b3fc86e7011a460c1d2ea`, the develop merge commit of #3308, the last pull request
that changes anything but Markdown and this change's own records (E135). A documentation-only pull request merged after
that commit; it changes no code, and the links of its checks are posted on it. E133 holds the earlier run on
`4a373bbfc4`. When another code pull request of this change merges later, such as the mock gate's PR #3311, PR #3310 or
a fix from the different-family review, both halves of VR-12 (the local run and the CI runs) and VR-2 on Ubuntu and on
Windows are run again on its merge commit, and E135 is marked superseded, as E133 was when #3308 merged (decisions D6,
D8).

## 3. Daily commands and workflow (design L3, L11)

<!-- prettier-ignore -->
| Command | What it does |
|---|---|
| `bun run lint` | The gate, uncached: typed Oxlint over the repository, then `lint:residual`, `lint:query` and `lint:ui`. Set `CORE_LINT_PARALLEL=1` on a shared machine |
| `bun run lint:fast -- <paths>` | Untyped Oxlint on named paths |
| `bun run fix -- <paths>` | Oxlint's safe fixes, then Oxfmt, on named paths; it refuses the root. Run `bun run typecheck` after it |
| `bun run format`, `bun run format:check` | Oxfmt from the root |
| `bun run lint:ui <path> --raw` | The shadcn findings behind the ledger |
| `bun run typecheck` | Workspaces and `typecheck:programs` (root config, `scripts/`, `tooling/`), cached by Turbo |
| `bun run db:types --check` | Replays the migrations into a disposable Postgres and fails when the generated Supabase types are stale. Manual; no gate runs it |
| `git push` | Runs `ci:preflight` in its fast profile; a push to `production` runs the full profile |

- **A new checkout or worktree** needs `bun install --frozen-lockfile` first. Until then it has no Git hooks, because
  the install creates `.husky/_`, so only CI checks: a commit of an unformatted file succeeds with no hook output
  (E134). The edit hook names the missing tool and the files it did not check, says that only CI checks until
  `bun install`, and exits 0.
- **Pre-commit** is read-only. It refuses a staged file with unstaged changes, runs untyped Oxlint on staged JS and
  TS and `oxfmt --check` on every staged file, and writes nothing. Repair with `bun run format <paths>` or
  `bun run fix -- <paths>`, then stage again.
- **Agent edits, native or under T3.** `scripts/agent-hooks/after-edit.mjs` runs after each edit. Oxfmt writes the
  file, and untyped Oxlint findings go back to the model. It applies no lint fix and never blocks. It is registered in
  `.claude/settings.json`, `.codex/hooks.json` and `.cursor/hooks.json`. Codex runs it only after you trust it with
  `/hooks` in that checkout, and a linked worktree can show an empty hook list (E127). When no report arrives, which
  is the case for Codex under T3 today, run `bun run format:check <paths>` and `bun run lint:fast -- <paths>`.
- **Editors.** VS Code and Cursor use the Oxc extension that `.vscode/` recommends. Format on command; nothing runs on
  save. Select the workspace TypeScript version once (the root 6.0.3). Typed lint and the three bridges give no
  editor feedback, so run `bun run lint`.

## 4. Not done here, with owners

<!-- prettier-ignore -->
| Item | Owner | State |
|---|---|---|
| Compiling the central tests | this change's coordinator, #2732 | Not done. Nine lint-context programs held 3,098 tracked files at `bfb1acc173`: `tests/`, and under `tests/unit/` the `apps/admin`, `apps/donor`, `apps/missionary`, `acceptance/issue-2364`, `packages/ui`, `cms`, `packages/api/principal` and `packages/api/projection` groups. Typed lint checks them strictly; no gate compiles them. `program-inventory.json` lists every file |
| The Base UI compliance fixtures | this change's coordinator; #3309 | Not done. About 60 test files under `tests/fixtures/base-ui-compliance/` are compiled by no automatic gate: the 31 in its program only by `bun run test:e2e:base-ui`, which no CI job or preflight stage runs, and 29 in no program, which typed lint reads without type information. `program-inventory.json` lists every file (R3 C2, E134) |
| Six hand-written declaration files | this change's coordinator; #3309 | Not done. `apps/admin/static-images.d.ts`, `packages/api/src/health/release-contract.d.mts`, `packages/auth/policy-pages.d.mts`, `packages/env/src/database-url.d.mts`, `scripts/lib/published-passwords.d.mts` and `tests/fixtures/base-ui-compliance/styles.d.ts` are in programs, but `skipLibCheck: true` skips their bodies, so a declaration naming a missing type passes the typecheck (R3 C4, E134). The setting predates this change |
| The mock and program records | this change's coordinator; #3309 | Dated, not gated. `records/module-mock-inventory.json` and `program-inventory.json` each have a `--check` that no gate runs; both matched the tree at `4a373bbfc4` (E134). Nothing gates a mock of Core's own module yet: the gate is item 1 of #3309, its repair in PR #3311 (section 5). The program coverage unit test counts membership in any program as coverage (R3 C5, R4 G5) |
| The run-time refusal of a namespace spy in the unit setup | the owner #3309 names; #3309 | Not done, and not part of this change's definition of done (D10 Q3): its own pull request, of the High class. A spy on a module namespace reached through another value is read by neither lint nor the module mock gate (probes P4 and P5 pass, `x14`). The follow-up makes `tests/setup/unit-env.ts` refuse such a spy at run time; it is accepted when P4 and P5, as tests, throw at the spy, the unit and oracle suites are green in CI, and the setup file gains no cast and no disable directive (D10 Q3 condition 1) |
| The legacy shadcn repair and the ledger's retirement | `integrate-design-system-lint`, tasks 5.4 to 5.10; #1864 | Not done; enforcement is preserved through `lint:ui`. At `bfb1acc173` the ledger `tooling/eslint-config/suppressions.json` allowed 1,094 findings in 83 files. Raw count: 1,098 in 84 files at LC-1 (E113), 1,094 in 83 files on `4a373bbfc4` (E133; posted on #1864) |
| The comment baseline | `ban-source-comments` | Inherited. At `065013c592`, `comment-baseline.json` allowed 17,727 comments in 2,250 files; `verify:comments` keeps it from growing |
| The factory pack release | the factory | `scripts/archon-factory/pack/**` stays in the ignores of `oxlint.config.mts` and `.prettierignore`, and `scripts/tsconfig.json` excludes it. Its 13 files that tests import are classed lint-context in `program-inventory.json`, but they are neither compiled nor linted (R3 C3, E134; the class is in #3309). Neither cleanup is done here |
| A gate for the generated database types | whoever owns `supabase/` migrations; #3298 | Nothing automatic checks that the generated Supabase types match the migrations; `bun run db:types --check` is manual |
| Import and Tailwind class sorting; `prefer-query-options`; a process-wide network guard for unit tests | #3301; #3300; #3299 | Deferred (design section 10) |
| Other active changes that still name ESLint | their owners | `enforce-jsx-a11y-lint` targets the retired ESLint config and is the owner's to decide (design section 13). The designs of `ban-source-comments` and `adopt-tanstack-oracles` name the retired ESLint base; their requirements agree with what is built. `speed-up-local-gates` was amended to name Oxlint. One clause of its edit-hook scenario, "misordered imports are reported", was replaced by "the hook applies no lint fix, so no import is removed, merged or reordered": import sorting is outside this change (the proposal's non-goals), no Oxlint rule orders imports and the formatter does not sort them. The requirement "The Edit Hook Reports Every Outcome" and its scenario "ESLint exits 2 after printing its results" said the hook reports the results ESLint printed when ESLint exits 2; they now say that when the linter fails or prints no readable results the hook names the files it did not lint and why, and reports none of them as clean (scenario "The linter fails or prints no readable results") |
| Splitting the generated-types compiler fixture by read family | #3303 | Deferred. `supabase-generated-types-compiler.test.ts` is over the 1,000 lines the code-quality review skill names; CodeRabbit raised it on the task 7.2 closure and agreed with the deferral, because each fixture compile builds a new TypeScript program |
| The race in the browser-test helper `documentScope` | the owner of the tenant-address browser tests; #3305 | Not done. On the push of `4a373bbfc4` the advisory job `test-e2e` failed once at `missionary-tenant-address.spec.ts:158`, because the helper read the tenant marker while a streamed second copy existed, and passed when re-run (E133). The job gates production through `e2e-gate`, so the race can fail a release run |
| A hydration wait and a tenant-address match in the browser tests' sign-in setup (`tests/e2e/global-setup.ts`) | the owner of the browser tests; #3306 | Not decided. An unpushed branch of this change held the hardening; develop rewrote that branch's smoke test another way and the sign-in part never landed. No browser test was run to show whether it is needed |
| A mark on the inbound email row when routing fails for good | the Support Hub's owner; #3304 | Not done. When the routing step throws and the retries run out, the Inngest run fails and nothing is written to the inbound email row. That was so before the closure; the closure adds one more way to reach it (E131) |
| Archiving this change | the coordinator, after every box is ticked | Not done, and nothing in the change orders it. Archiving creates the accepted capability `code-quality-toolchain` and needs whole-change Verify evidence (`docs/ai/rules/openspec.md`) |
| Whether the research handoff and assignment join this repository | the owner | Open, not blocking (design section 13) |
| The final-review findings not fixed in the fix round | the owner each item of #3309 names | Open. #3309 lists them in the order of decision D8, and as item 13, in five points, the minor findings of the review of #3308 left as they are, with the reasons its confirmation corrected; A5, the shadcn ledger's growth, is on #1864 (E134) |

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
  the 17 root TypeScript configuration files (`oxlint.config.mts:1015-1023`, `ab3f54cc15`): no `tsconfig.json` covers
  them, so TSRS would check them against a non-strict inferred program, and `tsconfig.root.json` typechecks them. E117
  retired the six `(root)` pending entries this way (743 to 737), without repair. With the override removed, typed lint
  reports 11 findings in six rules in six of the files, measured against that non-strict inferred program, the condition
  the override exists to avoid (E134). #3309 carries letting TSRS check these files against `tsconfig.root.json` and
  then deleting the override.

Each remaining `oxlint-disable` names its rule, an invariant and an AL issue (`verify:eslint`). At `bfb1acc173` product
code held 26 such lines in 15 files. At `4a373bbfc4` the tests held 333 `anti-slop/no-module-mocking` directives, and
the mock inventory counts 333 module mocks, all external boundary, 0 namespace spies and `core-internal` 0 (E134). That
0 is a reading by the inventory and by the gate built on it; neither sees a spy reached through another value (D10). The
gate, `verify:module-mocks`, is not on develop; it waits in PR #3311, item 1 of #3309 (D9). Until it merges, a mock of
Core's own modules with a reasoned directive passes lint and `verify:eslint`, and only review catches it. After it
merges, the limit D10 names stands: a mock or a spy reached through another value is read by neither the gate nor lint
(probes P4 and P5 pass, `x14`); section 4.5 forbids it, review is the control, and #3309 tracks a run-time refusal. A
text search at `9fefef5d2e`, made for D10, found no such form in the tree. Ruled in D10 by a Claude model; not a
different-family review. The record's `--check` is not gated (section 4).

## 6. Blockers, unfinished goals, fallbacks and manual steps

One blocker remains in the code, R1b H1, the first item below. Unfinished:

- **R1b H1 (blocking, confirmed):** until PR #3310 merges, `rpcArgs` and `partialRpcArgs` turn arguments that may be
  null or missing into the generated argument types, unchecked, on 125 lines in 68 product files, on develop and in
  release 12. The repair corrects the `Database` type once (D9) and waits for the 20 to 23 December review. It is built
  by D9 Q2 condition 7, because the mapped type of condition 1 failed condition 8. A transform in the type generator,
  `scripts/db/sql-null-arguments.mts`, called from `scripts/db/generate-types.mjs`, with its rules as data in
  `scripts/db/sql-argument-rules.mts`, writes SQL NULL into the generated arguments, and the generated file is
  regenerated through it. `rpcArgs` stays as an identity whose parameter and result are the function's `Args` type
  itself, overloads included; `partialRpcArgs` and `BigintKeys` are removed; and the tenant guard refuses a short claim
  payload with `TenantGuardError` before any client call. A tenant id (a name ending in `_tenant_id`, `p_tenant` or
  `target_tenant`) keeps its non-null type except in 15 listed `function.argument` pairs: ten where null has a meaning
  and five where it looks unintended. Task 7.1 stays open on it. Five calls pass a null tenant id to SQL functions that
  always refuse it, so they fail closed today: the four Eve admin-memory calls at
  `packages/api/src/eve/admin-memory/control.ts:196,289,373,411` and `set_eve_kill_switch_for_operator` at
  `packages/api/src/eve/governance/control.ts:54`; they are the five unintended entries, and #3307 names them for the
  owner.
- **The final review on another provider** (section 2, item 9). Until it is held, the close-out pull requests that
  carry product code, #3294 and #3302, stand merged under the exception of 17 December to design L13, which
  lapses on 23 December: the different-family review is pending, not waived. #3290's product diff has the same gap:
  which model wrote each of its files is not recorded, and two Claude models read it after the merge (E131). Task 8.4
  stays open on this.
- **WF-7 and WF-2** (tasks 8.2 and 5.6, VR-10). Not observed: Cursor native and Cursor under T3, with the question
  whether Cursor fires one registration per edit, since it also reads the Claude registration (L11); the seat returns
  on 22 December. Observed failing: Codex under T3, whose linked worktrees list no hook; the seat returns on 23
  December. Until then the fallback is the rulebook's: `bun run format:check <paths>` and `bun run lint:fast --
  <paths>`. The Claude Code native run was a print-mode run started by an agent, not an interactive session (E132).
- **Task 7.2** is integrated and not ticked: its different-family review is pending. No per-cast list exists for the
  casts removed before #3290 (E87's 51 and those outside `packages/api/src`); their reads are covered by the generated
  client types, the inventory check and typed lint, not by a test per read. The inventory script follows a cast back
  to its read only along some paths: it does not follow a value returned by a method call on an object or class, a
  value passed through a call such as `structuredClone`, a later assignment, or a port whose `from` or `rpc` is a
  class method or a `vi.fn()`, and it counts assertions only, so a type given by annotation over an `any` row is not
  an entry. The script is unchanged by the closure, and those limits hold in production scope too (E131). Of the 25
  production entries of the older record, nine got a compile case in the closure and sixteen did not. A reading of the
  code, with nothing run, found a test that feeds a wrong-shaped row to the parser for fifteen of the sixteen. The
  last, the gift holds in `packages/api/src/shared/line-based-gifts.ts`, has a compile case only and checks less at
  run time than it did before the casts went: `id` and `reason` are no longer coerced (E131, row T14). In the
  closure's fixture, two of the nine cases prove less than the others (rows R2 and R4), and the adapter's client type
  is a copy, because the adapter does not export it.
- **Accepted from the two reads of #3290's product diff, and not changed** (E131). The missionary portal context now
  turns a malformed stored profile value into null without a log. Two tests in `board-lane-jump.test.tsx` each lost
  one mid-test focus assertion in `65139b83b4`, the repair of a focus flake; each still asserts its named claim.
- **An unreadable routing reply** now fails the Support Hub routing step (`inbound_route_reply_invalid`) instead of
  being reported as routed. No reply the merged SQL returns triggers it. When any routing error runs out of retries,
  the Inngest run fails and nothing is written to the inbound email row (#3304, section 4).
- **Lint is not faster:** 127.8 s against 122.1 s. Typed Oxlint takes 24.9 s, and the bridges most of the rest (E128).
  Memory fell 32% and CPU 44%. Retiring the bridges is what would shorten it.
- **Residuals of the final review.** #3294 left four seams, with reasons (E129): `postedChangesHandler` in
  `packages/api/src/admin/contribution-operations/posted-change-routes.ts` still takes its capability check as a
  parameter, its test grants one capability at a time, which no real role holds, and its production wiring passes
  `requireCapability`; the `recordApproval` option of the document cutover command goes with #2066's deprecated field;
  and the `requestEmailChange` password check and the `processResendWebhook` verifier need large or stack-only test
  rewrites. At `065013c592` a text search finds 30 product files that take the auth reader as a parameter or option
  (42 lines, not read one by one); production passes the real reader. Four minor findings of the last review round are
  accepted and not fixed (E129).
- **Residuals outside this change's scope.** CodeRabbit's finding on #3293, that `packages/env/src/schema.ts` accepts
  an `http:` Supabase URL that is not loopback, was declined there and is not changed. Vulnerable `glob` copies stay
  installed under other packages (E130). The three JavaScript checks Oxlint cannot run are held by the residual bridge
  (E111); no upstream report of that gap is recorded, and none is posted without the owner.
- **A wrong commit message.** `464b222430` blames a one-second wait. The real cause, an environment override that the
  factory's identity check refuses, is in `370fedf7a2` and on #3289.

Fallbacks: the backend fallback of L4 was not needed, because TSRS stayed qualified (E112). The Ultracite patch stays
until an upstream release passes VR-1, and each Ultracite update re-keys it (L1). Upstream reports:
oxc-project/tsrs#1359 and a comment on oxc-project/oxc#30960, fixed by oxc-project/oxc#30961 (decision 6.19).
Rollback follows design section 9.

Manual steps: install in each new checkout; trust the Codex hook; select the editor's TypeScript version; typecheck
after `bun run fix`; run `bun run db:types --check` after a migration that changes a table or function. A cohort upgrade
is its own change: the four tools together, E91's reproducers, and VR-1 to VR-5 and VR-8 on Windows and Ubuntu. Security
updates are by hand, as there is no `.github/dependabot.yml` (the owner's decision). AL-2728 ran no production release.
Release 12, the release of AL-2671, shipped on 17 December from `093a576c44`, a develop commit that holds 42 of this
change's merges, the last of them #3287: the formatter cutover (#3220), the linter cutover (#3225), the native compiler
and the `rpcArgs` helper of R1b H1 (125 call lines) are in it. #3289, #3290, #3293, #3297, #3302 and #3308 are not; they
reach production with the next release.

Cleanup: the branch of #3302 is deleted. Owed after this documentation pull request merges: its branch. On the
coordinator's machine, the eleven local branches that never merged and the two worktrees with staged files were compared
with develop one by one on 17 December. Ten branches and both worktrees held rehearsals or earlier copies of work that
is in develop. The eleven branch heads were saved to a Git bundle and the two worktrees' staged files to patch files,
outside the repository, and the ten branches and both worktrees were removed. One branch is kept,
`chore/AL-2728-support-smoke` (one commit, never pushed): #3306 asks its owner to decide (section 4).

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
- **Implementation reviews:** design L13 requires builder and reviewer from different model families; `tasks.md` names
  each pull request's reviewer. The amendment of 17 December covers #3294 and #3302 only (section 6). Under decision
  D8 (17 December) the wait in L13 binds product code as L6 defines it: the tooling fix pull request #3308
  takes the review class `docs/ai/rules/general.md` gives it and joins the different-family review package, and L13's
  family condition stays unmet until that review. PR #3310 is product code and waits for that review (D9).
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
- **The Claude half of the independent final review** (E134, 17 December): five Claude reviewers and a branch
  inventory read the final revision, and the coordinator ran the experiments they listed. R1b H1 was rated blocking
  and confirmed (decision D9); A1 was refuted (decision D8); the other findings were fixed in #3308, corrected
  in this record or named in #3309. This review is one provider and does not meet section 1 item 9.
- **The fix round** (#3308, E134): tooling and tests only, under decision D8; merged on 17 December as `9fefef5d2e`
  (E135). Claude Opus 5.5 built it in three lanes; Claude Fable 5.2 and a fresh Claude Opus 5.5 session read its first
  head, a fresh Claude Opus 5.5 session confirmed the fix round on the head that merged, and CodeRabbit reviewed both
  heads. Under D8 it joins the different-family review package. The mock gate's PR #3311 (open), tooling and
  tests only under D8, carries the gate that one revert commit took out of #3308 (item 1 of #3309; D9) and joins the
  same package as tooling of the High class.

## 8. The research handoff

Its recommendations went as design section 10 lists. Kept and built: Ultracite with Oxlint and Oxfmt, the anti-slop
rules, TSRS, the 7.1-beta compiler beside the classic API, the two-rule Query bridge, Playwright through the JS
plugin, two formatter profiles and partial staging preserved. Changed and built: one root config with typed flags per
run, TSRS in reference mode, Prettier's style under Oxfmt with import and Tailwind sorting off, general ESLint retired
with the shadcn bridge kept, staged enablement with no baseline file, `lint-staged` kept, and the existing edit hook
adapted. Rejected, and still absent: any suppression baseline (the launcher refuses `oxlint-suppressions.json`), a
fixer in the staged hook, nested configs, co-installed tsgolint, `ultracite fix --hook`, and the rest of section 10's
list. Deferred: section 4. Landmines was not adopted wholesale; its ten rules were decided one by one, and none is on
(`reasons.landmines`, E111).

The research handoff of 18 November 2026 still matches the digest in the design header: on 17 December 2026 its
SHA-256 is `1ba77b0e3d5c129e8697fffb114e5e59470f2b67494ea9f007d1ad7d39b42c20` (154,809 bytes). It is not copied into
this repository.
