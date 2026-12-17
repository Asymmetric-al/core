# Evidence record: Core quality-toolchain migration (E1–E80)

This file joins the evidence notes the coordinator wrote during the council rounds of 2026-11-19: the round-0 snapshot and the addenda that followed. The notes are unedited except that machine-local paths and subscription labels are replaced by placeholders (`SCRATCH`, `<coordinator worktree>`, `<reviewer worktree>`, `<research handoff>`, `<home>`).

Classes: **[X]** executed, **[I]** inspected, **[Inf]** inferred. Facts were taken at Core `develop` `e6a5ce81a4505f134c4266c3e076bfaf744ba540` unless an entry says otherwise.

`SCRATCH` is the coordinator's temporary qualification directory. Its fixtures and raw outputs are not part of the repository. The results quoted here are the record, and each one names the command or fixture that produced it, so that it can be run again.

Later entries sometimes correct earlier ones (for example E26 corrects the sizing in E25, and E70 updates E69). Plan v10 cites the entry that holds.

## Index

<!-- prettier-ignore -->
| ID | Subject | Source note |
|---|---|---|
| E1 | Repository snapshot | `evidence-r0.md` |
| E2 | Active OpenSpec changes that interact with this migration | `evidence-r0.md` |
| E3 | Registry state (npm, 2026-11-19) | `evidence-r0.md` |
| E4 | Candidate toolkit (isolated, not in Core) | `evidence-r0.md` |
| E5 | Anti-slop crash: reproduced on the current cohort | `evidence-r0.md` |
| E6 | Anti-slop raw inventory on the current tree | `evidence-r0.md` |
| E7 | TSRS vs tsgolint on `packages/api` (Ultracite core preset, `--type-aware`) | `evidence-r0.md` |
| E8 | Formatter coupling found beyond the handoff's six consumers | `evidence-r0.md` |
| E9 | Read-only boundary probe for council delegates | `evidence-r0.md` |
| E10 | Oxfmt churn against current Prettier output (whole repository) | `evidence-r1-addendum.md` |
| E11 | TypeScript 7.1.0-beta compiler qualification | `evidence-r1-addendum.md` |
| E12 | Typed lint over all `apps` + `packages` (Ultracite core preset) | `evidence-r1-addendum.md` |
| E13 | Query rules: Oxlint JS bridge vs ESLint projectService bridge | `evidence-r1-addendum.md` |
| E14 | Full-scope native inventory (sizing only, not a proposed policy) | `evidence-r1-addendum.md` |
| E15 | Current enforcement gaps and CI shape | `evidence-r1-addendum.md` |
| E16 | Shadcn upstream status and fix guide | `evidence-r1-addendum.md` |
| E17 | Central tests are not compiler-checked today | `evidence-r1-addendum.md` |
| E18 | Anti-slop #60: broader crash class and a qualified patch | `evidence-r1-addendum.md` |
| E19 | One directive satisfies both cast rules | `evidence-r1-addendum.md` |
| E20 | Mock-detection evasions are invisible | `evidence-r1-addendum.md` |
| E21 | Mechanical batch: spacing autofix + Oxfmt reaches a fixed point | `evidence-r1-addendum.md` |
| E22 | The shared alias defect also crashes `no-known-value-widening`; the patch covers it | `evidence-r1-addendum.md` |
| E23 | Query ESLint bridge cost: one root process OOMs; per-workspace works | `evidence-r1-addendum.md` |
| E24 | Oxlint native suppression pruning is subset-safe | `evidence-r1-addendum.md` |
| E25 | Candidate policy v1 residual (qualification sizing) | `evidence-r1-addendum.md` |
| E26 | Corrected candidate sizing (config at repo root) | `evidence-r2-addendum.md` |
| E27 | Mechanical batches | `evidence-r2-addendum.md` |
| E28 | TSRS discovers only directory-rooted `tsconfig.json`; without it tests run non-strict | `evidence-r2-addendum.md` |
| E29 | Backend identity chain without the headless protocol | `evidence-r2-addendum.md` |
| E30 | Query bridge from a workspace cwd with an absolute config path | `evidence-r2-addendum.md` |
| E31 | `RAYON_NUM_THREADS` caps the TSRS backend | `evidence-r2-addendum.md` |
| E32 | Single-writer formatter handoff commits cleanly through the real hook | `evidence-r2-addendum.md` |
| E33 | Ultracite hook honors a fix-allowlist config via passthrough | `evidence-r3-addendum.md` |
| E34 | Mixed-owner central tests | `evidence-r3-addendum.md` |
| E35 | Oxlint native suppressions: stale and growth both fail; subset prune is safe | `evidence-r3-addendum.md` |
| E36 | Rule metadata is machine-readable | `evidence-r3-addendum.md` |
| E37 | A narrow fix policy run at the ledger's cwd wipes the file's ledger entry; a private cwd does not | `evidence-r4-addendum.md` |
| E38 | Core's type-import style | `evidence-r4-addendum.md` |
| E39 | Root devDependency at the owner's exact version keeps runtime identity and real types | `evidence-r4-addendum.md` |
| E40 | Central-test ownership by transitive `@/` closure | `evidence-r5-addendum.md` |
| E41 | Owner-resolved declaration paths give real types and one identity, with no manifest change | `evidence-r5-addendum.md` |
| E42 | A report-only Oxlint check never writes the ledger | `evidence-r5-addendum.md` |
| E43 | Repository facts used by plan v4 | `evidence-r5-addendum.md` |
| E44 | `.mts` configs and modules load; explicit `sortImports:false` holds | `evidence-r5-addendum.md` |
| E45 | Non-`@/` alias needs: `@payload-config` reaches seven tests, six in `tests/unit/cms` | `evidence-r6-addendum.md` |
| E46 | Strict-build wrapper and UI lint facts | `evidence-r6-addendum.md` |
| E47 | Root-located entry config from a private cwd: overrides and ignores apply; `extends` does not carry ignores; env-selected policy fails closed | `evidence-r6-addendum.md` |
| E48 | React Doctor ledger is ungated and already stale on develop; acceptance pins have an amendment convention | `evidence-r6-addendum.md` |
| E49 | One hook command string works in PowerShell and Git Bash from a subdirectory | `evidence-r6-addendum.md` |
| E50 | Mock transport facts: Vitest unstub semantics and the stripe-node loopback recipe [X] | `evidence-r7-addendum.md` |
| E51 | Env-validation skip defeats a schema-only guard [I] | `evidence-r8-addendum.md` |
| E52 | tsconfig `include` has no brace expansion [X] | `evidence-r8-addendum.md` |
| E53 | A bare PowerShell `if` wrapper loses the hook's exit 2 [X] | `evidence-r8-addendum.md` |
| E54 | Oxlint 1.94 targeted prune also drops entries of deleted, unnamed paths [X] | `evidence-r8-addendum.md` |
| E55 | Next generated validator is outside the product app programs [I] | `evidence-r8-addendum.md` |
| E56 | Existing disable directives at base [X] | `evidence-r8-addendum.md` |
| E57 | Git blob-id pins and stub inventory (round-8 checks) [X/I] | `evidence-r8-addendum.md` |
| E58 | `next typegen` qualification on all four apps, TS 7.1-beta [X] | `evidence-r9-addendum.md` |
| E59 | A shell-agnostic Node hook launcher [X] | `evidence-r9-addendum.md` |
| E60 | The incumbent ESLint shadcn ledger [I] | `evidence-r9-addendum.md` |
| E61 | One non-discoverable UI-bridge config reproduces the incumbent ledger exactly [X] | `evidence-r9-addendum.md` |
| E62 | Directive ownership between the two engines [X] | `evidence-r9-addendum.md` |
| E63 | The UI bridge needs no retired plugin after CT-0a's conversion [X] | `evidence-r9-addendum.md` |
| E64 | Oxlint carries the checkout's `refs` protection natively [X] | `evidence-r10-addendum.md` |
| E65 | ESLint 10.13.0 suppression ledger: subset prune, deleted files, renames [X] | `evidence-r10-addendum.md` |
| E66 | A process-wide network guard reaches every Node and Bun descendant without a spawn helper [X] | `evidence-r10-addendum.md` |
| E67 | `vitest list --json` on the base tree [X/I] | `evidence-r10-addendum.md` |
| E68 | Repository facts checked for round 10 [I] | `evidence-r10-addendum.md` |
| E69 | Owner-directed quality work in flight on 2026-11-19 [I] | `evidence-r10-addendum.md` |
| E70 | Quality pull requests opened on 2026-11-19, after E69 [I] | `evidence-r11-addendum.md` |
| E71 | One wrapper on `net.Socket.prototype.connect` sees every Node client path [X] | `evidence-r11-addendum.md` |
| E72 | Oxlint 1.94.0 writes and silently honors `oxlint-suppressions.json` [X] | `evidence-r11-addendum.md` |
| E73 | Prettier and Oxfmt on this change's own documents [X] | `evidence-r11-addendum.md` |
| E74 | Formatting the staged bytes closes the staging race [X] | `evidence-r11-addendum.md` |
| E75 | The guard reaches a child whose environment was replaced [X] | `evidence-r11-addendum.md` |
| E76 | Port-qualified `NO_PROXY` entries: Bun honors them, curl and git do not [X] | `evidence-r11-addendum.md` |
| E77 | Batch A1 staffing: delegated tool drafts, by an arbiter's ruling [I] | added in batch A1 |
| E78 | Ultracite 8.3.1 ships the same anti-slop plugin; each rule crashes on its own [X] | added during implementation |
| E79 | The simplification review, the skeptic's measurements and the scope ruling [X/I] | added during implementation |
| E80 | `vitest list` on Linux, before and after the two repairs [X] | added during implementation |

---

# Part: Coordinator evidence, round 0 (2026-11-19), for independent checking (`evidence-r0.md`)

Every item below was executed or inspected by the coordinator on this machine
(Windows 11, Bun 1.4.3, Node 24.22.1 — note root `engines` now requires
`>=24.22.3`). Treat them as leads you may verify, not conclusions to adopt.
Reproduction inputs live under `SCRATCH`.

## E1. Repository snapshot

- Coordinator worktree: `<coordinator worktree>`,
  branch `t3/ultracite-tsrs-ts-migration`, HEAD `e6a5ce81a4505f134c4266c3e076bfaf744ba540`
  (= `origin/develop` tip at 2026-11-18 22:37 +0700). Clean tree. A baseline
  `bun install --frozen-lockfile` completed there (1,941 packages, 81 s), so its
  `node_modules` are readable. Your own isolated worktree is created from the
  same commit but has no `node_modules`; read installed packages from the
  coordinator worktree path above instead. Do not install anything.
- The handoff's inspected revision `2e0c64593f1f…` is an ancestor, 132 commits
  older. Tooling-relevant changes since then are small: Node pin 24.22.1→24.22.3
  (root `engines`, CI), `.prettierignore` dropped `vendor/payload-upstream`,
  new package exports in `packages/{api,auth,env,ui}`; `tooling/eslint-config`,
  root `eslint.config.mjs`, `turbo.json`, `.husky/*`, TypeScript pins unchanged.
- 16 product workspaces pin `"typescript": "7.0.2"`; root has
  `"@typescript/native": "npm:typescript@7.0.2"` and `"typescript": "6.0.3"`;
  `tooling/eslint-config` declares `"typescript": "*"`.
- Lint today: root `eslint.config.mjs` + 16 workspace `eslint.config.mjs`;
  apps/ui/missionary use `node ../../tooling/eslint-config/lint.mjs`, other
  packages `eslint .`; `lint-staged` runs `tooling/eslint-config/lint.mjs --fix`
  then `prettier --ignore-unknown --write` with
  `--concurrent false --no-stash --no-hide-partially-staged`; pre-commit also
  runs `bun run verify:shadscan -- --staged`.
- `.claude/settings.json` (118 bytes), `.codex/config.toml`, `.cursor/mcp.json`
  exist; no `.codex/hooks.json` or `.cursor/hooks.json`.
- `docs/ai/rules/code-quality.md` does not exist (rulebooks: agent-skill-routing,
  async-qa-foreman, backend, frontend, general, openspec-guardian, openspec,
  review-bots, shadcn-studio-mcp, testing, typescript-future-proofing).

## E2. Active OpenSpec changes that interact with this migration

- `integrate-design-system-lint`: tasks 5.1–5.3 done; 5.4–5.10 (admin, donor,
  missionary, shared UI/library debt repair; warnings; guidance; independent
  audit) still open.
- `make-shadscan-advisory` (proposal, ratification task 1.1 unchecked): would
  stop Shadscan blocking pre-commit/push/CI and drop its hash ledger. Its design
  lists "Moving lint to Oxlint" as a non-goal of that change.
- `make-react-doctor-advisory` (proposal, ratification 1.1 unchecked): would
  delete `docs/qa/react-doctor/exceptions.json` and the strict check.
- Until ratified, `tooling/shadscan/findings.json` (hash-bound proofs,
  pre-commit enforced) and `docs/qa/react-doctor/exceptions.json` (whole-file
  hashes) remain live; broad formatting or dependency changes stale them.
- `complete-repository-modernization` task 3.2 (done) qualified TypeScript 7
  product builds plus the maintained JS compiler API boundary.

## E3. Registry state (npm, 2026-11-19)

ultracite latest 8.3.0 (published 2026-11-18); oxlint 1.94.0 (11-16); oxfmt
0.79.0; oxlint-tsgolint 7.0.2007; tsrs: newest `7.1.0-beta.tsrs2` (11-16), but
the `latest` dist-tag still points at `0.25.0-ts7.1.0-beta` and there is no
`next` tag; typescript: latest 7.0.2, beta 7.1.0-beta, next
7.1.0-dev.20261118.1; @typescript/native-preview latest 7.0.0-dev.20260707.2;
@typescript-eslint/parser latest 8.73.0 with peer `typescript >=4.8.4 <6.1.0`;
@tanstack/eslint-plugin-query 5.108.0; eslint-plugin-playwright 2.12.2;
@shadcn/lint latest 0.2.5 (Core pins 0.2.3 + patch); eslint latest 10.15.0
(Core 10.13.0).

## E4. Candidate toolkit (isolated, not in Core)

`SCRATCH\qual\tools` has exact installs: ultracite 8.3.0, oxlint 1.94.0,
oxfmt 0.79.0, tsrs 7.1.0-beta.tsrs2, oxlint-tsgolint 7.0.2007,
@tanstack/eslint-plugin-query 5.108.0, eslint-plugin-playwright 2.12.2
(Windows native binaries present). `tsrs --version` →
`Version 7.1.0-beta (tsrs 7.1.0-beta.tsrs2, microsoft/TypeScript@3e9236361fa9)`.
`tsrs-lint` is a Node launcher that runs `tsrs --lint`.
TSRS README (installed copy): CLI default follows the pinned compiler's checker
settings (four checkers, Go file assignment/history); `--fast`/`TSRS_FAST=1`
enables the fast preset; its lint example sets `TSRS_FAST=1` explicitly;
`--type-check` checks only files Oxlint lints, "so keep a separate
`tsrs --noEmit` run". The Oxc blog says fast mode is "enabled by default" —
these two statements need reconciling against observed behavior.

## E5. Anti-slop crash: reproduced on the current cohort

Fixture `SCRATCH\qual\tools\fx\crash\nested.ts` (the handoff's
`Box<T>`/`ReadonlyBox<T>` example). All 18 rules: exit 1, `Error running JS
plugin … RangeError: Maximum call stack size exceeded` via
`unsafeDirectValue` (plugin.mjs ~lines 764–770). Dictionary rule off: exit 0.
Bundled `plugin.mjs` SHA-256 `9bfb19ea9e86908fdf930103d3f1ee0825e0e0eabdf016ac54bc96ab871884c4`
(identical to the handoff). Upstream dmmulroy/anti-slop#60 is open; no
anti-slop commits since 2026-10-14. Coordinator's reading of the cause:
`aliasSubstitution` binds `Box`'s `T` to `Readonly<T>` in a map that also holds
the caller's `T`, so the inner `T` resolves to itself; `isUnappliedReferenceTo`
only catches a direct `T → T` reference. A correct fix keeps each substitution
paired with its defining scope (as `dictionaryValueTypes` already does); a bare
cycle cut would create false negatives such as `Box<Readonly<T>>` with
`T = unknown`.

## E6. Anti-slop raw inventory on the current tree

Config: only the Ultracite anti-slop preset, `categories.correctness: off`,
targets `apps packages scripts tests tooling`, `.gitignore` respected, no
fixture/generated exclusions. 4,358 files linted in 7.3 s; 54,065 findings in
3,233 files; 42,963 are `require-readable-spacing` (autofix). Non-spacing
(test / product): safety-comment 2,971/1,328; no-runtime-typeof 320/1,238;
no-unsafe-dictionary-type 884/509; no-module-mocking 1,273/0;
no-unknown-parameters 559/438; no-known-value-widening 337/279;
no-chained-type-assertions 239/85; no-unknown-returns 143/74;
no-conditional-empty-object-spread 39/143; no-shape-in-symbol-names 49/69;
no-array-filter-map 33/45; no-object-parameters 15/4; no-reflect-get 17/0;
no-reflect-apply 11/0; the other three 0. Total ≈ 6,890 test + 4,212 product.
By area (non-spacing): tests 6,575; packages/api 1,646; apps/admin 842;
scripts 510; packages/ui 502; apps/factory-console 256; packages/database 181;
others < 100 each. "test" = path under tests/, **tests**, e2e, fixtures, or
`*.test|spec.*`.

## E7. TSRS vs tsgolint on `packages/api` (Ultracite core preset, `--type-aware`)

Backend forced with `OXLINT_TSGOLINT_PATH` (tsgolint.exe or tsrs-lint.exe);
the process list during each run confirms which backend executed
(`tsgolint.exe` vs `tsrs.exe`). 524 files, 475 rules.

- Diagnostics: 7,265 each. Rule/file/line/column/severity identical. Two
  `typescript(no-unsafe-type-assertion)` messages differ only in type-printing
  truncation (TS 7.0 vs 7.1 printer).
- TSRS reference (`TSRS_FAST=0`) vs fast (`TSRS_FAST=1`): identical; repeated
  fast runs identical.
- Wall / backend peak working set (two alternating runs each, light meter
  `SCRATCH\qual\scripts\measure.ps1`): tsgolint 5.9–8.6 s / ~1.22–1.25 GB;
  TSRS reference 2.7–3.6 s / ~480 MB; TSRS fast 2.5–2.9 s / ~435–445 MB.
  Untyped Oxlint on the same scope: 0.7 s. (An earlier CIM-polling meter
  inflated wall time to 70–85 s; those numbers were discarded.)
- Not yet done: other projects, root/test/script programs, `--type-check`,
  safe-fix patch comparison, file-order/worker sensitivity, whole-repo runs.

## E8. Formatter coupling found beyond the handoff's six consumers

- Programmatic or CLI Prettier references: the six named scripts plus
  `scripts/lib/openspec-contracts.mjs`, which emits
  `<!-- prettier-ignore-start --> … <!-- prettier-ignore-end -->` ranges into
  generated OpenSpec Markdown.
- 2,344 `prettier-ignore` directive lines in 172 tracked files (112 under docs,
  47 openspec, 4 tests, 2 scripts, plus skill mirrors).
- Tests assert `.prettierignore` contents (e.g.
  `tests/unit/scripts/copy-maplibre-worker-assets.test.ts`).
- Tracked files: 9,090 `.md`, 4,162 `.ts/.tsx`, 725 JS-family, 1,048 JSON,
  495 YAML, 33 CSS.

## E9. Read-only boundary probe for council delegates

Plan-mode probes on Codex (gpt-6.2-astra), Claude Code (claude-opus-5-5) and
Cursor (gemini-4-carbon): each model declined an explicitly requested file
write because plan mode forbids it; no file was created. Codex reported
sandbox `danger-full-access`, approval `granular`, collaboration mode Plan.
So plan mode is an instruction-level boundary honored by all three, not a
harness-enforced denial. Council delegates therefore run in plan mode, in
isolated worktrees, under a strict read-only brief.

---

# Part: Coordinator evidence addendum (executed during round 1) (`evidence-r1-addendum.md`)

All runs in the disposable qualification worktree `SCRATCH\qual-wt`
(detached at e6a5ce81a, own frozen install) with the toolkit in
`SCRATCH\qual\tools`. Windows 11, Bun 1.4.3, Node 24.22.1.

## E10. Oxfmt churn against current Prettier output (whole repository)

`oxfmt --list-different` with `.prettierignore`/`.gitignore` defaults:

| Configuration                                                      | Files that would change |
| ------------------------------------------------------------------ | ----------------------: |
| Prettier-3-default-compatible options, `sortPackageJson` off       |                     228 |
| + `sortPackageJson` (Oxfmt default on)                             |                     233 |
| + Ultracite `sortImports`                                          |                   1,772 |
| `trailingComma: "es5"` (Ultracite) instead of Prettier 3's `"all"` |                   3,358 |
| `proseWrap: "never"` (Ultracite) instead of `"preserve"`           |                   2,734 |
| Ultracite Oxfmt preset as shipped                                  |                   6,112 |

Core has no Prettier config file (Prettier 3.9.10 defaults). Sampled
compatible-mode differences: Markdown lazy continuation lines inside multi-line
inline code gain the list indent or `>` marker (render-equivalent); long union
aliases break into leading-`|` form; Oxfmt formats TOML (`.codex/config.toml`
arrays collapse); `package.json` dependency keys get sorted; CSS
`font-family` lists collapse to one line. Oxfmt 0.79 CLI has
`--stdin-filepath`, `--migrate=prettier`, `--ignore-path` (default:
`.gitignore` and `.prettierignore` in cwd), `--disable-nested-config`.

## E11. TypeScript 7.1.0-beta compiler qualification

- Baseline TS 7.0.2: all 16 product workspaces `tsc --noEmit` exit 0
  (~50 s sequential).
- Bumped root `@typescript/native` to `npm:typescript@7.1.0-beta` and all 16
  pins to `7.1.0-beta`; `bun install` changed 56/54 lockfile lines. Installed:
  native 7.1.0-beta, root classic `typescript` still 6.0.3.
- 15/16 pass. `apps/admin` fails with 5 × TS2883 ("inferred type of X cannot be
  named without a reference to Y … not portable") in
  `features/support-hub/components/detail/composer/extensions/mention-suggestion.ts:16`
  (TipTap `MentionNodeAttrs`/`MentionOptions` via `packages/ui/node_modules`)
  and `features/support-hub/stores/support-store.ts:49` (TanStack DB
  `Collection`/`NonSingleResult`/`QueryCollectionUtils` via
  `packages/database/node_modules`).
- Package surface: both 7.0.2 and 7.1.0-beta ship only `lib/tsc.js`,
  `getExePath`, `version.cjs` (no classic `lib/typescript.js`); 7.1 renames the
  `./unstable/*` exports to `./sync`, `./async`, `./ast`, … No Core source
  imports those subpaths. Next 16.4.5 type-checks TS 7 via the package's
  `lib/tsc.js` CLI path (`dist/lib/typescript/runTypeScriptCli.js`), which
  7.1.0-beta still provides; no app sets `experimental.useTypeScriptCli`.
- `tests/fixtures/base-ui-compliance` compiles with the 7.1 alias (exit 0).
- `scripts/verify/typescript-toolchain.mjs` fails on the 7.1 cohort (exact
  version regex `^\d+\.\d+\.\d+$`; message "Root tsc must resolve to the
  pinned TypeScript 7 native compiler alias").
- Not yet run: Next builds, Payload/importmap/currency generators,
  capability poison fixtures through TS7, editor behavior.

## E12. Typed lint over all `apps` + `packages` (Ultracite core preset)

2,337 files, 475 rules, `OXLINT_TSGOLINT_PATH` bound per run; process list
confirms executed backend.

- tsgolint vs TSRS: 25,352 diagnostics each; rule/file/line/col/severity
  identical; 4 message differences (3 type-print truncation; 1 semantic:
  `packages/eve-runtime/scripts/build.mjs:38` — tsgolint "error typed value",
  TSRS "any value", same rule fires).
- TSRS with `TSRS_FAST` unset, `=0`, `=1` (two runs each) and earlier ref/fast
  runs: all diagnostic-identical.
- Wall / backend peak (single-machine, sequential):
  tsgolint 54.8 s / 2.44 GB; TSRS `=1` 7.9–9.7 s / 1.83–2.03 GB;
  TSRS unset 6.2–6.6 s / ~2.0 GB; TSRS `=0` 6.4–7.4 s / 1.61–1.69 GB.
  Unset matches the fast-mode memory profile, consistent with fast being the
  lint default; `=0` is the lowest-memory, pinned-checker mode.
- Upstream `tools/tsgolint/README.md`: point `OXLINT_TSGOLINT_PATH` at the
  `tsrs-lint` launcher, not `tsrs`; "cross-mode and cross-thread diagnostic
  stability is not guaranteed"; `--type-check` reports only files Oxlint sends,
  omits global diagnostics, checks out-of-tsconfig files in an inferred program,
  and does not replace `tsrs --noEmit`/a full compiler run. `tsrs --help`:
  `--fast` "may differ from pinned TypeScript behavior".

## E13. Query rules: Oxlint JS bridge vs ESLint projectService bridge

Fixture `qual-wt/packages/database/zz-query-fixture` (type-checks clean):
imported `Promise<void>` queryFn, inline void queryFn, imported
`number | undefined` queryFn, custom-hook wrapper rest destructuring, direct
rest destructuring; valid counterparts.

- Oxlint 1.94 + `@tanstack/eslint-plugin-query@5.108.0` as JS plugin, all seven
  recommended rules, `--type-aware` with TSRS: 1/5 negatives (direct rest only).
- ESLint 10.13 + `@typescript-eslint/parser@8.72.0` (`projectService: true`,
  classic TS 6.0.3) with the two rules: 5/5 negatives, valid file clean.

## E14. Full-scope native inventory (sizing only, not a proposed policy)

Ultracite `core`+`react`+`next`+`vitest` presets extended at root, correctness
category off, typed via TSRS (`TSRS_FAST=0`), targets
`apps packages scripts tests tooling`: 27.8 s, 119,986 diagnostics, 4,362
files, 664 rules. By area: tests 65,746; scripts 27,112; packages/api 7,830;
apps/admin 7,040; packages/ui 3,820; apps/factory-console 2,618; others
< 1,100 each. Largest rules: no-unsafe-member-access 11,068 (mostly untyped
`.mjs` scripts), func-style 10,852, curly 7,746, no-unsafe-assignment 6,772,
require-unicode-regexp 6,418, strict-boolean-expressions 5,965,
vitest/prefer-strict-equal 5,656, vitest/require-mock-type-parameters 4,192,
vitest/max-expects 3,731. Full per-rule table:
`SCRATCH\qual\out\full-all.summary.txt` (raw JSON `full-all.json`).
Anti-slop (E6) and Shadcn (1,703 suppressed counts in 108 files, unchanged)
are additional.

## E15. Current enforcement gaps and CI shape

- `bun run lint` = `turbo run lint` (workspace configs only). Boundaries that
  exist only in root `eslint.config.mjs` (route-handler Supabase bans,
  UI-layer `@supabase/*` and admin/server client bans, `@tanstack/react-table`
  boundary) are therefore not enforced by CI lint; `verify:data-boundary`
  covers part of this separately. Root config ignores `scripts/**`; central
  `tests/` is linted by nothing; lint-staged lints only
  `{apps,packages,tooling}/**`.
- Most shared rules are `warn` (import order, unused imports/vars,
  `no-explicit-any`, consistent-type-imports) and the runner sets no
  max-warnings, so warnings never fail.
- CI: PR lint/typecheck are Turbo `--affected` over apps/packages/tooling with
  remote cache; protected pushes run full. `format` job runs
  `bun run format:check`; `lint` job also runs verify:data-boundary,
  verify:cms-public-sole-entry, verify:workspace-contract,
  verify:bun-lock-drift, verify:eslint.
- Module-mocking targets (E6's 1,273): relative internal 517, `@asym/*` 491,
  `next/*` 109, other vendors 99 (sonner 57, pg 17, @payloadcms/ui 16),
  `@supabase/*` 28, `node:*` 22, service SDKs 5. Core memory records that
  `vi.mock` of `packages/*` internals by relative path silently failed in the
  full CI suite because of Bun's symlink realpath.

## E16. Shadcn upstream status and fix guide

- Core's upstream reports shadcn-ui/lint #129, #134, #135, #136, #137 were all
  closed 2026-11-02; @shadcn/lint 0.2.4 and 0.2.5 were released the same day.
  Whether 0.2.5 makes Core's 0.2.3 patch unnecessary is unqualified.
- `docs/ai/skills/moai-library-shadcn/references/design-system-lint-fixes.md`
  exists at HEAD (the handoff's "missing fix guide" is outdated).

## E17. Central tests are not compiler-checked today

- 1,781 central test `.ts/.tsx` files (largest: unit/apps/admin 294,
  unit/packages/api 256, unit/scripts 233, unit/packages/ui 174). Only the
  rich-text-editor subset is in `tests/tsconfig.json`; workspace `typecheck`
  tasks never include `tests/`.
- `@/` alias use: apps/admin 87 imports, apps/donor 32, apps/missionary 8,
  packages/ui 1, others 0; factory-console maps `@/*` to `./src/*`. Vitest
  resolves `@/` per importing workspace (`vitest.per-importer-alias.mts`).
- Probe: a temporary program for `tests/unit/packages/api/**` (+ `setup/**`)
  extending `library-transitional.json`, TS 7.1-beta: 172 errors in 4.1 s
  (TS2532 37, TS18048 33, TS2322 32, TS2345 21, TS2352 9, …). Extrapolated,
  roughly 1,000–1,500 latent errors across central tests.

## E18. Anti-slop #60: broader crash class and a qualified patch

Dictionary-rule-only fixtures (`SCRATCH\qual\tools\fx\crash2`), Ultracite
8.3.0 bundled plugin vs patched copy (`SCRATCH\council\antislop-60.diff`,
62-line unified diff; generator `SCRATCH\qual\scripts\patch-antislop.mjs`):

| Fixture                                                                                                          | 8.3.0                 | patched   |
| ---------------------------------------------------------------------------------------------------------------- | --------------------- | --------- |
| `Box<Readonly<T>>`, `Box<T \| undefined>`, `Box<Partial<T>>`, default `U = Readonly<T>`, two-level chain (valid) | CRASH ×5              | clean ×5  |
| recursive `Json` union (valid)                                                                                   | clean                 | clean     |
| `Box<unknown>`; pass-through `A<T>=Box<T>`; shadowed `Mid<U>=Outer<Readonly<U>>` with unknown                    | report                | report    |
| `ReadonlyBox<unknown>`, `Opt<unknown>`, default-param `D<unknown>`, chain `B<unknown>`                           | CRASH ×4 (fails open) | report ×4 |

Cause: `aliasSubstitution` copied the caller's map (`new Map(base)`) and
evaluated arguments against the merged map, so the callee's `T` captured the
caller's `Readonly<T>`; `isUnappliedReferenceTo` only caught bare `T → T`.
Fix: fresh map per alias; explicit arguments stored as `{type, substitutions:
callerScope}`, defaults as `{type, substitutions: earlierParams}`; the five
lookup sites evaluate entries in their own scope (as the sibling
`aliasSubstitutions` already does). Whole-tree regression: patched plugin
yields the identical 54,065 diagnostics (zero exact-key differences).

## E19. One directive satisfies both cast rules

`// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SAFETY: …`
above `raw as Row` (typed, TSRS, `--report-unused-disable-directives`): zero
findings; the same cast without it gets both
`anti-slop(require-safety-comment-for-type-assertion)` and
`typescript(no-unsafe-type-assertion)`.

## E20. Mock-detection evasions are invisible

In one Vitest file: `const v = vi; v.mock(...)`, `import * as t from
"vitest"; t.vi.mock(...)` and `vi.spyOn(namespaceImport, ...)` produce no
finding; plain `vi.mock(...)` does.

## E21. Mechanical batch: spacing autofix + Oxfmt reaches a fixed point

Disposable worktree, patched anti-slop plugin, `require-readable-spacing` only,
then Oxfmt with Prettier-3-default-compatible options (no package sorting):
spacing `--fix` 3,133 files in 6.0 s (exit 0); after Oxfmt 3,248 files,
+43,955/−496 lines; a second full fix+format pass changed 0 files.
Ledger impact of that batch: 112 of the 145 files referenced by
`tooling/shadscan/findings.json` change (proof hashes go stale; pre-commit
Shadscan enforces them); 0 of 184 files referenced by
`docs/qa/react-doctor/exceptions.json`; 16 of 576 files referenced by
`docs/ai/skill-source-audit.json` (managed upstream skill references such as
`docs/ai/skills/better-*/references/upstream.md`, changed by Oxfmt's Markdown
normalization where Prettier left them alone).
Operational note: `git commit` inside any worktree runs the repository's husky
pre-commit (lint-staged Prettier/ESLint `--fix` + Shadscan), which rewrote
staged files and rejected the commit on "Stale evidence: package.json".

## E22. The shared alias defect also crashes `no-known-value-widening`; the patch covers it

Member G's fixture (`type Id<T> = T; type Wrap<T> = Id<Readonly<T>>;` used in a
generic function) crashes all-18 on 8.3.0 (stack overflow); with the E18 patch
it runs clean (only spacing/safety-comment findings), and the negative
`const bad: Wrap<Record<string, number>> = { a: 1 }` reports
`anti-slop(no-known-value-widening)`. So disabling the dictionary rule alone
is not a valid containment; the patch is required for both rules.

## E23. Query ESLint bridge cost: one root process OOMs; per-workspace works

ESLint 10.13 + parser 8.72 (`projectService: true`, TS 6.0.3) with only the two
Query rules:

- One root process over `apps packages`: exit 134 (V8 abort / OOM) after
  139 s at 4.3 GB peak. Not viable without raising the heap.
- Per workspace: apps/admin 750 files 50 s / 2.4 GB; packages/api 521 files
  24 s / 1.8 GB; packages/ui 321 files 21 s / 1.3 GB. Zero Query-rule findings
  in these three. Inline `eslint-disable` comments naming rules absent from the
  bridge config surface as messages, so the bridge needs `--no-inline-config`.
- For comparison, the full Oxlint typed pass over all scopes (core+react+next+
  vitest presets, TSRS) took 27.8 s, and the anti-slop JS plugin over all
  scopes 7.3 s.

## E24. Oxlint native suppression pruning is subset-safe

Three files each with two suppressed `prefer-const` findings
(`--suppress-all`): `oxlint --fix src/one.ts` fixed one.ts and pruned only its
entry (two.ts/three.ts entries intact); a whole-directory `--fix` pruned all
to `{}`. Unlike Core's recorded ESLint subset-prune trap, a scoped Oxlint fix
does not delete other files' entries.

## E25. Candidate policy v1 residual (qualification sizing)

Config `SCRATCH\qual\tools\fx\policy\candidate.config.mjs` (core + patched
anti-slop at root, React `**/*.{tsx,jsx}`, Next four apps, Vitest unit globs,
Core adaptations listed in the file, typed TSRS `TSRS_FAST=0`): raw 96,517
diagnostics (32 s). Safe `--fix` + Oxfmt iterated to a fixed point in 5 passes
(3,361→1,487→87→10→0 files); 3,469 files changed (+85,907/−25,449).
Residual needing judgment: 32,980 diagnostics in 2,795 files (anti-slop
10,168; native 22,812; tests 19,811; scripts 3,734; product ≈9,400). Real
defect classes surfaced: no-floating-promises 68, no-misused-promises 72,
switch-exhaustiveness-check 49, no-unsafe-finally 6, no-unsafe-optional-
chaining 4, no-dupe-keys 1, no-constant-binary-expression 1. Full table:
`SCRATCH\qual\out\cand-residual.summary.txt`.

---

# Part: Coordinator evidence addendum (executed during round 2) (`evidence-r2-addendum.md`)

Disposable worktree `SCRATCH\qual-wt2` (detached e6a5ce81a, own install), config
at the worktree root so path globs resolve from the repository root.

## E26. Corrected candidate sizing (config at repo root)

Candidate v2 (`qual-wt2\zz-candidate-v2.oxlint.mjs`): v1 plus React preset on
all apps/packages/tests TS/JS (hooks rules reach `.ts`), and off/configured:
`promise-function-async`, `unicorn/prefer-dom-node-dataset`,
`jsx-a11y/prefer-tag-over-role`, `oxc/no-barrel-file`, `react/todo`,
`prefer-nullish-coalescing` `ignorePrimitives` (all), `no-floating-promises`
`ignoreVoid:false`. Raw: 100,839 (69 s, typed TSRS ref). Vitest now in scope
(tests/unit 6,033 + workspace tests); E25's v1 run had placed the config in a
scratch folder, so its root-relative overrides (Vitest, Next) were inert.
Next-plugin and `rules-of-hooks` findings are zero → need positive sentinels.
Composition pitfall observed: root-level adaptations are re-enabled by preset
override blocks (`prefer-tag-over-role` still fired); adaptations must be
applied in the final override layer and verified as effective.

## E27. Mechanical batches

- M1 (spacing autofix + Oxfmt only): 3,248 files; post-M1 residual 57,601
  (anti-slop 10,754; native 46,847).
- M2 trial ("type/syntax-only" autofix allowlist incl. curly,
  switch-case-braces, array-type, consistent-type-definitions,
  numeric-separators-style, no-unnecessary-type-assertion (TSRS 7.1 checker),
  consistent-type-imports inline, prefer-string-replace-all, object-shorthand,
  arrow-body-style, prefer-const, vitest consistent-test-it/padding): 2,218
  files; afterwards `tsc --noEmit` (7.0.2) failed in 7/16 workspaces with 108
  errors: TS6133 63, TS6196 15, TS2344 10 (`type`→`interface` loses implicit
  index signature, e.g. `BeginDonationSagaPayload` vs
  `Record<string, unknown>`), TS2322 10, TS2593 4, TS2589 3 (removed assertion bounded
  instantiation depth), TS2352 3. Anti-slop spacing findings rose (brace
  insertion creates new blocks), so mechanical batches must iterate jointly.
- Conclusion: no autofix rule is safe by category; each needs its own commit
  gated by the upgraded compiler and unit tests, with failing sites reverted
  and handled manually; rules whose fixes break assignability are policy
  decisions.
- Post-M2 (broken) residual for reference: 45,795 (anti-slop 13,217; native
  32,578).

## E28. TSRS discovers only directory-rooted `tsconfig.json`; without it tests run non-strict

`tests/unit/packages/api/document-cutover-verify.test.ts` has 20 TS2532 under a
strict `tsc -p` program. `oxlint --type-aware --type-check` (TSRS, ref):
without a directory config → 0 diagnostics (inferred, non-strict program);
with `tests/unit/packages/api/tsconfig.json` (extends library-transitional,
types node + vitest/globals) → exactly the same 20 TS2532. Directory-rooted
`tsconfig.json` files are required for typed lint of central tests; named
configs (`tsconfig.<x>.json`) are invisible to discovery.

## E29. Backend identity chain without the headless protocol

`node_modules/.bin/tsrs-lint.bunx` (UTF-16LE) targets `tsrs\bin\tsrs-lint`
run by `node`; `node_modules/tsrs/package.json` version `7.1.0-beta.tsrs2`;
platform `tsrs(.exe) --version` → `7.1.0-beta (tsrs 7.1.0-beta.tsrs2,
microsoft/TypeScript@3e9236361fa9)`. On POSIX `.bin/tsrs-lint` is the symlink.
(`tsrs-lint.exe --version` exits 1 — headless protocol; Codex R2.) Process
observation during a run shows `tsrs`/`tsrs-lint` children (E7 meter).

## E30. Query bridge from a workspace cwd with an absolute config path

From `packages/database`, `eslint --no-config-lookup --no-inline-config -c
<absolute root>/tooling/quality/eslint-query.config.mjs zz-q`: 5/5 negatives,
valid clean; config `ignores` for .next/dist/out/coverage/payload-types;
parser resolves classic TypeScript 6.0.3.

## E31. `RAYON_NUM_THREADS` caps the TSRS backend

Product typed lint: uncapped backend peak 1,517 MiB; `RAYON_NUM_THREADS=2`

- `--threads 2` → 766 MiB; diagnostics identical (zero exact-key diff).
  (Wall times in this pair were inflated by concurrent machine load.)

## E32. Single-writer formatter handoff commits cleanly through the real hook

Disposable worktree: `bun add -d --exact oxfmt@0.79.0` (lockfile stays v1),
lint-staged `*` → `oxfmt --write --no-error-on-unmatched-pattern`,
`.oxfmtrc.json` Prettier-compatible options, Oxfmt applied to package.json,
8 `package.json` proof hashes in `tooling/shadscan/findings.json` rebound with
the policy's own `readProofFile`/`proofHash` (prototype
`SCRATCH\qual\scripts\rebind-shadscan-proofs.mjs`), a Prettier/Oxfmt
disagreement file (`apps/admin/app/(app)/crm/types.ts`) edited and staged.
Ordinary `git commit` (husky pre-commit: ESLint `--fix`, Oxfmt, staged
Shadscan) → exit 0 in 167 s; committed `types.ts` is Oxfmt-canonical
(leading-pipe union); index = worktree = HEAD; no stale evidence.

---

# Part: Coordinator evidence addendum (executed during round 3) (`evidence-r3-addendum.md`)

## E33. Ultracite hook honors a fix-allowlist config via passthrough

Fixture with a discoverable `.oxlintrc.json` (curly, prefer-const,
prefer-template) and `src/a.ts` containing `if (a) return "x" + a` and
`let y = 1`. `ultracite fix --hook -c fix.config.json` (fix config: curly,
prefer-const only; Claude-style PostToolUse payload): exit 0; braces added,
`let`→`const`, file formatted; `"x" + a` left untouched (prefer-template is
not in the fix config). Ultracite requires a discoverable linter config in cwd
("No linter configuration found" otherwise). Its CLI help: "Unknown options are
passed to the underlying linter." The hook does not report findings of rules
outside the fix config, so feedback needs a separate full report pass.

## E34. Mixed-owner central tests

Four tracked central files import product sources from more than one app:
`tests/unit/apps/account-recovery-copy.test.tsx` (admin, donor, missionary),
`tests/unit/apps/shadscan-framework-contracts.test.tsx` (admin, donor,
missionary), `tests/fixtures/base-ui-compliance/shadscan-contracts.tsx` and
`workspace-main.tsx` (donor, missionary). Compiled together with no `paths`:
6 errors, incl. 3 TS2307 for transitive `@/components/app-shell`,
`@/components/navigation-search`, `@/lib/route-policy`. Central tests contain
zero direct `@/` imports (Codex R3 AST scan). A single `paths` map cannot
resolve several owners' `@/`; Vitest resolves by importing file.

## E35. Oxlint native suppressions: stale and growth both fail; subset prune is safe

Fixture (no-debugger, `--suppress-all` over three files). A check without
`--fix` after one file's count dropped: exit 1, "There are suppressions that do
not occur anymore"; after a count rose: exit 1, "There are new violations not
covered by the suppressions file". `oxlint --prune-suppressions src/one.ts`
updated only one.ts's entry (2→1), left the others (including a stale one)
untouched, and a check of one.ts + two.ts then passed. Owners can therefore
prune exactly their own files; unpruned stale entries of other files fail only
when those files are checked (whole-repo gate).

## E36. Rule metadata is machine-readable

`oxlint --rules --format=json` (1.94.0): 872 rules with `scope`, `value`,
`category`, `type_aware` (61 true — the TSRS/tsgolint set) and `fix` kind
(none 458, pending 77, fixable_fix 130, conditional_fix 45, suggestion and
dangerous variants). JS overrides (all type-aware rules off) and the autofix
classification can be generated from this list instead of hand-maintained.

---

# Part: Coordinator evidence addendum (executed during round 4) (`evidence-r4-addendum.md`)

## E37. A narrow fix policy run at the ledger's cwd wipes the file's ledger entry; a private cwd does not

Fixture: `src/one.ts` with one each of no-debugger, curly, prefer-const;
ledger via `--suppress-all` under the full config (all three rules).

- `oxlint -c fix.json --fix src/one.ts` from the repository cwd (fix config =
  curly + prefer-const only): the ledger became `{}` — the entry for the
  unobserved `no-debugger` rule was removed too.
- The same fix run from a separate empty cwd with absolute config and target
  paths: exit 0, fixes applied (braces, const), ledger byte-identical. A
  subsequent full check at the repository cwd reports the now-stale curly and
  prefer-const entries until the owner runs `--prune-suppressions` for that
  file under the full policy (E35: subset-safe).
  Conclusion: every fixer runs from a private cwd while a ledger exists; only an
  explicit owned-file prune under the policy that produced the ledger writes it.

## E38. Core's type-import style

`git grep` over apps/packages/tests/scripts: 1,768 lines `import type { … }`
(top-level) vs 218 single-line inline `import { …, type X }` lines plus ~797
continuation lines of multi-line imports containing `type X`. Ultracite core
sets `import/consistent-type-specifier-style: ["error","prefer-top-level"]`
and `typescript/consistent-type-imports: "error"`. The majority convention is
top-level; under `verbatimModuleSyntax: true` an inline-only type import still
emits a runtime (side-effect) import, while `import type` does not.

## E39. Root devDependency at the owner's exact version keeps runtime identity and real types

Disposable worktree: `bun add -d --exact @ui-sdk/core@0.1.0-beta.2` (the
version `packages/ui` declares). `realpath(node_modules/@ui-sdk/core)` equals
`realpath(packages/ui/node_modules/@ui-sdk/core)` (same `.bun` store entry), so
Vitest's runtime pin and the root resolution are one physical package. A probe
under `tests/` with `import { setPlatform } from "@ui-sdk/core/testing";
setPlatform("invalid-control");` compiled with the native 7.0.2 compiler
reports `TS2345: Argument of type '"invalid-control"' is not assignable to
parameter of type '"apple" | "other"'` — package `exports` resolution with real
types, unlike the TS7016 implicit-any that a `paths` copy of the Vitest file
pin produced (Codex R4).

---

# Part: Coordinator evidence addendum (executed between rounds 4 and 5) (`evidence-r5-addendum.md`)

## E40. Central-test ownership by transitive `@/` closure

Script `SCRATCH\qual\scripts\test-owner-graph.mjs` (classic TS
`preProcessFile`, static + dynamic imports; relative, `@/` per containing
workspace's `paths`, `@payload-config`, and `@asym/*` via each workspace's
`exports`) over all 1,788 tracked code files under `tests/` at e6a5ce81a.
Output `SCRATCH\qual\out\test-owner-graph.json`.

- Files whose closure reaches a file that uses `@/`: 51 (admin 21, donor 22,
  missionary 7, packages/ui 1); 1,737 reach none. **Zero files need more than
  one owner's `@/`.**
- Only 26 product files using `@/` are reachable from tests at all.
- Every owned file lies under its owner's directory partition
  (`tests/unit/apps/<app>/…`, `tests/unit/packages/ui/…`) except two:
  `tests/fixtures/base-ui-compliance/workspace-main.tsx` (missionary, via
  `apps/missionary/app/_providers/missionary-layout-shell.tsx`) and
  `tests/unit/acceptance/issue-2364/donor-pages.acceptance.test.tsx` (donor,
  via `workers-client.tsx`).
- Files that import another app's sources but reach no `@/` (e.g.
  `tests/unit/cms/public-content.test.ts`, `public-page-media.test.tsx`,
  `tests/unit/packages/ui/base-ui-select-nullability.test.tsx`,
  `searchable-select-consumer-null-policy.test.tsx`) need no `@/` mapping and
  compile in any program; an "imports another app" ban is the wrong rule.
- Only one internal specifier did not resolve
  (`@asym/database/collections/support-hub`); about 60 test imports point at
  workspace `node_modules` by relative path (resolved by TS to adjacent
  declarations).
- Specifiers unresolvable from the root `node_modules` (Bun isolated store):
  `payload`, `@payloadcms/db-postgres`, `@tanstack/react-query`,
  `@ui-sdk/core/testing`, `stripe`, `zod`, `@supabase-labs/tanstack-db`,
  `@sentry/nextjs`, `web-vitals`, `recharts`, `@tanstack/react-table`,
  `@stripe/stripe-js`, `nuqs/adapters/react` (already mapped in the Base UI
  fixture config), Node built-ins without `node:` in `tests/e2e`, the Vite
  virtual module `virtual:base-ui-styles`, plus workspace packages not linked
  at the root (`@asym/missionary`, `@asym/mock-data`, `@asym/eve-runtime`).

## E41. Owner-resolved declaration paths give real types and one identity, with no manifest change

Script `SCRATCH\qual\scripts\gen-owner-paths.mjs`: for each specifier above,
`ts.resolveModuleName(spec, <workspace>/__owner_probe__.ts, <workspace
compilerOptions>)` from **every** workspace that declares the package. All 12
resolve to exactly one declaration file across all declaring workspaces (e.g.
`@tanstack/react-query` from six workspaces → one `.bun` store
`build/modern/index.d.ts`; `zod` from eight → one `index.d.cts`). A probe
program outside the repository whose `paths` map each exact specifier to that
file, compiled with the native 7.0.2 compiler:

- `setPlatform("invalid-control")` → TS2345 (`"apple" | "other"`); payload
  `CollectionConfig` slug number → TS2322; `Stripe.Customer["id"] = 5` →
  TS2322; `z.string().parse()` into `number` → TS2322 (real types).
- `invalidateSupabaseTableQuery(new QueryClient(), …)` — `QueryClient` from the
  mapped path passed to `packages/database/query-keys.ts`, which imports it
  normally — compiles clean (one type identity, because both resolve to the
  same real file).
  No root `package.json`/`bun.lock` change, so no Shadscan/React Doctor proof
  churn and no GraphQL 16/17 or TanStack runtime-identity exposure.

## E42. A report-only Oxlint check never writes the ledger

Fixture copy (`fx/supp4`; ledger with three files) and the flags
`-c … --no-error-on-unmatched-pattern --disable-nested-config --deny-warnings`
at the ledger's cwd, **without** `--fix`: a stale count (exit 1, "suppressions
that do not occur anymore"), a matching file (exit 0), an all-ignored target
(exit 0), and growth (exit 1, "new violations not covered") all leave the
ledger byte-identical (sha256 prefix `9a3832ab88b57298` throughout). With E37
(private-cwd fix keeps the ledger) and E35 (owned-file prune is subset-safe),
the only ledger writer can be an explicit owned-file prune.

## E43. Repository facts used by plan v4

- Workspace graph: `env`, `email` are leaves; `database → env`;
  `auth → database, env`; `config → env`; `lib → auth, database, env`;
  `ui → auth, database, lib`; `api → auth, config, database, email, env, lib, …`.
  A single shared predicate owner in `@asym/lib` cannot serve auth, database,
  env, email or config.
- `lint:ui` = `node tooling/eslint-config/lint.mjs`.
- Ultracite's Oxfmt preset spreads `ignorePatterns` from
  `ultracite/config/shared/ignores.mjs` (incl. `**/*.generated.*`,
  `**/dist`, lock files) and enables `sortImports` and `sortTailwindcss`;
  Oxfmt has no `extends`. Tracked files hit by those ignores:
  `packages/database/types/currency-foundation.generated.ts` and vendored
  `vendor/react-pdf-packages/*/dist/**`. The currency generator writes raw
  template bytes; the committed file is the Prettier-formatted form.
- Codex hooks (learn.chatgpt.com/docs/hooks, redirected from
  developers.openai.com/codex/hooks): commands run with the **session cwd**;
  `commandWindows` is an optional Windows override; PostToolUse input carries
  `tool_input.command` for `apply_patch`; exit 2 + stderr is feedback.

## E44. `.mts` configs and modules load; explicit `sortImports:false` holds

Fixture `SCRATCH\qual\tools\fx\mtscfg` (Node 24.22.1, candidate toolkit):
`oxlint.config.mts` (`defineConfig` from `oxlint`) importing
`./tooling/layers.mts` (type annotations) is auto-discovered and enforces its
rules (curly, no-debugger reported, exit 1). `oxfmt.config.mts` spreading
`ultracite/oxfmt` with `sortImports:false, sortTailwindcss:false` is
auto-discovered; `--write` formats the file and leaves the unsorted imports
(`./b` before `./a`) in place.

---

# Part: Coordinator evidence addendum (executed during/after round 5) (`evidence-r6-addendum.md`)

## E45. Non-`@/` alias needs: `@payload-config` reaches seven tests, six in `tests/unit/cms`

`SCRATCH\qual\scripts\test-alias-graph.mjs` (E40 traversal extended to record
every workspace `paths` alias by specifier and target). Tests whose closure
reaches `@payload-config` (→ `apps/admin/payload.config.ts`):
`tests/unit/apps/admin/web-studio-preview-page.test.tsx` (also Admin `@/`) and
six under `tests/unit/cms/` (`payload-route-database-guard`, `public-content`,
`public-missionary-project-pages-route`, `public-navigation-route`,
`public-pages-route`, `public-updates-route`). No specifier needs two
different targets anywhere (the one "conflict" row is `@/`→admin plus
`@payload-config`→admin). Confirms Codex R5 HG3: exact alias mappings must be
emitted per program from (specifier, target) needs, not by owner directory.

## E46. Strict-build wrapper and UI lint facts

- `scripts/verify/ci-build.mjs` builds fresh Turbo argument arrays and spawns
  with `{ ...process.env, ...environment }` (line 202–205); it forwards no
  `--force` (Codex R5).
- `tooling/eslint-config/lint.mjs` supports `--raw` (temporary private copy
  without suppressions, line 175) and `--prune-suppressions`; its default
  target list covers six workspaces (line 89; `design-system.mjs:14`).

## E47. Root-located entry config from a private cwd: overrides and ignores apply; `extends` does not carry ignores; env-selected policy fails closed

Fixture `SCRATCH\qual\tools\fx\rootcfg` (fake root): root `oxlint.fix.config.mts`
(`ignorePatterns: ["**/dist/**"]`, override `files: ["tests/unit/**"]` enabling
`curly`, `extends: [base]` where `tooling/base.mts` declares
`ignorePatterns: ["**/gen/**"]`, policy selected by `CORE_FIX_POLICY`). Run from a
fresh temp cwd with absolute `-c` and absolute targets:

- `vendor/x/dist/a.js`: ignored (no findings) and byte-unchanged under `--fix`.
- `tests/unit/a.test.ts`: `curly` reported and fixed; `src/b.ts`: `curly` not
  applied (override scoped correctly), unchanged under `--fix`.
- `gen/c.ts`: **reported** — the extended config's `ignorePatterns` are not
  inherited (Gemini R5 F1); ignores must be declared on the root entry config.
- Without `CORE_FIX_POLICY` the config throws at load (fails closed).
  Together with Codex/Gemini R5 (subfolder `-c` configs make root-relative
  overrides and ignores inert), every `-c` entry point must live at the root.

## E48. React Doctor ledger is ungated and already stale on develop; acceptance pins have an amendment convention

- No hook, preflight stage or CI job runs `react-doctor:check`; the open
  `make-react-doctor-advisory` proposal (unratified) records 182/254 records
  stale on develop, 536 unrecorded diagnostics, and `react-doctor:check`
  stopping at an evidence-hash mismatch.
- Acceptance suites pin bytes and workflow fingerprints and amend them with a
  reviewed entry and comment when an authorized change moves them (e.g.
  `issue-2153/ci-workflow.acceptance.test.ts:198-202` "Amended by AL-2674 … with
  that line put back, this fingerprint is the reviewed 4ba5d2d04cd567d3";
  `issue-2155/postgres-ecr-gates.acceptance.test.ts:336-351` appended surface
  entries). Byte pins of protected files exist, e.g.
  `issue-2364/static.acceptance.test.ts:122-129` (`donate.ts` + three tests).

## E49. One hook command string works in PowerShell and Git Bash from a subdirectory

`node "$(git rev-parse --show-toplevel)/tooling/quality/agent-hook.mts" claude`
run from `apps/admin` in PowerShell 7 and in Git Bash both pass the absolute
root path (`<coordinator worktree>/tooling/quality/agent-hook.mts`) and `claude` to Node
(`$(…)` is a subexpression in both shells). The command needs no environment
variable and resolves the checkout of the session's working directory, so a
session working in a worktree targets that worktree.

---

# Part: Evidence addendum for round 7 (plan v6) (`evidence-r7-addendum.md`)

## E50. Mock transport facts: Vitest unstub semantics and the stripe-node loopback recipe [X]

**Vitest 5.0.5** (`node_modules/.bin/vitest --version` → `vitest/5.0.5 win32-x64 node-v24.22.1`).
Fixture `SCRATCH\qual\fx-r7\vitest-unstub` (`unstubGlobals: true`, `globals: true`):

- `setup.mjs` installs a deny-all `fetch` with `Object.defineProperty` (not `vi.stubGlobal`).
- `stubbed-first.test.mjs`: test 1 stubs a recorder with `vi.stubGlobal`; test 2 calls `fetch`
  and gets `DENY-ALL network: …`. The setup deny-all is what unstubbing restores.
- `stubglobal-deny.test.mjs`: a **module-level** `vi.stubGlobal("fetch", …)` is already undone
  before the first test; the second test logs
  `SECOND-TEST fetch error: DENY-ALL network: http://127.0.0.1:1/`, i.e. the module-level stub is silently discarded and the setup
  deny-all applies. Consequence: module-level and `beforeAll` stubs must move into
  `beforeEach` or the test body (plan §4.7); a deny-all installed through `vi.stubGlobal` would
  be restored to the real `fetch` (fails open).
- Command: `node_modules/.bin/vitest run --root <fixture> --config <fixture>/vitest.config.mjs --reporter=verbose`
  from the Core worktree. 4/4 tests pass.

**stripe-node 22.2.0** (installed path `node_modules/.bun/stripe@22.2.0+664724dec0ad8d9e`).
Script `SCRATCH\qual\fx-r7\stripe-loopback.mjs <core-root>` resolves `stripe` from
`packages/api`, starts a `127.0.0.1` HTTP recorder, and constructs
`new Stripe(sk_test_…, { apiVersion, host: "127.0.0.1", port, protocol: "http" })`.
`customers.create({ email }, { stripeAccount: "acct_tenantA", idempotencyKey: "idem-1" })`
returns the recorder's object, and the recorder sees `POST /v1/customers`,
`Authorization: Bearer sk_test…`, `Stripe-Account: acct_tenantA`,
`Idempotency-Key: idem-1`, `Stripe-Version: 2025-01-27.acacia`, form body
`email=a%40example.test`. Core's factory today is
`packages/api/src/stripe/client.ts:5-7` (`new Stripe(secretKey, { apiVersion })`), so the
recipe adds only validated `host`/`port`/`protocol` options under the test-only guard.

---

# Part: Evidence addendum for round 8 (plan v7) — coordinator reproductions of round-7 findings (`evidence-r8-addendum.md`)

## E51. Env-validation skip defeats a schema-only guard [I]

`packages/env/src/schema.ts:414-416` sets `skipValidation` when `SKIP_ENV_VALIDATION` is `1`/`true`;
`vitest.config.mts` `test.env` sets `SKIP_ENV_VALIDATION: "1"` (reviewers also cite
`playwright.config.ts:64`, `ci.yml:220`, `release.yml:178`, `qa-smoke-preview-deploy.yml:739`).
Core's own defence in depth for `E2E_AUTH_BYPASS` (`schema.ts:430-441`) is a separate runtime check.
`vitest.config.mts` sets `clearMocks: true` only — no `unstubGlobals`/`unstubEnvs`.
`packages/api/src` never passes `stripeAccount`; tenant isolation is the per-tenant secret key with no
platform-key fallback for a missing tenant (`packages/api/src/stripe/tenant-client.ts:16-18`).

## E52. tsconfig `include` has no brace expansion [X]

Fixture `SCRATCH\qual\fx-r8\brace` (`src/a.ts`, `src/b.mts`): `"include":["**/*.{ts,mts}"]` →
`error TS18003: No inputs were found` (exit 1, classic 6.0.3; Codex R7 reports the same on 7.1.0-beta);
`["**/*.ts","**/*.mts"]` lists both files, exit 0.

## E53. A bare PowerShell `if` wrapper loses the hook's exit 2 [X]

`SCRATCH\qual\fx-r8\exit2.mjs` writes to stderr and exits 2.
`powershell -NoProfile -Command "$f = …; if (Test-Path $f) { node $f codex }"` → exit **1**;
adding `; exit $LASTEXITCODE` inside the block → exit **2**; absent file → exit 0.

## E54. Oxlint 1.94 targeted prune also drops entries of deleted, unnamed paths [X]

Fixture `SCRATCH\qual\fx-r8\prune` (`no-debugger`, three files): `--suppress-all a.js b.js c.js`, then
delete `c.js`, repair `b.js`, run `oxlint --prune-suppressions b.js` → exit 0 and the ledger keeps only
`a.js`: the `c.js` entry was removed although `c.js` was not named. A report-only run over `a.js b.js`
exited 1 (stale `b.js`).

## E55. Next generated validator is outside the product app programs [I]

`apps/{admin,donor,missionary}/tsconfig.json` include `".next/types/**/*.d.ts"` only (TS wildcards skip
dot-directories, so `**/*.ts` does not reach `.next/`); `apps/factory-console/tsconfig.json:31-32`
already includes `.next/types/**/*.ts` and `.next/dev/types/**/*.ts`. Each app's `typecheck` script is
`tsc --noEmit` (no `next typegen`). `next/dist/cli/next-typegen.js:104,131` writes
`<distDir>/types/validator.ts`. Codex R7 placed a TS2322 in Admin's `validator.ts`: exit 0 until
`.next/types/**/*.ts` was included.

## E56. Existing disable directives at base [X]

`git grep -E "(eslint|oxlint)-disable"` over authored JS/TS (excluding `docs/**`): 267 directives in 141
files; 251 carry a `--` reason; 13 are file-wide. By rule: `no-restricted-imports` 230,
`@typescript-eslint/no-explicit-any` 9, `shadcn/no-inline-styles` 2, `import-x/no-duplicates` 2,
`@typescript-eslint/consistent-type-imports` 2, `@next/next/no-img-element` 2, others 1 each
(`react-hooks/refs`, `react-hooks/exhaustive-deps`, `no-control-regex`, …).

## E57. Git blob-id pins and stub inventory (round-8 checks) [X/I]

- `tests/unit/acceptance/issue-2258/harness.ts:36-54` `UNEDITED` pins seven paths by 40-hex git blob id
  (`git ls-tree 88eefbd9 <path>`): `tests/unit/auth/membership-rpc-contract.test.ts`,
  `tests/unit/packages/api/auth/get-auth-context-request-propagation.test.ts`,
  `tests/unit/security/authz-definer-execute-grants.test.ts`, three `issue-2270` files and
  `packages/api/src/projection/types.ts`; asserted by `rpc-contract.acceptance.test.ts:517-521` (A R8).
- `git grep -c 'vi.stubGlobal('` over `tests packages apps`: 469 calls in 194 files (all globals, all scopes).
  v7's "stubGlobal (18) / spyOn (49) / direct (15)" mixed scopes; the seam inventory must be generated.

---

# Part: Evidence addendum for round 9 (plan v8) (`evidence-r9-addendum.md`)

## E58. `next typegen` qualification on all four apps, TS 7.1-beta [X]

Disposable `SCRATCH\qual-wt` hard-reset to `e6a5ce81a` (0 tracked changes; TS 7.1.0-beta installed).
For each of admin, donor, missionary, factory-console: `rm -rf .next/types`, then
`env -i PATH SYSTEMROOT TEMP TMP USERPROFILE APPDATA LOCALAPPDATA CI=true node ../../node_modules/next/dist/bin/next typegen`
(no service variables, no `.env` files) → exit 0, "Types generated successfully"; writes
`.next/types/{cache-life.d.ts,root-params.d.ts,routes.d.ts,validator.ts}`. Tracked drift afterwards: 0 files
(`apps/{admin,donor}/public/maplibre` output is already git-ignored).
A scratch `tsconfig.typegen-check.json` per app (extends `tsconfig.json`, adds `.next/types/**/*.ts`):
`--listFilesOnly` lists `validator.ts` in every app; `tsc --noEmit` (7.1.0-beta): donor, missionary,
factory-console exit 0; admin exit 2 with exactly the five known TS2883 sites (E11; repaired in TS-1),
zero diagnostics in `.next/types`. Logs: `SCRATCH\qual\fx-r9\{typegen,tsc}-<app>.log`.

## E59. A shell-agnostic Node hook launcher [X]

Fixture `SCRATCH\qual\fx-r9\hook` (a git repo whose `tooling/quality/agent-hook.mts` echoes the payload path as
Claude-style JSON on stdout with exit 0). Launcher (`boot.js.txt`, 422-character command):
`node -e "<walk up from cwd to .git (dir or gitfile); exit 0 if none or if tooling/quality/agent-hook.mts is absent;
spawnSync(process.execPath, [hook, harness], { stdio: 'inherit', cwd: root })>" claude` — no `$`, backticks or
double quotes inside the script. Run from `apps/admin/src` with `GIT_DIR=/nonexistent` and a Cursor-style
`{ "tool_input": { "path": … } }` payload on stdin:

- Git Bash, Windows PowerShell 5 (`powershell -NoProfile -Command`), PowerShell 7 (`pwsh`), and `cmd.exe`
  (via Node `spawnSync(cmd, { shell: "cmd.exe" })`): JSON on stdout, exit 0, root found without git.
- Adapter absent (older branch): exit 0, no output.
  (A direct `cmd //c` call from Git Bash mangles the quotes; that is MSYS argument conversion, not a harness path.)

## E60. The incumbent ESLint shadcn ledger [I]

Every workspace `lint` script runs `node ../../tooling/eslint-config/lint.mjs` (Factory Console with explicit
paths), which runs ESLint with `--suppressions-location tooling/eslint-config/suppressions.json`, validates the
file, runs `health.mjs`, and supports `--raw` (empty ledger) and `--prune-suppressions`. The ledger holds 1,703
counts in 108 files, all `shadcn/*` (`no-restyle` 1,329, `no-raw-colors` 244, `no-arbitrary-values` 103,
`require-static-classes` 17, `no-unknown-classes` 6, `no-inline-styles` 4). The shadcn layer lives in
`tooling/eslint-config/design-system.mjs` (plus exceptions and patches).

## E61. One non-discoverable UI-bridge config reproduces the incumbent ledger exactly [X]

Fixture `SCRATCH\qual\fx-r10\bridge.config.mjs` (placed at `qual-wt/tooling/eslint-config/bridge.config.mjs`, qual-wt at
base `e6a5ce81a`): repo-root `basePath` ignores (base.mjs list plus `.eve/vercel-services`, `.vercel/output`),
`@typescript-eslint/parser` with JSX for TS files and JSX parsing for JS, the retired `@typescript-eslint`, `react-hooks`
and `unused-imports` plugins **registered with every rule off** (so legacy inline directives resolve),
`reportUnusedDisableDirectives: "off"`, then `designSystemConfig()` (which already scopes each UI workspace by `basePath`).
`eslint --config tooling/eslint-config/bridge.config.mjs` over the six UI workspaces (ESLint 10.13.0):

- with `--suppressions-location tooling/eslint-config/suppressions.json`: exit 0, zero messages, 120 s on Windows;
- with an empty ledger: 1,703 `shadcn/*` findings in 108 files — `no-restyle` 1,329, `no-raw-colors` 244,
  `no-arbitrary-values` 103, `require-static-classes` 17, `no-unknown-classes` 6, `no-inline-styles` 4 — identical per rule to
  the ledger; zero fatal parse errors; zero non-shadcn messages (no "Definition for rule … was not found").

## E62. Directive ownership between the two engines [X]

**Oxlint 1.94** (`configuration_schema.json:17249`, `OxlintOptions.respectEslintDisableDirectives`, root config only,
default `true`). Fixture `SCRATCH\qual\fx-r10\oxlint-directive-ownership` with `--report-unused-disable-directives-severity=error`:

- `true`: an `eslint-disable-next-line shadcn/no-inline-styles` in `ui.tsx` is reported "Unused eslint-disable directive" (exit 1).
- `false`: Oxlint ignores every `eslint-*` directive — the shadcn directive is not reported, and an `eslint-disable` for an
  Oxlint rule no longer suppresses it (`no-debugger` reported); `oxlint-disable` still suppresses, and a stale `oxlint-disable`
  is still reported.

**ESLint UI bridge** (`SCRATCH\qual\fx-r10\bridge.config.mjs`, updated from E61): `reportUnusedDisableDirectives: "error"` for
all files, `"off"` only for the vendored `reuiDataGridFiles` (basePath `packages/ui`). Gated run over the six UI workspaces:
exit 1 with exactly two reports — `apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options.ts:129`
(`react-hooks/exhaustive-deps`) and `packages/ui/components/shadcn/data-table/types.ts:164` (`@typescript-eslint/no-unused-vars`,
`unused-imports/no-unused-vars`). The two `shadcn/no-inline-styles` directives (`apps/admin/app/(payload)/layout.tsx:168`,
`packages/ui/components/shadcn/chart.tsx:114`) are live (not reported). The vendored `data-grid.tsx:202,966,977` directives are
exempt; no "definition not found" errors.

## E63. The UI bridge needs no retired plugin after CT-0a's conversion [X]

In `SCRATCH\qual-wt` (base), CT-0a's directive work was simulated on the six UI workspaces: every non-shadcn `eslint-disable*`
**and `eslint-enable*`** comment outside the vendored ReUI files became `oxlint-*`, and the inline configuration comment
`/* eslint react-hooks/refs: "error" */` (`apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx:4`, AL-1958) was removed
(the plan ports it to an Oxlint override). Files touched by the simulation: `SCRATCH\qual\fx-r11\simulated-ct0a-files.txt`
(the simulation also hit `apps/missionary/.eslint-missionary.json`, a tracked report artifact — the real conversion is limited to
JS/TS-family sources). Base inventory of non-shadcn ESLint comments in the UI workspaces: `importMap.js:1` (generated),
`relationship-filter-options.ts:129`, `checkout-client.tsx:4` (inline config) and `:2341`, `data-table/types.ts:164` (block
disable) with its `eslint-enable` at `:180`, and the vendored `data-grid.tsx:202,966,977`.
Config `SCRATCH\qual\fx-r11\bridge-noplugins.config.mjs`: imports only `@typescript-eslint/parser`, `design-system.mjs` and
`reui-data-grid-exceptions.mjs`; repo-root ignores; TS/JSX parsing; `reportUnusedDisableDirectives: "error"`; for the 9 vendored
ReUI files only, an **inline no-op stub plugin** (`"@typescript-eslint": { rules: { "no-explicit-any": { create: () => ({}) } } }`)
so their upstream comments resolve, with unused-directive reporting off there; then `designSystemConfig()`.

- Gated (incumbent ledger): exit 0, **zero messages**.
- Raw (empty ledger): 1,703 `shadcn/*` findings in 108 files, identical per rule to the ledger; zero fatal.
- Stale-directive control: a file holding only `// eslint-disable-next-line shadcn/no-raw-colors` fails (exit 1, unused directive).
  So `@typescript-eslint/eslint-plugin`, `eslint-plugin-react-hooks` and `eslint-plugin-unused-imports` can be removed at CT-0a
  with the general ESLint machinery; the bridge keeps only `eslint`, `@typescript-eslint/parser` and `@shadcn/lint` (+ patch).

---

# Part: Evidence addendum, round 10 (E64–E69) (`evidence-r10-addendum.md`)

Executed by the coordinator on 2026-11-19 while round 10 ran and after its first two reviews returned. Fixtures:
`SCRATCH\qual\fx-r11\`. Base for repository facts: Core `e6a5ce81a` in the coordinator checkout; `origin/develop` was
`182eb0338` when these were recorded. E63 (the bridge without retired plugins) is in `evidence-r9-addendum.md`.

## E64. Oxlint carries the checkout's `refs` protection natively [X]

Ultracite 8.3.0's React preset sets `"react/refs": "error"` (`ultracite/config/oxlint/react/index.mjs:100`).
Fixture `SCRATCH\qual\fx-r11\refs` (Oxlint 1.94.0, config: React plugin, `react/refs: error`,
`options.respectEslintDisableDirectives: false`, `--report-unused-disable-directives-severity=error`):

- a seeded ref read during render is reported (`a-seeded.tsx:4:17 Cannot access refs during render`);
- `// oxlint-disable-next-line react/refs -- …` suppresses it, and so does the alias form
  `// oxlint-disable-next-line react-hooks/refs -- …`; neither is reported as unused;
- `// eslint-disable-next-line react-hooks/refs` does **not** suppress it (the directive-ownership rule, E62).
  On the real file `apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx` at base:
- with ESLint directives ignored, Oxlint reports exactly one finding, `2342:61 Cannot access refs during render`, the
  same site the ESLint rule reports (round-10 reviewer A reproduced the ESLint side);
- with ESLint directives respected (Oxlint's default), zero findings.
  So the AL-1958 inline configuration comment on line 4 (`/* eslint react-hooks/refs: "error" */`) can be replaced by a
  root-relative Oxlint override for that file in the transition entry (the full entry already has the rule), and line 2341
  becomes an `oxlint-disable-next-line react/refs` directive. The protection is kept and proved by a seeded control.

## E65. ESLint 10.13.0 suppression ledger: subset prune, deleted files, renames [X]

Fixture `SCRATCH\qual\fx-r11\eslint-supp` (flat config, `no-var: error`, `--suppressions-location supp.json`; three files
seeded with `--suppress-all`).

| Case                                                                                                                      | Result                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| One of two violations fixed in `a.js`, gate without prune                                                                 | exit 2, "There are suppressions left that do not occur anymore" |
| `--prune-suppressions a.js` (subset)                                                                                      | `a.js` count 2→1; the `b.js` and `c.js` entries are untouched   |
| A violation added beyond the count                                                                                        | exit 1                                                          |
| `c.js` deleted, whole-directory gate without prune                                                                        | **exit 0, no message**: the dead key is accepted                |
| `--prune-suppressions b.js` after `c.js` was deleted                                                                      | the unnamed `c.js` key is **removed**                           |
| Suppressed `b.js` renamed to `b2.js`, violation kept                                                                      | reported as a new error                                         |
| Suppressed `b.js` renamed and cleaned                                                                                     | **exit 0**; the `b.js` key stays as a dead key                  |
| Consequences for the UI bridge: a subset prune is safe for files that exist; ESLint itself neither rejects a ledger key   |
| whose file is gone nor limits a prune to the named paths. `lint.mjs` must check that every ledger key exists on disk, and |
| a path-limited prune must be verified to have changed only keys under the named paths.                                    |

## E66. A process-wide network guard reaches every Node and Bun descendant without a spawn helper [X]

Fixture `SCRATCH\qual\fx-r11\childguard` (Vitest 5.0.5, Node 24.22.3, Bun 1.4.3, Windows): one module, `preload.mjs`,
installs the deny-all `fetch` and a `net.Socket.prototype.connect` guard and appends each refusal to the file named by
`CORE_TEST_REFUSAL_LOG`. The Vitest setup file imports that module (in-process guard), appends
`--import <file URL of the module>` to `process.env.NODE_OPTIONS`, sets `BUN_OPTIONS=--preload <path>`, and deletes
sample service variables from `process.env`. Tests then use **raw** `spawnSync`/`execFile`:

1. a child's `fetch` is refused (child exit 7) and one refusal is recorded;
2. a child that catches its refusal exits 0, and the refusal is still in the record, with the child's pid;
3. a grandchild (Node spawning Node) is refused and recorded;
4. a raw socket to `127.0.0.1:54321` in a child is refused (`DENY-ALL network (socket): 127.0.0.1:54321`);
5. a child `fetch` to a parent's local server is refused until the port is added to `CORE_TEST_LOOPBACK_PORTS`
   in `process.env`, and then succeeds;
6. **limit:** a child started with an environment built from scratch (`env: { PATH, SystemRoot }`) has no preload;
7. a Bun child is refused through `BUN_OPTIONS`. On Windows the preload path must use forward slashes: with
   backslashes Bun reports `preload not found "C:Users<user>…"`;
8. the in-process `fetch` is denied by the same module.
   8 of 8 pass. `net.connect()` passes one normalized array to `Socket.prototype.connect`, so the guard must read
   `args[0][0]` when `args[0]` is an array (the first prototype missed that and refused registered ports).
   **Non-Node children** (executed from a shell with `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and their lowercase forms set to
   `http://127.0.0.1:9`, a closed port, and `NO_PROXY=127.0.0.1,localhost,::1`): `git ls-remote https://github.com/…` fails in
   under a second (exit 128, "Failed to connect … over proxy 127.0.0.1"); `curl https://example.com` fails (exit 7); a Bun
   `fetch` fails with `ECONNREFUSED`; a Node `fetch` **ignores** the proxy variables (status 200), so Node children depend on
   the preload. Tools that speak other protocols (psql) are not affected by proxy variables and rely on the cleaned environment.
   Consequence: `tests/support/spawn.ts` and `core/no-raw-test-spawn` are not needed, the 65 acceptance files that spawn
   processes (91 call lines; "Owned by Acceptance") need no edit, and children started by code under test are covered.

## E67. `vitest list --json` on the base tree [X/I]

Reviewer G executed `vitest list --json` over the whole repository at base: exit 1, empty stdout, 43 s; `--filesOnly`
exits 0 in 2 s. The coordinator confirmed both causes by inspection:

- `tests/unit/packages/api/missionary-directory.test.ts` is a one-line file,
  `import "../../../../packages/api/tests/unit/missionary-directory.test";`, added in `26302de8a`; the package test it
  imports is already collected directly by the root `vitest.config.mts` include;
- `tests/unit/scripts/supabase-migrations.test.ts` defines only top-level `itPosix` cases
  (`const itPosix = process.platform === "win32" ? it.skip : it`, line 36), with no `describe`, so on Windows the file
  has no collectable suite.
  Also from the reviewer [X]: Vitest 5 `--json` takes an optional file argument, so file filters must come before it
  (`vitest list <files> --json`); `describe.skipIf` suites list no test IDs when their gating variable is absent; a file in
  `test.exclude` selected on the command line gives "No test files found" (exit 1) before any setup file runs; adding
  `exclude` without spreading `configDefaults.exclude` drops the default `**/node_modules/**` exclusion.

## E68. Repository facts checked for round 10 [I]

- App scripts at base: `typecheck` is `tsc --noEmit` in all four apps; `lint` is `node ../../tooling/eslint-config/lint.mjs`
  (Factory Console passes `src tests next.config.ts playwright.config.ts vitest.config.ts`).
- `turbo.json` exists in `apps/{admin,donor,missionary}`, `packages/{eve-runtime,missionary,ui}` and
  `tooling/eslint-config`; `apps/factory-console` has none.
- `"incremental": true` is set in `tooling/typescript-config/base.json:18`, `nextjs.json:23` and
  `apps/factory-console/tsconfig.json:14`.
- `scripts/verify-eslint-config.mjs:308-311` runs `verifyDesignSystemHealth` once for the root and once per UI workspace
  (seven runs).
- `.husky/pre-commit` is `bunx lint-staged --concurrent false --no-stash --no-hide-partially-staged` followed by
  `bun run verify:shadscan -- --staged`; `.husky/pre-push` is `node scripts/git/pre-push.mjs "$@"`.
- 25 tracked `*.realstack.*` / `*.integration.*` test files. 65 files under `tests/unit/acceptance` contain a
  process-spawn call (91 lines); 131 other test files import `node:child_process`.
- Two Stripe suites call the real Stripe test API when `STRIPE_SECRET_KEY` is set:
  `packages/api/tests/unit/donate-payment-intent.stripe-live.test.ts` and `donate-checkout-elements.stripe-live.test.ts`.
- A frozen `bun install` of a fresh worktree took 105 s here (`SCRATCH\qual-wt-install.log`).

## E69. Owner-directed quality work in flight on 2026-11-19 [I]

`origin/develop` moved from `e6a5ce81a` to `182eb0338` (#2718 Next.js agent skills, #2720 membership authority,
#2721 factory Node 24.22.3). Open work that touches this plan's surfaces (GitHub, read on 2026-11-19):
<!-- prettier-ignore -->
| Item | State | What it changes | Effect on this plan |
|---|---|---|---|
| #2704 / PR #2723 `chore/AL-2704-react-doctor-advisory-apply` | PR open | React Doctor becomes an on-demand advisory report; `docs/qa/react-doctor/exceptions.json`, `react-doctor:check` and the ledger code are retired | No React Doctor record is ever rebound here (owner ruling 2026-11-18: never rebind or requalify React Doctor ledger records in any branch). RDL-1 and RDX-1 are dropped |
| #2706 / PR #2716 `chore/AL-2706-acceptance-pins-review-fixes` | PR open | Byte, fingerprint and diff-scope assertions leave the acceptance suites; structural workflow invariants stay | Most AP-1 workflow and byte-pin amendments disappear once it merges |
| #2707 (issue) | open, no PR yet | Shadscan leaves pre-commit, the local preflight and the required CI path; floors, policy file and `tooling/shadscan/findings.json` are retired (sections 1, 2 and 4 of `make-shadscan-advisory`). Section 3 (`jsx-a11y` in ESLint with a debt baseline) is **not ratified** and is split out | SR-1 and the hook's `verify:shadscan --staged` step exist only while the ledger does |
| #2710 (issue) | open | A fast pre-push profile; agent-harness edit hooks that format and lint the edited file through one shared script | Same surface as D11/WF-2 and `.husky/pre-push`: one owner is needed |
| #2711 (issue) | open | Acceptance tests run once; script and tooling tests scoped by path on PRs; shorter required integration path; one axe spec and `verify:shadcn-config` become required | Same files as §7.2 and the integration tier (`ci.yml`, `ci-integration.yml`) |
| #2709 / PR #2722 | PR open | The factory merges through a GitHub merge queue when one is required | `merge_group` events become routine; §7.2 already handles them |
| #2719 `chore/AL-2715-skills-quality-review-fixes` | PR open | Eight skills retired, others repaired | Skill inventory and audit records change under WF-5 and the skill-audit family |
The owner ruling on React Doctor (2026-11-18) is recorded in the owner's own notes, outside this repository.

---

# Part: Evidence addendum, ratification (E70 onward) (`evidence-r11-addendum.md`)

Recorded by the coordinator on 2026-11-19 between the end of round 10 and ratification. Repository facts were read from
GitHub and from fetched pull-request heads; nothing was checked out or changed.

## E70. Quality pull requests opened on 2026-11-19, after E69 [I]

`origin/develop` was still `182eb0338` at 12:45 UTC. Every pull request below was open, unmerged and based on `182eb0338`.
Three were opened after E69 was written.

<!-- prettier-ignore -->
| Item | Head (short) | What it changes | Effect on this plan |
|---|---|---|---|
| PR #2725, `chore(AL-2707)`: Shadscan advisory | `86b3e26b4` | Removes `verify:shadscan` from `.husky/pre-commit` (which then runs `lint-staged` only), from the preflight and from the required CI path. Deletes `tooling/shadscan/findings.json`, `tooling/shadscan/policy.json`, `scripts/verify/shadscan.mjs`, `scripts/verify/shadscan-policy.mjs` and four test files. Shadscan becomes an advisory report. | Once merged: no SR-1, no Shadscan rebinds, no `verify:shadscan --staged` hook step, no Shadscan checkpoint. Until then SR-1 is conditional, as D9 says. |
| The same PR adds the OpenSpec change `enforce-jsx-a11y-lint` | — | Section 3 of `make-shadscan-advisory`, moved into its own change on 2026-11-18. **Proposed, not ratified.** It would enforce `eslint-plugin-jsx-a11y` recommended rules through `@asym/eslint-config`, with a mapping from shared `packages/ui` components to native elements, an alias restriction, and a line-anchored debt baseline `tooling/eslint-config/a11y-debt-baseline.json`. Its non-goals include "Moving lint to Oxlint". Its task 2.5 expects the checkout file's `/* eslint react-hooks/refs: "error" */` comment to stay. | It targets the ESLint configuration that CT-0a retires and W-UI deletes, and it keeps an inline configuration comment that CT-0a removes. If the owner ratifies it, it has to be re-proposed on the Oxlint policy (the native `jsx-a11y/*` rules, the class-based directive contract, no new baseline), or sequenced before CT-0a and then migrated. This is an owner decision; D13 records it. |
| PR #2726, `ci(AL-2710, AL-2711)`: fast pre-push, edit hooks, CI scope | `df5d56645` | **Pre-push:** `.husky/pre-push` calls `scripts/git/pre-push.mjs`; routine pushes run a fast profile (format on changed files, affected lint and typecheck, verifiers selected by their inputs); `bun run ci:preflight` stays the full profile. **Edit hooks:** one shared script `scripts/agent-hooks/after-edit.mjs`, registered in `.claude/settings.json` (`PostToolUse`, matcher `Edit\|Write`, exec form with `${CLAUDE_PROJECT_DIR}`), `.codex/hooks.json` (`apply_patch`, `node "$(git rev-parse --show-toplevel)/…" codex`) and `.cursor/hooks.json` (`afterFileEdit`). The script runs Prettier `--write` on the edited files, then an ESLint report through the root `eslint.config.mjs` and `tooling/eslint-config/suppressions.json`; it applies no lint fix, never blocks, always exits 0, returns `hookSpecificOutput.additionalContext` to Claude Code and Codex and writes to stderr for Cursor. **CI:** `test-unit` becomes a three-shard matrix; acceptance stays its own job; the Shadcn configuration check moves into the required lint job. It also edits `scripts/verify/ci-build.mjs`, `ci-build-policy.mjs`, `ci-preflight.mjs`, `unit-tests.mjs`, `shadcn-diff.mjs` and `format-gate.contract.test.ts`, and adds the OpenSpec changes `speed-up-local-gates` and `rebalance-ci-test-scope`. It is stacked on #2725, which includes #2716. | The edit-hook surface, the pre-push profile and both workflow files now have a concrete owner in an open pull request. If it merges first: its script and registrations are the single edit hook; CT-0a must switch the script's Prettier and ESLint calls (it reads two files CT-0a deletes or changes); WF-2 adapts it instead of registering another hook; steps this plan adds to the unit-test job must run once per event, outside the shard matrix; the new verifiers must be entered in the fast profile's input table. |
| PR #2727, `test(AL-2708)`: API contracts against PostgREST | `409d98243` | Adds an advisory workflow `api-contract.yml`, `scripts/api-contract/stack.mjs`, live suites `tests/integration/api-contract/*.live.test.ts` under their own `vitest.config.mts`, and unit tests under `tests/unit/api-contract/`. | A third Vitest entrypoint with real loopback services. If it merges first, W-MOCK-SB registers its live suites in the integration-tier registry, TID-1 lists the entrypoint, and TS-2 gives `tests/integration/api-contract/` a test program. |
| PR #2723 (`AL-2704`), PR #2716 (`AL-2706`), PR #2722 (`AL-2709`), PR #2719 (`AL-2715`) | `31b7d55db`, `d199c14cf` | Unchanged since E69: all open. | As in E69. |

Read with `gh pr view`, `gh pr diff --name-only` and `git show <fetched head>:<path>` for the hook registrations, the hook
script, the pre-commit and pre-push hooks, the CI job list and the two proposals.

## E71. One wrapper on `net.Socket.prototype.connect` sees every Node client path [X]

Asked by the version 6 and 7 audit (finding V67-02): earlier plans hooked `tls.connect` as well as the socket prototype.
A probe replaced `net.Socket.prototype.connect` with a wrapper that records its target and throws before the original
runs, so nothing left the machine. Node v24.22.3 on Windows; the target host was `service.invalid`.

| Client call                            | Wrapper calls | Receiver class | Result                               |
| -------------------------------------- | ------------- | -------------- | ------------------------------------ |
| `net.connect({ host, port })`          | 1             | `Socket`       | refused                              |
| `net.createConnection(port, host)`     | 1             | `Socket`       | refused                              |
| `new net.Socket().connect(port, host)` | 1             | `Socket`       | refused                              |
| `tls.connect({ host, port })`          | 1             | `TLSSocket`    | refused                              |
| `http.request`                         | 1             | `Socket`       | refused                              |
| `https.request`                        | 1             | `TLSSocket`    | refused                              |
| built-in `fetch`, `https:`             | 1             | `TLSSocket`    | `fetch failed`, cause is the refusal |
| built-in `fetch`, `http:`              | 1             | `Socket`       | `fetch failed`, cause is the refusal |
| `net.connect` to `127.0.0.1:54322`     | 1             | `Socket`       | refused                              |

So the socket guard needs one hook, not two: TLS sockets inherit the wrapped method, and the HTTP agents and the
built-in `fetch` connect through it. The probe is `socket-hook-coverage.mjs`.

## E72. Oxlint 1.94.0 writes and silently honors `oxlint-suppressions.json` [X]

Asked by the same audit (finding V67-04). `oxlint --help` lists no suppression flag, but the flag exists. In an empty
directory with one file containing `debugger;` and a config that sets `no-debugger` to `error`:

- a plain run reports the error;
- `oxlint --suppress-all a.js` writes `oxlint-suppressions.json` in the working directory
  (`{ "a.js": { "no-debugger": { "count": 1 } } }`) and reports nothing for that rule;
- a later plain run in that directory no longer reports the error and prints no notice that a finding was suppressed;
- `--prune-suppressions` is accepted too.

A suppression file in a runner's working directory therefore hides findings without any sign in the output. The plan
has no Oxlint suppression file at any point, so its presence must itself be a failure, permanently and not only until
the UI cutover.

## E73. Prettier and Oxfmt on this change's own documents [X]

A rehearsal placed the change directory in a clean Linux clone of `develop` (`182eb0338`) and ran the repository's
gates on it. Nothing was committed.

- **Strict validation:** `openspec validate --strict` rejects a requirement whose text is longer than 500 characters.
  Five requirements in the first draft of the spec delta were; they were split, and the delta now has 15 requirements,
  each under 500 characters.
- **Table alignment:** Prettier 3.9.10 pads every cell of a Markdown table to its column's widest cell. The plan grew
  from 200,871 to 337,189 bytes and the council record from 84,879 to 177,326. With `<!-- prettier-ignore -->` before
  each table that would gain 1,500 characters or more (26 tables across three files), the plan is 205,767 bytes after
  formatting. The repository's ADRs already use that comment.
- **Oxfmt 0.79.0** with the planned options left seven of the eight Prettier-formatted files byte-identical, wide
  tables included, so it honors the same comment. It changed two lines in the evidence record: a code span broken
  across two lines inside a list item, which Prettier leaves at column 0 and Oxfmt indents. Both source lines were
  reflowed so that no code span crosses a line break.
- **Gates:** after those changes `openspec validate --strict`, `verify:openspec-deltas`, `prettier --check` on the
  directory and `vitest run tests/unit/docs` all passed.

## E74. Formatting the staged bytes closes the staging race [X]

Round-10 reviewer C found that a pre-commit hook which formats working-tree files and then stages them can stage an
edit the author never selected, if an editor or agent writes to the file between the guard and `git add`.
Fixture `SCRATCH\qual\fx-r12\staged-bytes` (a scratch git repository, Oxfmt 0.79.0, Windows). The prototype hook reads
each staged blob (`git cat-file blob`), formats those bytes (`oxfmt -c <config> --stdin-filepath=<path>`), writes the
result into the index (`git hash-object -w --stdin`, `git update-index --cacheinfo`), and touches the working-tree file
only if it still holds the staged content. It never runs `git add`.

- **Race case:** an unrelated line is appended to `a.ts` after the staged blob was read. The index then holds exactly
  the formatted staged bytes (`const a = { x: 1, y: 2, z: 3 };`), without the appended line; the working tree keeps
  the appended line; `git status` shows `MM a.ts`.
- **Normal case:** `b.ts` is formatted in the index and in the working tree, and is clean afterwards.
- **Ignore and type handling:** for a path matched by `.prettierignore`, stdin mode returns the input unchanged
  (exit 0); for an unsupported type (`notes.sql`) it exits 1 with "Unsupported file type for stdin-filepath".
- **Line endings:** with `core.autocrlf=true` a working file that differs from its blob only by CRLF has a different
  raw hash but the same `git hash-object --path=<file> <file>` hash as the staged blob, and `git checkout-index -f`
  writes the working file from the index with the conversion applied. The comparison and the refresh must therefore
  go through git, not through raw bytes.
- **Cost:** one stdin process per file took about 470 ms here (60 files, serial). The package's JavaScript API,
  `format(fileName, sourceText, options)`, formatted 600 small files in 86 ms in one process.
  Consequence: the staged runner formats staged bytes in process through the format adapter and stages only what it
  derived from them. A parity test must show that the adapter and the command-line formatter produce the same bytes.

## E75. The guard reaches a child whose environment was replaced [X]

The final check of plan v10 pointed out that E66 case 6 leaves a hole: a child started with an environment built from
scratch gets no preload, so "every descendant is guarded" was not true. Fixture `SCRATCH\qual\fx-r12\childguard2`
(Vitest 5.0.5, Node 24.22.3, Bun 1.4.3, Windows). The guard module now also wraps `spawn`, `spawnSync`, `exec`,
`execSync`, `execFile`, `execFileSync` and `fork` of `node:child_process` and calls `syncBuiltinESMExports()`. Each
wrapper merges the guard into whatever environment the caller passed: it appends its own `--import` to the caller's
`NODE_OPTIONS`, adds the Bun preload, and copies the refusal-log and loopback-port variables. Because the module is
preloaded into each child, a child's own spawns are wrapped too. Tests use the ordinary `node:child_process` API:

1. a child started through a named ESM import with `env: { PATH, SystemRoot }` is refused and recorded;
2. the same through `execFileSync` and through the default import;
3. a grandchild that its parent starts with another from-scratch environment is refused, and its swallowed refusal is
   recorded;
4. the caller's own variable survives, and its `NODE_OPTIONS` value is extended, not replaced;
5. calls with no options object and with options that have no `env` are guarded;
6. a Bun child with a from-scratch environment is refused.
   6 of 6 pass. No test imports a helper and no acceptance suite needs an edit. The limit that remains is a process that a
   non-Node program starts with a cleared environment.

## E76. Port-qualified `NO_PROXY` entries: Bun honors them, curl and git do not [X]

Fixture `SCRATCH\qual\fx-r12\noproxy`: two local HTTP servers, one "registered" and one "unregistered"; all proxy
variables point at a closed port.

- With `NO_PROXY=127.0.0.1:<registered port>`: a Bun `fetch` reaches the registered server and is refused
  (`ECONNREFUSED`) for the unregistered one. `curl` and `git` (libcurl) ignore the port-qualified entry and go to the
  proxy for both, so both fail.
- With the blanket `NO_PROXY=127.0.0.1`: `curl` reaches the unregistered server.
  Consequence: a blanket loopback exemption lets a proxy-aware child reach any local listener, for example a local
  database API. Port-qualified entries for the registered recorder ports keep Bun exact and keep curl and git closed.

# Part: Implementation evidence, batch A1 (added in the repository)

Entries from here on were written during implementation. Plan v11 replaced plan v10 on 2026-11-20 (E79); entries
E1 to E77 were written against earlier plans and are kept as written, including those about mechanisms plan v11
removed. Plan v11 cites the entries it relies on.

## E77. Batch A1 staffing: delegated tool drafts, by an arbiter's ruling [I]

**The flaw.** Plan section 8.2 gives batch A1 to the coordinator, and section 8.4 as ratified made the coordinator the
only writer under `tooling/quality/**`. A1 holds about a dozen separate tools, each with its tests. The coordinator is
one agent on one subscription. Twice during the ratification work a burst of work on that subscription ended in a
five-hour usage limit, which stopped the coordinator and every delegate it was waiting for. The guide's section 1
already says to keep heavy work off that subscription; as written, the plan put its heaviest tool batch there.

**The ruling** (2026-11-19). An independent arbiter (GPT 6.2 Astra at xhigh) was given sections 8.1, 8.2 and 8.4 and
the A1 rows of section 10.1 of the plan, section 1 and the A1 section of the guide, and the coordinator's
recommendation. Three options were put: the coordinator writes every A1 file; delegates draft named tools under the
shape of the existing PL-2 and FP-1 exception; delegates also edit shared files. The arbiter chose the second, for
batch A1 only, with these conditions:

- A delegate gets a packet naming its base commit, its dependencies and its disjoint paths. It writes only the tool's
  new files and new tests or fixtures. `scripts/verify/shadcn-diff.mjs` (SD-1) is the only existing file a delegate
  edits. No delegate commits to the integration branch or pushes.
- The coordinator keeps TC-1 in full; every manifest and lockfile edit, including the TC-2 patch registration and the
  VQ-1 root script; the root configs, including those of TC-3 and FM-1; `turbo.json`; `.prettierignore`; workflows
  and hooks; every registry; the UI-bridge ledger; every hash-bound record; TID-1's two test repairs with
  `test-moves/A1.json`; VM-1's `derived-records.json`; and the AP-1 inventory run before the root manifest edit.
- The coordinator reviews each contribution, has it reviewed by a model other than its author, integrates and commits
  one tool at a time in dependency order, and reruns the task's checks on the integrated tree before marking it
  verified. Controls that belong to a later batch are not A1 passes.
- The amendment is recorded here before any delegated write, and in design section 8.4, the guide's section 1 and
  `tasks.md`.

The arbiter also corrected the coordinator's brief: the ruling covers batch A1, not every Phase A tool, and the guide
reserves every registry to the coordinator, not only those two tasks share.

**Effect.** Design sections 0d, 8.2 (the A1 row) and 8.4, the guide's section 1 and the A1 heading of `tasks.md` carry
the amendment. No decision D1 to D13 changes.

## E78. Ultracite 8.3.1 ships the same anti-slop plugin; each rule crashes on its own [X]

- `ultracite@8.3.1` was published on 2026-11-19. Its `config/oxlint/anti-slop/plugin.mjs` is byte-identical to
  8.3.0's (SHA-256 `9bfb19ea9e86908fdf930103d3f1ee0825e0e0eabdf016ac54bc96ab871884c4`, 108,313 bytes), so the alias
  defect is not fixed upstream. 8.3.1 changes the core Oxlint preset and raises peer ranges, which would need the
  qualification repeated. The pin stays at 8.3.0 with Core's patch.
- With the unpatched plugin and one rule enabled at a time (Oxlint 1.94.0, `--format json`), both crash inputs exit 1
  with a diagnostic whose message begins `Error running JS plugin` and contains
  `RangeError: Maximum call stack size exceeded`, and report nothing for the genuinely unsafe line in the same file:
  `type ReadonlyBox<T> = Box<Readonly<T>>` with `no-unsafe-dictionary-type`, and
  `type Wrap<T> = Id<Readonly<T>>` with `no-known-value-widening`.
- With the patch, the same inputs report the unsafe line (`ReadonlyBox<unknown>`, and a
  `Wrap<Record<string, number>>` initializer) and nothing else, and the plugin Bun installs is byte-identical to the
  patched copy (SHA-256 `ce97104bb4e558e0f3572b1c630e1d14dd1e8ae1a8991dce52ca5d7b16845ebb`). These are the cases of
  `tests/unit/scripts/quality-antislop-patch.test.ts`.

## E79. The simplification review, the skeptic's measurements and the scope ruling [X/I]

**Why.** On 2026-11-19 the owner said the plan might be over-engineered. The plan had grown from 50 KB (v1) to 79 KB
(v5), 134 KB (v9) and 277 KB (v10), while the council's mean stayed between 8.4 and 8.8 from round 3 to round 10.
Every round had asked reviewers for gaps; none had asked what could be removed.

**Three reviews,** each read-only, each told to look only for what could go, each with a different lens:

<!-- prettier-ignore -->
| Lens | Model | Result |
|---|---|---|
| A zero-based plan written from the assignment alone, then compared | GPT 6.2 Astra, xhigh | about half of v10's mechanisms and 25 to 35% of its effort removable; four integration boundaries, no new registries, no new lint rules |
| An inventory of every mechanism, temporary or permanent | Claude Opus 5.5, xhigh | 300 mechanisms, 106 of them council additions; cut or defer 69, simplify 77; about 27% of the effort; 24 mechanisms had no stated retirement |
| What a maintainer inherits, fit with the owner's other open changes, and scope | Gemini 4 Neon, xhigh | of 32 mechanism groups keep 2, simplify 14, cut 12, defer 4; 60 to 70% of the effort; the plan built new ledgers while the owner's open pull requests retire ledgers and pins |

All three agreed on dropping the fault-patch library, the child-process network guard, the pin, proof and rebind
tooling, the custom staged runner, the second edit hook, the exception taxonomy and owner registries and the replay
verifier, and on fewer batches and shorter documents.

**The skeptic** (Claude Opus 5.5, xhigh) was then asked to show that each of 17 proposed decisions does harm or
breaks a clause of the assignment. It refuted none and attached a condition to twelve; all twelve are in plan v11.
What it measured or read:

- **`lint-staged` 17.6.0 with Core's current flags** (`--no-stash --no-hide-partially-staged`) and a writing command:
  in a scratch repository with one staged hunk and one unstaged hunk in the same file, the unstaged hunk went into
  the index. In every mode that re-stages, an unrelated file written while the hook ran was staged too, the default
  stash mode included. With `--no-stash --fail-on-changes` and a read-only command, neither happened: a clean staged
  content passed with an unformatted unstaged hunk present, an unformatted staged content failed, and the index and
  working tree were unchanged in both cases.
- **Parity of the incumbent rules.** Sampling the effective ESLint config in eight workspaces: 69 rules at `error` in
  apps, 25 in packages, 31 in `packages/ui`. Every rule name has an Oxlint 1.94.0 counterpart except
  `react-hooks/config` and `react-hooks/gating`, two rules that report nothing, and the six shadcn rules.
- **Directives.** A disable directive for a rule that is switched off is reported as unused.
  `unicorn/no-abusive-eslint-disable` reports a directive that names no rule. Oxlint 1.94.0 has no
  `no-restricted-syntax`.
- **CI.** Pull-request CI runs `turbo run lint --affected`, and `turbo.json` caches `lint` with no global
  dependencies, so a change to a root lint config would neither re-key the cache nor select a workspace.
- **Backend.** The pinned `tsrs` launcher runs whatever `TSRS_BINARY` names.

**The scope ruling** (an independent arbiter, GPT 6.2 Astra at xhigh; its first run returned without doing the task
and was run again):

- **Policy scope:** the full policy on product code and tailored profiles for tests and scripts, with a rule exempt
  from a profile only if its reason would hold in a new, clean file. **Module mocking is enforced here**, against the
  coordinator's recommendation to defer it: 1,008 of its 1,273 findings replace one of Core's own modules. A mock
  that isolates an external boundary may stay with a narrow reviewed reason.
- **Central tests:** root configuration, scripts and tooling are compiled now; central tests get strict lint-only
  programs, each with a failing and a passing control; their compile gate is a named follow-up with no error
  ceiling in the meantime.
- **Shadcn:** the six rules stay on the ESLint bridge; the legacy repair and the ledger's retirement stay with
  `integrate-design-system-lint`; the handoff reports the raw count.

The arbiter also corrected the brief: the 77% figure of E14 is a raw inventory, not a share of repairs; 57,601 (E27)
is after spacing and formatting only; and the 1,000 to 1,500 central-test errors were an extrapolation from 172
errors in one probe (E17).

**The owner's instruction:** "update the plan and proceed." Plan v11 is the result. It was not scored.

## E80. `vitest list` on Linux, before and after the two repairs [X]

At the implementation base on Ubuntu, `vitest list --json` over the repository exited 1 with no output: "No test
suite found" for `tests/unit/packages/api/missionary-directory.test.ts` and for
`tests/unit/scripts/supabase-migrations.test.ts` (E67 had recorded this on Windows). After deleting the first and
wrapping the second in one `describe`, the listing exits 0 (13,137 tests in 1,596 files, 31 s) and the 16 migration
tests run and pass with the same names. The listing names fewer tests than the unit run executes (20,314 at that
revision) and none for the migrations file itself, so a before-and-after comparison uses the test names in the
run's JSON report.

## E81. Oxlint import patterns match one depth; the port adds `/**` [X]

Oxlint 1.94.0's `no-restricted-imports` matches a pattern only at its exact path depth, where ESLint's also bans every
path below a matched one. Ported literally, the incumbent options let `motion/react/x`, `@supabase/ssr/foo` and
`payload/x/y` through: 46 of 61 probe specifiers differed between the engines on the same options. With an explicit
`/**` form added to each pattern, the two engines agree on all 4,711 specifiers tested (every import specifier in the
tree plus the probes). The tiers find no import on the tree at the PL-2 revision.

## E82. Develop added three ESLint rules of Core's own, and 4,756 findings, in one merge [X]

Merging develop at `7b0ac284b` (pull request #2734, AL-2675) on 20 November 2026 brought
`tooling/eslint-config/own-api.mjs` and `tooling/eslint-config/tenant-navigation.mjs`: three custom rules enforced at
`error`, `own-api/no-direct-call` (nine configs), `tenant-navigation/no-prefixless-navigation` (nine) and
`tenant-navigation/no-tenantless-cache` (seven). The parity generator maps none of them, because no Oxlint plugin
ports them; it records each as an unexpected gap. The same merge raised the typed finding count with every policy
rule on from 93,883 to 98,639: 3,419 more in tests, 976 in product code and 361 in scripts. Twelve pending entries
were added for rule and workspace pairs that had no finding before, and one entry was dropped as clean (833 to
844). Both effects follow from the new policy not gating lint yet: develop is written to ESLint's rules alone.

## E83. Re-measurement on develop after the pause [X]

On 1 December 2026, on Ubuntu, at develop `6cf20a1ea` after a frozen install, the pinned toolchain was unchanged
and `bun run verify:typescript-toolchain` passed. With every policy rule on, typed lint reported 146,691 findings:
34,641 in product code, 101,483 in tests and 10,567 in scripts and tooling, against 98,639 at the pause (E82) and
103,251 at `eba558d56`. `anti-slop/require-readable-spacing` alone rose by 21,748, to 65,667. With the pending list
applied, typed lint reported 136 findings: 7 from rules ESLint enforces today (five `react/purity` sites of LC-0 and
two new `import/no-duplicates` in `packages/api/src/follower-requests`) and 129 in 50 rule and workspace pairs that
have no pending entry. `lint-pending.mts` refuses such entries now that #2731 is on develop, so they are repaired, not
recorded. The verifier also reported eight clean entries. `bun run lint:query` reported the four `no-rest-destructuring`
findings in `packages/database/hooks/member-care.ts`. `typescript-programs.mts --check` and `eslint-parity.mts --check`
both reported stale records. `oxfmt --check` listed 261 files to change (223 at FM-1). `bun run verify:comments` passed
with 19,776 comments in 2,473 files. Typed lint took 25 s of wall time and 1.9 GB of peak memory.

## E84. Upstream releases and defects on 1 December 2026 [X]

Read from the npm registry, the published tarballs and the projects' GitHub releases and pull requests:

- **Releases:** Ultracite 8.3.2, Oxlint 1.96.0 and Oxfmt 0.81.0 (30 November), TSRS 7.1.0-beta.tsrs7 (1 December) and
  `oxlint-tsgolint` 7.0.2009. TypeScript's npm tags were `latest` 7.0.2 and `beta` 7.1.0-beta, with no 7.1 release
  candidate yet.
- **The anti-slop crash:** the plugin in Ultracite 8.3.2 is byte-identical to 8.3.0's (both tarballs hashed), so the
  crash of TC-2 is not fixed upstream. One reading also found 8.3.1 identical and anti-slop#60 still open; that was not
  re-checked.
- **Landmines:** Ultracite 8.3.2's Landmines preset adds `SAFETY` to its comment allow-list.
- **Coupling:**
  - Ultracite 8.3.2 requires Oxlint 1.95 or later and changes four rules of its core preset.
  - Oxlint 1.95 and later require `oxlint-tsgolint` 7.0.2008 or later.
  - Oxlint 1.96.0 renames the type-aware backend's error messages (oxc#30198), which the launcher's crash check
    matches today.
- **No change:** Oxlint still has no `react/no-deprecated`; oxc#1022 names `typescript/no-deprecated` as its
  equivalent. Its import patterns still match one depth (E81). JS plugins remain alpha and run no typed rules.

## E85. Develop between the re-measurement and the takeover [X]

From `6cf20a1ea` (E83) to `5ad471c58` (10 December 2026) develop gained 4,548 commits, 764 of them merges, of which
120 merged pull requests into develop itself; most belong to the CRM and CMS database program. Apart from #2921, which merged this change's pickup
records on 3 December, none worked on AL-2728. What they changed for this change:

- **An import ban.** `edfe6f8f9` (AL-2680, 1 December) added a `fulfilPublish` group to
  `tooling/eslint-config/restricted-imports.mjs`: only `apps/admin/src/cms/publish-endpoints.ts` imports
  `fulfilSitePublish`, tests are exempt, and the root config's later UI-layer, Payload admin, table, contract and route
  blocks ban it again. `tests/unit/cms/r5-publish-boundaries.test.ts` proves the ban through ESLint: R5e reads the
  ESLint configs and N7 lints sample text with the root config.
- **The oracles plugin.** `7240dd649` (AL-2973, 5 December) added `tooling/eslint-config/oracles.mjs`, which applies
  the recommended rules of `@tanstack/eslint-plugin-oracles` 0.0.1 to `**/tests/oracles/**/*.oracle.ts`.
- **A fourth rule of Core's own.** `core/no-comments` (AL-2751, `7f4027abf`, 22 November) predates E83, which found
  the parity record stale without naming the new rule. Regenerated, the record lists it as a fifth unexpected gap, with
  E82's three rules and `react/no-deprecated`. `verify:comments` enforces the same ban across every tree, ESLint's or
  not.
- **A package removed.** `2b0bd0a6f` (AL-2680, 3 December) deleted `packages/mock-data` and its pending entries.
- **Two checks no gate runs.** `lint:query` is declared only in the six Query workspaces, the root `package.json` and
  `turbo.json`; no workflow, hook or preflight stage runs it, and it fails on develop with the four findings of E83.
  `scripts/verify/lint-pending.mts` has no package script and no caller outside its tests and the config.

## E86. Upstream on 10 December 2026, and what the formatter upgrade changes [X]

Read from the npm registry:

- **Releases since the pins.** Oxlint 1.95.0 (23 November), 1.96.0 (30 November) and 1.97.0 (7 December); Oxfmt
  0.80.0, 0.81.0 and 0.82.0 on the same days; Ultracite 8.3.2 (30 November) is still the latest. TSRS published betas
  up to 7.1.0-beta.tsrs9 (3 December), then 7.1.0-rc.1 (6 December) and 7.1.0-rc.2 (8 December, tagged `latest`).
  `oxlint-tsgolint` is at 7.0.2009. TypeScript's tags are `latest` 7.0.2, `beta` 7.1.0-beta, `rc` 7.1.1-rc and `next`
  7.2.0-dev.20261209.1.
- **The coupling of E84 holds.** Ultracite 8.3.2 needs Oxlint 1.95 or later, and Oxlint 1.96 renamed the backend
  messages the launcher matches, so the four tools move together.

On Ubuntu at `f818d4735`, with the repository's config, Oxfmt 0.79.0 lists 293 of 9,289 files to change and 0.82.0
lists 289. The four that only 0.79.0 lists (`apps/admin/src/cms/media-endpoints.ts`,
`packages/api/src/stripe/refunds.ts`, `scripts/lib/managed-skill-compatibility.mjs` and
`tests/unit/scripts/quality-lint-launcher.test.ts`) are files 0.82.0 accepts as they stand. In a copy of the tree
written by 0.79.0, 0.82.0 lists exactly those four again. A formatter cutover at 0.79.0 followed by the upgrade would
therefore rewrite them twice; upgrading first leaves one formatting commit.

## E87. The 64 MiB report limit, and the measurement behind decision 6.1 [X]

With every policy rule on at `5ad471c58`, the launcher's JSON report is 74,688,683 bytes, with 202,576 diagnostics.
The launcher and `lint-pending.mts` read their child's output with `spawnSync` and a `maxBuffer` they set to 64 MiB
(Node's default is 1 MiB), so `lint-pending.mts --counts` and `--base` failed with `ENOBUFS`. Both now size the
buffer to `buffer.constants.MAX_STRING_LENGTH`. Two regression tests build reports over 64 MiB, 240,000
`no-debugger` findings through the real launcher and 250,000 generated diagnostics through the verifier; both
failed with `ENOBUFS` before the fix and pass after it.

For decision 6.1, the deciding agent ran typed lint over `packages/api/src`: `require-safety-comment-for-type-assertion`
reported 893 casts. Another enabled cast rule also reports 680 of them, and `typescript/no-unnecessary-type-assertion`
reports 53 more. The decider took the other 160 for type-safe widening casts and concluded that the rule adds no
check of its own.

That conclusion was wrong. An independent review of #3139 (Fable 5.2) reproduced the split and found that 51 of the
160, in 24 files, cast rows whose columns are `any` to concrete row types. For example,
`packages/api/src/shared/queries.ts:164` casts `{ id: any; party_id: any }[]` to
`{ id: string; party_id: string | null }[]`. The columns are `any` because `AdminSupabaseClient`
(`packages/database/supabase/admin.ts:6`) has no `Database` type. No other enabled rule reports these casts:
`typescript/no-unsafe-type-assertion` does not report `any` nested in properties. That rule is also still pending in
18 workspaces, and the base-ui-compliance fixtures run with typed rules off.

A fresh decider re-decided 6.1 on the corrected evidence and kept option (a): the rule stays off. Turning it back on
would only put an unchecked reason above the same `any` cast, and in `packages/api` it would report all 893 casts,
not the 51. The fix is to type the client. Issue #3142 (AL-3142) owns this known gap. Once the reads are typed, the
existing rules report each cast as unnecessary or unsafe, and the repair deletes it. Until then, new casts of
untyped Supabase rows are not flagged, so reviewers read every new cast of a query result. The rule demands a
`SAFETY:` comment, which `core/no-comments` forbids. With it off, the comment conflict that deferred the Landmines
preset is gone, so adopting Landmines is decision 6.13.

## E88. Re-measurement at the takeover [X]

On Ubuntu at `5ad471c58`, after a frozen install: typed lint with the pending list applied reports 213 findings (136
at E83); `bun run lint:query` reports the four findings of E83; Prettier's `format:check` passes; Oxfmt 0.79.0 lists
293 files (261 at E83); `verify:comments` passes; the parity record and the program inventory are stale. The
all-rules count crashed (E87).

After TK-1, at `74f7c5b5e`:

- **Counts.** With every rule on, typed lint reports 192,735 findings: 42,213 in product code, 138,115 in tests and
  12,407 in scripts and tooling (146,691 at E83).
- **Pending list.** The list falls from 833 entries to 806. 19 entries go because decisions 6.1 and 6.8 turned
  their rules off, and 8 because their rules were already clean. `node scripts/verify/lint-pending.mts --base
  origin/develop` verifies all 806 scopes.
- **Records.** The parity record lists 75 rules at `error` (E85). The program inventory, the parity record and
  `lint-counts.json` pass their `--check` modes.
- **Reasons as data.** The resolved config is byte-identical before and after the reasons became data, both with the
  pending list applied and with `CORE_LINT_AUDIT_PENDING=1`.
- **The `fulfilSitePublish` port.** Eight of the eleven tier blocks carry develop's ban (design 4.3). Three ban cases
  of `quality-lint-scopes.test.ts` failed before the port; after it, all 35 cases pass, and the tree has no
  `no-restricted-imports` finding in either mode.

The independent review of #3139 (Fable 5.2) found nothing blocking. It found the 6.1 gap (E87), and the following,
each now fixed:

- **The reasons test passed on boilerplate.** Mutations stayed green: three uncited reasons, the adaptation block
  narrowed to `apps/donor`, an unreasoned `no-console: off` inside it, a later override that turns `func-style` back
  on, and a top-level `no-debugger: off`. The test now requires:
  - each adaptation reason to cite design 4.2 or a recorded decision;
  - each override reason to cite a design section, decision, task, ADR or issue, with every design section,
    decision and task it cites defined in the change, and to explain itself in at least six words after the
    citation;
  - no reason used twice, except one series of `each()` blocks that share it;
  - exactly one block, on every source file, to carry the written adaptations and turn the parity rules off, and
    nothing else;
  - no later block to set an adaptation to any value but its own or `off`;
  - no top-level `rules`.

  Against the TK-1 head config the new test fails. Eight mutations of the new config each fail the assertion meant
  for them: uncited reasons, an undefined section, a five-word reason, a reused reason, the narrowed block, the
  extra rule, `func-style` turned back on, and the top-level rule. The description of #3139 had claimed the test
  caught boilerplate. It did not until now.

- **Untested re-bans.** Five of the six blocks that ban `fulfilSitePublish` again had no fixture that imports it:
  Payload's admin UI, the table boundary, the public-content contract, route handlers and the health probe. Each
  failing fixture now imports it. New cases cover a tooling unit test, where the import is allowed, and a helper in
  a package's `tests` directory, which is not a unit test and so is banned. E99 compares ESLint's two
  configurations on that path.
- **Package and tooling tests lacked two bans.** ESLint's test block bans `@tanstack/react-table` and the raw Twenty
  client in every unit test. Oxlint's test lift carried only the cross-app and motion bans. The lift now carries every
  app-tier ban except `fulfilSitePublish`, and the publish endpoint shares its block, so ten tier blocks remain and
  eight carry the ban. The new package and tooling test cases failed against the TK-1 head config, and no test in the
  tree imports either module.
- **Where Oxlint is stricter.** In tests under `apps/*/src/components`, `apps/*/src/features` and `apps/*/src/app/api`,
  ESLint allows `fulfilSitePublish`, while Oxlint's UI and route tiers ban it again. Design 4.3 extends those tiers
  to the `src` paths on purpose. A file in a workspace's own `tests` directory that is not a unit test is a further
  case, stricter than the workspace's ESLint configuration and equal to the root one (E99).
- **Record errors.** E87 named Node's default buffer where the code set its own, and this entry counted all 27
  removed pending entries as removed by decisions. Both are corrected above.

## E89. The explicit no-op (decision 6.14) [X]

Ultracite's core preset turns on `unicorn/no-useless-undefined` with `checkArguments: false` and turns on
`no-empty-function`. Together they reject both `() => undefined` and `() => {}`, so Core had no lawful way to write
a deliberate no-op arrow. With every rule on, `lint-counts.json` records 899 `no-useless-undefined` findings at the
TK-1 head. In the tree of the LC-0 repairs, 837 of 896 were the body of an arrow that returns `undefined`: 788 in
tests, 39 in product code and 10 in scripts, such as `.catch(() => undefined)` and `placeholderData: () =>
undefined`. Of the rest, 49 were `return undefined` and 10 were an `= undefined` initializer or default.
`no-empty-function` had 103 findings, almost all of them `() => {}`.

A fresh decider chose to set `checkArrowFunctionBody: false`. An arrow that returns `undefined` is Core's one
explicit no-op, and `no-empty-function` stays fully on, because an empty block is what an unfinished function looks
like. `no-useless-undefined` only enforces style, so relaxing its arrow option weakens no defect check. The decider
rejected two other options. Allowing empty arrows would turn off part of the one check that finds unfinished code. A
shared `noop`, or a directive at each site, would need about 940 rewrites or banned comments. The decider attached
three conditions:

- The repairs rewrite the remaining `() => {}` no-ops. The test exemption is not widened; the preset already turns
  `no-empty-function` off in test files.
- A `.catch(() => {})` rewritten as `.catch(() => undefined)` still swallows its error and stays open to a
  silent-failure review.
- Typecheck confirms `() => undefined` wherever a `void` callback is expected.

A probe through the real root config showed the result:

- `() => undefined` is clean; `() => {}` and `let last: number | undefined = undefined` are reported.
- `return undefined` is reported only in a function without a declared return type. A bare `return;` is reported by
  `no-useless-return` and by `typescript/consistent-return`. The repair for an unannotated `return undefined` is
  therefore to declare the return type.
- A promise executor is no exception. `new Promise(() => undefined)` is reported by `no-promise-executor-return`, so a
  promise that never settles needs another form.

Two cases in `quality-lint-scopes.test.ts` pin the decision. The clean twin, `() => undefined` and an annotated
`return undefined`, failed before the change and passes after it. The failing twins report exactly two
`no-useless-undefined` findings and one `no-empty-function` finding. With every rule on, `no-useless-undefined` now
reports 59 findings, down from 899. Its Factory Console pending entry is clean and is deleted (806 to 805).

## E90. The LC-0 repairs outside the React surfaces and packages [X]

The rest of LC-0 is 88 findings in apps, scripts and tests outside the React surfaces and the shared packages. A
builder of the same family repaired 82 in code and proposed directives for six. The coordinator then made these
changes:

- **The two `capabilities = []` defaults proposed for directives are removed**, like the builder's other twelve.
  The Mission Control context types `capabilities` as a readonly array, and its reducer always sets one. The two
  tests that faked a context without capabilities now grant an unrelated capability. That also proves each gate
  checks the specific capability.
- **Four directives remain.** Three lazy `require()` calls must stay lazy so that a missing reporter never fails a
  test run (`node/global-require`). One `document.cookie` write clears a reset mark in the same task that reads it
  (`unicorn/no-document-cookie`). Each directive's text states the invariant and AL-2728.
- **The no-op arrows follow decision 6.14.** Three `() => undefined` arrows the builder had changed to `() => {}`
  keep their form.

The coordinator also measured each repair by finding counts per file and per rule, at the TK-1 head and after the
repair, with every rule on:

- **The first measure** found seven new non-mechanical findings: an empty error message in a new test, three
  `pg.types` reads through the default import, an `unknown` parameter in the new media helper, one more `typeof` in
  each proxy's request-meta reader, and an unnecessary assertion.
- **Type predicates are exempt.** Oxlint's anti-slop rules exempt a type-predicate function from
  `no-unknown-parameters` and `no-runtime-typeof`: in `packages/api/src/shared/json-coerce.ts`, `isRecord` is
  reported by neither, and the functions around it are. A type guard is the parser those rules ask for.
- **The repairs that followed:** the media helper became `isAnotherOrganizationRefusal(error): error is
  AnotherOrganizationRefusal`, an `Error` whose message contains the refusal. That guard is sound in both branches.
  Each proxy reads Next's request meta through `carriesInitUrl(meta): meta is { initURL: string }`, with the same
  checks as before. The harness imports `types` by name. The test with the empty message uses half the phrase, and
  the assertion is gone.
- **The second measure** found no new non-mechanical finding and 101 fewer findings. The only increases are
  blank-line spacing, braces and `it` against `test`, which M1 and M2 fix mechanically.
- **The added lines, read one by one:** each finding on an added line was already on the line it replaced, except
  one. In `scripts/e2e/run-n2-on-proof.mts`, the default `stopped = new Promise(() => undefined)` is a promise
  executor that returns a value (`no-promise-executor-return`). `waitForQuietMachine` now takes an optional `stopped`
  and races only the pause when no stop signal is given. A new test drives that path with fake timers: the wait
  holds for each 20-second pause and ends when the load falls below the limit. The test passed on the code before
  the repair and passes after it. A variant that races a missing signal fails it.

## E91. The cohort upgrade (UP-1): two regressions, the chosen cohort, and what it changes [X]

On Ubuntu, at `a3e5f028a` (develop `5ad471c58` with TK-1 and the LC-0 repairs outside the React surfaces and
packages). A run means the launcher's typed JSON run with every rule on,
`CORE_LINT_AUDIT_PENDING=1 node tooling/quality/lint.mts --typed --format json [paths]`, with the backend of the
release under test. The measuring script sampled the resident memory of the run's process group every five seconds
and stopped the run at a cap, so a time of 5 seconds means "finished before the first sample".

**The TSRS regression.** The first attempt installed the newest releases, Oxlint 1.97.0 and TSRS 7.1.0-rc.2. A
whole-tree run ended after about six minutes with `Error running type-aware linter: "exit status: signal: 9
(SIGKILL)"`, and a separate 33-minute run recorded a maximum resident set size of 27,318,516 KiB (about 26.1 GiB).
With Oxlint 1.94.0 and rc.2 the whole tree passed the 12 GiB cap in 90 seconds. Narrowed one directory at a time on rc.2, only `tests/` passed the cap; within it only
`tests/fixtures`; within that only `tests/fixtures/base-ui-compliance`, and of that directory only its 38 root files
(its `public/` and `specs/` subdirectories finish in 5 seconds). Every other area finished in 5 to 11 seconds. Each
release of TSRS on those 38 files, with Oxlint 1.94.0 and a 6 GiB cap:

<!-- prettier-ignore -->
| TSRS | Published | Result |
|---|---|---|
| 7.1.0-beta.tsrs2 | 16 November | 228 findings, 5 s |
| 7.1.0-beta.tsrs3 | 18 November | 228 findings, 5 s |
| 7.1.0-beta.tsrs4 | 20 November | did not install |
| 7.1.0-beta.tsrs5 | 23 November | 228 findings, 5 s |
| 7.1.0-beta.tsrs6 | 29 November | 228 findings, 5 s |
| 7.1.0-beta.tsrs7 | 1 December | 228 findings, 5 s |
| 7.1.0-beta.tsrs8 | 2 December | past 6 GiB (6,157 MiB) at 41 s, no output |
| 7.1.0-beta.tsrs9 | 3 December | past 6 GiB (6,525 MiB) at 60 s, no output |
| 7.1.0-rc.1 | 6 December | past 6 GiB (6,700 MiB) at 41 s, no output |
| 7.1.0-rc.2 | 8 December | past 6 GiB (6,736 MiB) at 35 s, no output |
| 7.1.0-rc.3 | 10 December | past 6 GiB (6,871 MiB) at 36 s, no output |

Each "past 6 GiB" is the first five-second sample above the cap, where the run was stopped (tsrs9 reached it at
60 seconds): it shows growth past the cap, not by itself growth without bound. The regression entered between tsrs7
and tsrs8 and is in every later release up to rc.3. Narrowed further on rc.3 with every rule on and a 2.5 GiB cap, of
the 38 files only `ui-utilities-main.tsx` grows. The rule is `typescript/no-base-to-string`. The builder's narrowing
first named `typescript/await-thenable`, but its configurations left Oxlint's default `correctness` category on,
which includes `typescript/no-base-to-string`; with only `await-thenable` on, rc.3 is fast. With the pending list
applied, which turns `no-base-to-string` off under `tests/`, the files finish. Outside Core it reproduces with
`maplibre-gl` 6.15.0 and one expression, `String(map.getPaintProperty("points", "circle-color"))`, whose argument is
maplibre's recursive paint-property union: rc.3 passes the cap in 8 seconds, and returning the property without
`String()` finishes. A form with four map reads, that call among them, takes 3 seconds on tsrs7 and passes the cap on
tsrs8 and rc.3. An independent reproduction reduces it to an eight-member recursive union of tuples such as
`["a0" | E, "b0" | E]` passed to `String(value)`: last good 7.1.0-beta.tsrs7, first bad 7.1.0-beta.tsrs8, still bad
in rc.3. The likely cause is tsrs#1192, a port of tsgolint#1447, not confirmed by building the commits. It is filed
upstream as [oxc-project/tsrs#1359](https://github.com/oxc-project/tsrs/issues/1359).

**The Oxlint regression.** In the same runs on Oxlint 1.97.0, eight files reported `Error running JS plugin.` instead
of their findings, each with the same stack: `TypeError: Cannot read properties of undefined (reading 'start')` in
`traverse` (`oxlint/dist/lint.js:486`), called from `sourceCode.getNodeByRangeIndex`, called from the anti-slop
plugin's `isBlockLikeStatement`, `match` and `getPaddingType`, the helpers of `anti-slop/require-readable-spacing`.
The files are `apps/donor/app/(public)/(solid)/checkout/checkout-turnstile.tsx`,
`packages/ui/components/shadcn/data-table/types.ts`, `tests/unit/packages/ui/components/primitives/ui-sdk-strict.ts`
and five files under `tests/e2e/fixtures/` (`ui-sdk-web-studio-column-order.tsx`, `ui-sdk-pattern-conformance.tsx`,
`ui-sdk-shortcut-help.tsx`, `ui-sdk-sortable-list.tsx`, `ui-sdk-rating.tsx`). The launcher counts that message as a
tool failure, so those runs exited 2. An untyped run of the first three files with the UP-1 config on each Oxlint
release: 1.94.0 cannot load the config (Ultracite 8.3.2 needs 1.95 or later), 1.95.0 and 1.96.0 report findings and
no crash, 1.97.0 crashes on all three. The cause is in Oxlint 1.97.0: it adds `attributes` to the visitor keys of
`TSModuleDeclaration`, but its deserializer sets that property only when the declaration has a `with` clause, and
`getNodeByRangeIndex` skips only `null` children, so it reads `start` of `undefined`. A JS plugin that calls
`getNodeByRangeIndex` at each offset of a file holding a namespace, a `declare module` or a `declare global` crashes on
1.97.0 and not on 1.96.0. It is filed upstream as [oxc-project/oxc#30960](https://github.com/oxc-project/oxc/issues/30960),
with a fix in [oxc-project/oxc#30961](https://github.com/oxc-project/oxc/pull/30961), open when this was recorded.

**The chosen cohort.** Ultracite 8.3.2 (30 November), Oxlint 1.96.0 (30 November), Oxfmt 0.81.0 (30 November) and
TSRS 7.1.0-beta.tsrs7 (1 December): each is at least a week old, Ultracite's peer range (`oxlint ^1.95.0`,
`oxfmt >=0.71.0 <1`) holds, and Oxlint 1.96.0's peer range for the fallback is `oxlint-tsgolint >=7.0.2008`. On it:

- The 38 base-ui files finish in 6 seconds with the pending list applied, three of the crash files report their
  findings, and the whole-tree run below has no tool failure.
- The whole tree takes 62 seconds with a peak of 3,318 MiB and reports 192,101 findings, against 191,794 on the old
  cohort at the same revision.
- `oxfmt --no-error-on-unmatched-pattern --disable-nested-config --list-different .` lists 287 files with 0.81.0 and
  the same 287 with 0.82.0 (290 with 0.79.0). In a copy of the tree written by 0.81.0, 0.82.0 lists nothing, and in a
  copy then written by 0.82.0, 0.81.0 lists nothing: the two write the same bytes on Core.
- `tsrs --version` prints `Version 7.1.0-beta (tsrs 7.1.0-beta.tsrs7, microsoft/TypeScript@3e9236361fa9)`.

**What the cohort changes, rule by rule** (whole tree, every rule on, old cohort against new):

<!-- prettier-ignore -->
| Rule | Old | New | Cause |
|---|---|---|---|
| `unicorn/prefer-export-from` | 0 | 533 | turned on by Ultracite 8.3.2's preset (8.3.0's left it off); 349 in `packages/ui/components/shadcn/icons/index.tsx`; off in UP-1 (decision 6.15) |
| `eslint/no-negated-condition` | 290 | 0 | turned off by the preset; `unicorn/no-negated-condition` reports the same 290 places and keeps its 13 pending entries, so the alias's 13 entries are removed (below) |
| `typescript/consistent-type-imports` | 230 | 2 | the preset now sets `disallowTypeAnnotations: false`, so the 228 reports of "`import()` type annotations are forbidden" are gone; a value import used only as a type is still reported |
| `typescript/no-unsafe-class-instance-assignment` | 0 | 95 | a new typed rule of the preset that Oxlint 1.94.0 did not have, added to `typedRules`; all in tests; off in UP-1 |
| `typescript/no-meaningless-void-operator` | 0 | 44 | on in both presets and in the policy at `a3e5f028a`; TSRS tsrs7, like typescript-eslint 8.72.0, also reports a `void` of a value that is not a call ("it should only discard a call's return value"), where tsrs2 reported only a `void` of a call returning nothing; stays on, and the 44 are repaired in code (below) |
| `vitest/padding-around-test-blocks` | 1,408 | 1,506 | the rule reports more blocks |
| `vitest/padding-around-after-all-blocks` | 223 | 261 | the rule reports more blocks |
| `unicorn/no-unreadable-array-destructuring` | 19 | 31 | the rule reports more patterns |
| `unicorn/prefer-import-meta-properties` | 146 | 142 | four files fewer |
| `unicorn/prefer-math-trunc` | 0 | 1 | a false positive, now under a directive |
| `react/invariant` | 0 | 1 | a true finding, repaired in code (below) |
| six other rules | | ±1 or 2 each | |

Four of those last findings are not the cohort's. The +2 of `typescript/no-unsafe-assignment` and of
`typescript/no-unsafe-member-access` are in `apps/admin/app/(auth)/login/layout.tsx`, whose two `.webp` imports have
an error type until `next typegen` has written `apps/admin/.next/types`; the old cohort's tree had run it and the new
one had not. After `bun run typecheck` both rules are back at the old count, so the cohort itself reports 192,097.

**How UP-1 meets the pending-list contract** (design L5: the list only shrinks, a parity rule is never pending):

- **Rules new to the policy stay off.** `unicorn/prefer-export-from` (off in Ultracite 8.3.0's preset, on in 8.3.2's)
  and `typescript/no-unsafe-class-instance-assignment` (a rule Oxlint 1.94.0 did not have) are absent from the
  `policyRules` of `oxlint.config.mts` at `a3e5f028a`. They are off in Core's adaptation block, in one group whose
  reason cites decision 6.15; task 7.3 repairs their 628 findings and turns them on. Neither is a parity rule.
- **A rule already in the policy stays on.** `typescript/no-meaningless-void-operator` is in the policy at
  `a3e5f028a`, where `void effect()` on a function returning nothing already failed. Its 44 new findings have no
  pending scope, so each is repaired in code. Each was a `void` statement that marked a name as used, and Oxlint's
  `no-unused-vars` already exempts the names in the first four groups:
  - 14 `const _exhaustive: never = value; void _exhaustive;` checks in exhaustive switches. Thirteen lose the `void`
    line, and the `never` annotation still fails the build on a missing case. The one in `packages/api`, whose
    `noUnusedLocals` reports the binding once nothing reads it, becomes `action satisfies never;`, which fails the
    build the same way.
  - 14 names destructured beside a rest element (12 motion props in two test mocks, a run's `nodes` and `events`)
    lose their `void` lines. The ESLint config of `apps/factory-console` does not ignore rest siblings, so there the
    two are bound as `nodes: _nodes` and `events: _events`, the config's pattern for a name left unused on purpose.
  - `void _input;` and `void tenant;` (a parameter before one that is used) are removed.
  - An unread `verb` is no longer destructured, and a mock drops its unread `args` parameter.
  - Seven unused declarations go with their `void` lines: `DAY_MS`, `WEEK_MS`, `HOUR_MS`, two policy predicates of
    an acceptance test, and two unused imports; one more `void` named a function that is called elsewhere.
  - The two uncalled compile-time guards of `supabase-filter-builder-types.test.ts` are referenced by assertions of
    their parameter types.
  - The Web Studio nav rail read its rollout key in two memos only so that the key could be a dependency. The
    collection getters now take the rollout as an optional argument that defaults to the environment, as before, and
    the memos pass the three flag values and depend on them. A new case in `web-studio-feature-flags.test.ts` failed
    before this and passes after it; the nav rail's tests pass before and after.
  - A typed case in `quality-tsrs-backend.test.ts` pins the rule: a `void` of a call returning nothing and a `void`
    of a value are each reported, and a `void` of a promise is not. With the rule off, as at `e8b5c37be`, it fails.
- **Rises inside existing scopes are inventory.** The rises of the vitest padding rules and
  `no-unreadable-array-destructuring` fall inside existing pending entries.
- **One finding outside every pending scope is a false positive**, under a one-line `oxlint-disable-next-line`
  directive whose reason states the invariant and AL-2728, with a seeded violation in `quality-lint-scopes.test.ts`
  that shows the rule still fires. `unicorn/prefer-math-trunc` reports `Number.parseInt(String(value), 10)` on a
  value that is not a number, in `packages/config/pdf-studio-native.ts`. That is a parse: `parseInt` takes the
  leading integer of "12px", where `Math.trunc` gives `NaN` and does not accept an `unknown`. The seeded case is
  `value | 0` in `packages/config`.
- **The other is a true finding, repaired.** `react/invariant` reports "Expected all references to a variable to be
  consistently local or context references" on the `catch` binding read inside a state updater, in
  `apps/admin/app/(app)/pdf/page-client.tsx`. The admin ESLint config does not turn on `react-hooks/invariant`, and
  that rule of `eslint-plugin-react-hooks` 7.1.1 reports the same invariant at the same expression. The page now
  reads the message before the updater. A new case in `pdf-studio-answers.test.tsx` (a preview refused after one
  that succeeded keeps the earlier output and shows the route's words) passes before and after the repair. The
  seeded case is the same shape in a synthetic hook in `apps/admin`, and its clean twin reads the message first.
- **The alias `eslint/no-negated-condition` gives way to `unicorn/no-negated-condition`.** In the old cohort's
  whole-tree audit at `a3e5f028a` each rule reports 290 times, at the same file, line and start offset, with the
  same message, and their pending entries are the same 13 workspaces with the same task and count. Ultracite
  8.3.2's preset turns the alias off and keeps the Unicorn rule on, so the alias's 13 entries are removed and
  repairs in those workspaces still belong to the Unicorn rule's entries. A seeded negated ternary in
  `packages/config`, where the Unicorn rule has no entry, fails through the root policy with
  `unicorn/no-negated-condition` alone, which also shows the alias is off.

**The launcher.** Oxlint 1.96.0 renamed the backend's messages (oxc#30198). From the strings in its native binding:
`Error running type-aware linter: `, `Failed to find type-aware linter executable: `, `Failed to initialize
type-aware linting: `, `Failed to spawn type-aware linter from path `, `Failed to write to type-aware linter stdin: `,
`Failed to read from type-aware linter stdout: ` and `Failed to parse type-aware linter {diagnostic,error,timing}
payload: `. Five more failures of the backend's runner keep older names: `Failed to open tsgolint stdin`,
`Failed to open tsgolint stdout`, `Failed to wait for tsgolint process`, `Failed to join stdout processing thread`
and `Failed to find tsgolint executable`, the last for a Go profiling mode the launcher never asks for. A missing
backend path and a directory as the backend each print the matching
message and exit 1. Oxlint 1.96.0 prints no findings when its backend fails, so the old launcher still exited 2,
through its fallback `Oxlint failed (exit 1)`, and the existing integration cases passed. Those cases now also assert
that the fallback is not reached, and new cases test the exported `toolFailure` pattern with each message, bare and
as a diagnostic, and beside a finding. With the old pattern 24 of the 38 cases in `quality-tsrs-backend.test.ts`
failed; all pass with the widened pattern. A message quoted inside a code frame still does not match. Of the pattern
at `a3e5f028a`, `Error running tsgolint` is dropped, since Oxlint 1.96.0 no longer prints it. The five runner
messages were added after review: their ten cases failed on the first widened pattern and pass now. The launcher's
change is that pattern and its export only.

**A known protocol limitation: a truncated backend answer reads as a clean run.** The backend answers with frames of
a 4-byte little-endian length, a 1-byte kind and a JSON payload; for one file with a floating promise TSRS tsrs7
writes one 475-byte frame, and for a clean file it writes nothing. A backend that stops partway and exits 0 is
accepted as complete. The reproducer runs the launcher's `run(args, { backendPath })`, the seam of
`quality-tsrs-backend.test.ts`, with a backend that runs the real `tsrs-lint`, passes on only the first N bytes of its
answer and exits 0. For N of 0, 2 (inside the length), 5 (the header alone), 100 (inside the payload) and 474 (one
byte short), Oxlint reports one file, no findings and exit 0, in text and JSON, where the whole answer gives
`typescript/no-floating-promises` and exit 1. An empty answer is a legitimate clean result, and a cut that falls
between two frames leaves a well-formed answer, so only a cut inside a frame is detectably wrong, and only Oxlint
sees the bytes. The launcher sees Oxlint's output and its exit status, which report a success, so no pattern can
classify it, and UP-1 does not change the launcher for it. An independent review found the same at `a3e5f028a` for
a cut inside the header. No measurement here shows
the pinned TSRS writing a partial answer. Oxlint rejecting an incomplete frame as a tool failure is to be tracked
upstream.

**What UP-1 changes in the records.**

- **The pending list** goes from 805 entries at `a3e5f028a` to 789 and gains none. The 13 `eslint/no-negated-condition`
  entries went with the preset that turned the alias off (805 to 792). Three more no longer fire and are removed (792
  to 789), each with a seeded violation in `quality-lint-scopes.test.ts`: `typescript/consistent-type-imports` in
  `packages/api` and in `tests`, and `unicorn/prefer-import-meta-properties` at the root. `node scripts/verify/lint-pending.mts --base origin/develop`
  passes and verifies 789 scopes; against develop's 833 entries, none is added or widened.
- **The scope fixtures.** Under 1.96.0 with `unicorn/prefer-export-from` on, 34 fixtures of
  `tests/fixtures/quality/lint-scopes` that keep an import in use with `export const X = imported;` report that rule.
  With the rule off they pass unchanged; task 7.3 rewrites them when it turns the rule on.
- **With the pending list applied**, the whole tree reports 122 findings, the same rule, file, position and message
  as `a3e5f028a` on the old cohort (none only in one of the two).
- **The parity record** changes only its Oxlint version (1.94.0 to 1.96.0, in six places); its 75 rules map as
  before. The program inventory is unchanged. `lint-counts.json` was first regenerated with `--counts` at
  `8c80591e9`, after `next typegen`: 191,438 findings, the cohort's 192,097 less the 672 of the three rules then left
  off and the two findings then under directives, plus 15 spacing and `it` findings in the edited test files.
  Regenerated with `--counts` at `e8b5c37be` with the review's repairs uncommitted, it totals 191,436 in 1,434 rows.
  The `void` rule is on with none of its 44 left, and `react/invariant` has none. Of the 2 fewer, the nav rail's two
  `react/memo-dependencies` findings are gone (and its row in `apps/admin`), and the edits remove 8 `anti-slop`
  findings; the new test cases add 7 in `tests`, and the rollout type's inline `type` import adds one
  `import/consistent-type-specifier-style` in `apps/admin`, each inside an existing pending entry.

## E92. Records, sizing and CI coverage checked on 10 December 2026 [X/I]

Read from committed records and workflow files on 10 December 2026. The independent audits of that day reported
these figures. The author of this entry recomputed the ledger sums, the count totals, the pending entry counts, the
absent proof and the CI line numbers. The 14 baseline hash mismatches were taken from audit 2 and not recomputed by
the author; the independent review of this entry (Codex, 10 December 2026) recomputed them and found the same 14 on
11 existing paths, plus the absent proof.

- **The shadcn ESLint ledger.** Summing every rule's `count` in `tooling/eslint-config/suppressions.json` gives 1,098
  allowed findings in 84 files, at `a3e5f028a` (#3141) and at `2bb24e4c5` (#3145): `no-restyle` 870, `no-raw-colors`
  142, `no-arbitrary-values` 64, `require-static-classes` 17, `no-unknown-classes` 3, `no-inline-styles` 2. E60's
  figure was taken at the plan's base. The ledger holds allowances, not a raw lint count.
- **The shadcn upstream-review baseline is stale before formatting.** An independent audit compared the 256
  local-source, protected-source and proof hashes of `tooling/shadcn/upstream-review-baseline.json` with the git
  blobs, with the verifier's CRLF-to-LF normalization: on develop, #3141 and both LC-0 siblings, 14 entries do not
  match and one file is absent, across twelve paths. The absent proof is
  `tests/unit/packages/ui/base-ui-navigation.test.tsx`; `git cat-file -e a3e5f02:<that path>` fails here too.
- **Repair sizing.** `lint-counts.json` on #3141 (head `a3e5f028a`, measured at `5a67cfe3c`, every rule on) totals
  191,794 findings. `anti-slop/require-readable-spacing` is 91,188 of them (47.5%), leaving 100,606; `eslint/curly`
  is 15,051 and `typescript/no-non-null-assertion` 8,490. On #3145 (`2bb24e4c5`, measured at `56c06878c`) the total
  is 191,436, with spacing 91,190 and `curly` 15,051. The pending list has 805 entries on #3141 and 789 on #3145.
- **Root programs on pull requests.** In `.github/workflows/ci.yml` the `typecheck` job runs
  `turbo run typecheck --affected` on pull requests (line 227), which can select no task for a change to root
  configuration, `scripts/` or `tooling/` alone. The `test-unit` job (line 284) runs on every event whose pull
  request comes from this repository (line 285), in three shards (line 291), with no changed-path filter, and the
  CI gate needs it. `tests/unit/scripts/typescript-root-programs.test.ts` compiles the root, `scripts/` and
  `tooling/` programs, so it runs on every same-repository pull request. A fork's pull request skips `test-unit`
  and is not covered. The WP-B report of 10 December gives a one-step insertion that would cover forks; it is
  optional and not part of this change.
- **Correction to E88 and task 1.4: the counts record was regenerated, not checked.** E88 and the checked TK-1 line
  say the program inventory, the parity record and `lint-counts.json` pass their `--check` modes at `74f7c5b5e`.
  `scripts/verify/lint-pending.mts` at that revision and at `2bb24e4c5` accepts only `--counts` and `--base`; given
  `--check` it prints its usage and exits 2 (run again by the author on Windows at `2bb24e4c5`). Only the program inventory and the parity record were checked;
  `lint-counts.json` was regenerated with `--counts`. The WP-B fixes on #3139 add a `--check` mode that compares count
  rows by rule, workspace and scope. The first WP-B working tree, on `7c5db55e6`, passed `--check` against its own
  regenerated record (1,493 rows, 192,852 findings). The round-2 working tree kept the historical record, and
  `--check` returned 1 for 21 changed rows, as expected before a restamp. After the code was committed as
  `3ac39ed7c`, `--write` stamped the record from the clean tree (1,492 rows, 192,916 findings; committed as
  `c10cfaa98`), and `--check` returned 0.

## E93. The shadcn upstream-review baseline (SD-2, task 4.5a) [X]

Draft #3158 (`5fc2bd0a0`, then `097aa0f30`) reconciles the baseline. It had drifted since #2736 removed the
networked verifier from local pre-push checks. The verifier never ran in GitHub Actions.

- Each of the 14 refreshed local hashes on 11 paths traces to a merged pull request. #3032 deleted
  `base-ui-navigation.test.tsx`, so pagination, sidebar and the proof list drop that reference.
- The `item` diff digest changed for an upstream-only size (shadcn-ui/ui#12942). The `input-group` digest, reason
  and proofs changed for shadcn-ui/ui#13052; `packages/ui/components/shadcn/combobox-component.tsx` is the new
  proof. No Core input group contains a native popover element, and Core's popup content mounts through Base UI
  portals. Upstream's added nested `[popover]` condition therefore passes for every group. Core keeps its selectors.
- On 10 December 2026, against the live shadcn registry, the default networked verifier exited 1 with develop's
  record at `34f6a9d11` (#3158's base), at `Review proof docs/ai/rules/frontend.md changed`. With #3158's record it
  exited 0: 53 installed components, 54 explicit file diffs and 34 local adapters reviewed.
  The four verifier suites passed 211 of 211 tests. Of 33 GitHub checks, 29 succeeded, three skipped and one was
  neutral. All required checks passed.
- Codex reviewed the `input-group` decision and the text. Its four corrections are applied in `097aa0f30` and the description of #3158, and
  Codex confirmed them. A three-lens Claude panel found no issues with the hash refreshes, retired proof or `item`.

## E94. The performance record before cutover (PF-1, task 4.5b) [X]

Measured on 10 December 2026 at develop `bad6bc1e9` (#3152, 25,648 tracked files), before FC-1. The fresh worktree
had only a frozen-lockfile install. Machine: Intel Core i9-13900H, 20 logical CPUs, 31.3 GiB, Ubuntu 24.04.5 LTS
under WSL 3.0.5.0, kernel 6.18.58.1-microsoft-standard-WSL2. Tools: Node 24.22.3, Bun 1.4.3, Turbo 2.11.10,
ESLint 10.13.0, Prettier 3.9.10 and TypeScript 7.1.0-beta.

Each row is three consecutive runs of the public root script, in table order. Turbo cache reads and telemetry were
disabled (`TURBO_FORCE=true`, `TURBO_TELEMETRY_DISABLED=1`). Each run held the coordinator's lock after waiting
for one-minute load below 4 and five-minute load below 6. Other sessions continued. Elapsed time is wall-clock
time. CPU is user plus system time from `wait4`. Peak memory is the largest sum of proportional set size (PSS)
across the command's process tree, sampled at 4 Hz. All nine runs exited 0. The raw rows are in the coordinator's
handoff folder outside the repository.

<!-- prettier-ignore -->
| Root script | What ran | Wall time (s) | Median (s) | Peak tree PSS (MiB) | Median (MiB) | CPU (s) | Peak processes |
|---|---|---|---|---|---|---|---|
| `format:check` | `prettier . --check` | 419.7, 461.8, 420.7 | 420.7 | 928, 951, 953 | 951 | 524, 571, 534 | 2 |
| `typecheck` | Turbo, `tsc --noEmit` per workspace, `next typegen` first in four apps | 40.2, 22.8, 21.3 | cold / warm below | 2,825, 1,028, 1,175 | cold / warm below | 293, 158, 145 | 14, 13, 13 |
| `lint` | Turbo, ESLint per workspace | 109.3, 122.1, 175.4 | 122.1 | 7,914, 7,628, 7,766 | 7,766 | 708, 694, 943 | 29 |

- Typecheck was cold once (40.2 s, 2,825 MiB), then warm twice. With `incremental: true` in
  `tooling/typescript-config/base.json` and `nextjs.json`, run 1 wrote `.tsbuildinfo` files and runs 2 and 3
  reused them. Turbo's force flag leaves those files in place. Compare like runs at close-out.
- Neither Prettier nor ESLint left a cache file. Lint run 3 was slower under shared load despite passing the start
  gate. Use the lint median for the comparison.
- The record precedes TK-1, LC-0 and UP-1 as well as FC-1, so the close-out comparison also measures their effect.

## E95. LC-0 on its combined heads, and develop's drift (task 5.5a) [X]

On 10 December 2026 the coordinator built a scratch tree from the LC-0 heads: packages at `f4bcab34a` (which
holds #3141 at `72e8ed85b`), React at `43d8857e0` merged without a commit, and #3147's change at `89ca6550c`
applied as a patch. The tree has no revision of its own. On it:

- `node tooling/quality/lint.mts --typed --format json` over the whole repository, with the pending list applied,
  reported 0 findings.
- `bun run lint:query` passed all six tasks, and `node scripts/verify/lint-pending.mts --base origin/develop`
  verified 802 entries.
- That run regenerated the program inventory before checking it, so it showed nothing about the records. On
  11 December the coordinator rebuilt the same tree and ran both record checks without regenerating.
  `eslint-parity.mts --check` passed. `typescript-programs.mts --check` failed: each branch's inventory describes
  its own head, and the combined tree tracks 13 more files (5,705 against the packages head's 5,692). The inventory
  is regenerated from the merged revision, as task 5.5a requires.

On 11 December the same tree took develop's change from the stack's base `5ad471c58` to `236ddca17` (194 commits,
891 files), applied as a patch without conflicts. On that tree:

- Typed lint with the pending list applied reported four findings, all in test code develop added on 10 and 11
  December. `unicorn/consistent-assert` fires on a bare `assert(...)` from `node:assert/strict` at
  `tests/perf/browser-prefetch.mjs` lines 43 and 48 and `tests/perf/local-proof.ts` line 41; the repair is
  `assert.ok(...)`. `promise/no-callback-in-promise` fires at `tests/unit/cms/payload-database-config.test.ts`
  line 959, where a fake client calls `connect`'s callback inside `Promise.resolve().then`; `queueMicrotask` keeps
  the same timing without a promise.
- `bun run lint:query` passed all six tasks, the pending list verified 802 entries, and the comment ratchet found
  no new comment.
- `eslint-parity.mts --check` failed because develop added the oracle
  `packages/api/tests/oracles/eve-operator-only.oracle.ts`, which joins the record's oracle path lists (14 added
  lines, no rule change). `typescript-programs.mts --check` failed, as it already does on the tree without
  develop. Both records are regenerated at the merge.

#3141 holds the repairs outside the React surfaces and packages, so it makes these four when it takes develop at or
after `236ddca17`. Each later develop merge is checked the same way before LC-0 is called complete.

## E96. Parity rules the presets also turn on, and their scope [X]

On Windows, at a local merge of UP-1 (`36d042ffa`) with the LC-0 packages (`f4bcab34a`) and React (`43d8857e0`)
branches. The coordinator found the defect with a scan of the merged config that `oxlint --print-config` prints:
for every linted file it resolves each rule through the overrides in order and lists the preset rules that are off
without a pending entry or an adaptation. Repeated by the builder on the same tree: 6,557 tracked source files, 681
ignored by the root config, 5,876 linted.

**The defect.** One block turned every parity rule off for every source file, and the parity blocks turned each back
on only on ESLint's paths. Twenty-five of those rules are also on in the presets for every file: `no-array-constructor`,
`no-restricted-imports`, `no-unused-expressions`, `no-unused-vars`, `no-var`, `prefer-const`, `prefer-rest-params`,
`prefer-spread`, `import/no-duplicates`, and the `typescript/` rules `ban-ts-comment`, `no-duplicate-enum-values`,
`no-empty-object-type`, `no-explicit-any`, `no-extra-non-null-assertion`, `no-misused-new`, `no-namespace`,
`no-non-null-asserted-optional-chain`, `no-this-alias`, `no-unnecessary-type-constraint`,
`no-unsafe-declaration-merging`, `no-unsafe-function-type`, `no-wrapper-object-types`, `prefer-as-const`,
`prefer-namespace-keyword` and `triple-slash-reference`. ESLint enforces `no-unused-vars` and `no-explicit-any` only in
JavaScript, so both were off in all 5,580 TypeScript files; the other 23 were off in about 2,870 TypeScript and 265
JavaScript files, almost all under `tests/` and `scripts/`, which ESLint does not lint.

**What it hid** (untyped lint with the config's real options and the pending list applied, after the fix and
before the new entries): `typescript/no-explicit-any` 185 in root tests; `eslint/no-unused-vars` 57 in root tests
and 6 in root scripts; `prefer-const` 3 (one test, two scripts); `import/no-duplicates` 1 (a test); none in product
code, in tooling or in test files inside the workspaces; none for the other 21 rules. The ruling's figures (179, 13,
73, 9, 1 in product, 4, 1) used the rules' default options over every tracked file: the preset's `no-unused-vars`
ignores names that start with `_` and rest siblings, and the 13 script `no-explicit-any` findings are all in the
factory pack, which the root config ignores.

**The ruling** (an independent arbiter, 11 December 2026): the 25 keep the presets' scope with ESLint's paths as a
floor; the pending refusal applies only on a rule's parity paths; `prefer-const`, `import/no-duplicates` and product
findings are repaired; `no-explicit-any` and `no-unused-vars` in tests and scripts get one-time pending entries, never
in product code and never on a parity path, accepted once by a fixed list with each count as a ceiling. "Off in the
test profile" was rejected: a new, clean test can type its doubles.

**The change.** The block that applies the adaptations now turns off only the 35 parity-only rules. The vendored grid's
block moved before the parity blocks and turns every policy rule off, so the parity blocks restore exactly the
incumbent checks there, as before. The four findings were repaired (three `let` that are never reassigned, one
duplicate import). The merged configs before and after, resolved for a product file, a workspace test, a root test, a
TypeScript script, a JavaScript script, an app JavaScript file, a tooling file and the vendored grid, differ in
exactly the 25 rules and nowhere for the grid. Typed lint over the whole tree with the pending list applied ends as
before, with one finding (`no-void` in `packages/ui/components/staff-idle-limit.tsx`, repaired elsewhere), and
`verify:lint-pending` against `origin/develop` verifies 789 scopes.

**Two findings about the engine.** The pinned Oxlint 1.96.0 does not run `typescript/ban-ts-comment`,
`typescript/no-this-alias` or `typescript/triple-slash-reference` on a `.js` or `.mjs` file, though the config turns
them on there and ESLint enforces them on its JavaScript paths; `typescript/no-require-imports` does run there. The
new smoke test pins that. And the preset's `no-restricted-imports` has no options, so outside the tiers it reports
nothing: its seed fails only in product code.

## E97. Parity rules the scoped React and Next presets turn on [X]

On Windows, at the same local merge with E96's change applied. The coordinator found the rest of the
defect with a second scan of two merged configs printed by `oxlint --print-config`: the config as it stood, and the
same config with the parity-only "off" entries removed. A rule that is off in the first and on in the second for a
file is on there through a scoped preset and off only through the parity narrowing. Repeated by the builder on the
same tree: 6,558 tracked source files, 5,877 linted, the same 33 rules with the same file counts.

**The defect.** The block that turns the parity-only rules off comes after the scoped React and Next presets, so 33
parity rules that only those presets turn on were still off outside ESLint's paths:

- 17 React rules for all TypeScript in packages and tests: `display-name`, `error-boundaries`, `exhaustive-deps`,
  `globals`, `immutability`, `no-direct-mutation-state`, `no-find-dom-node`, `no-is-mounted`,
  `no-render-return-value`, `preserve-manual-memoization`, `purity`, `refs`, `rules-of-hooks`, `set-state-in-effect`,
  `set-state-in-render`, `static-components` and `use-memo`; off in 4,318 files (2,844 in root tests), except
  `exhaustive-deps` (2,847) and `rules-of-hooks` (2,844, root tests only), which ESLint enforces in every package.
- 8 React JSX rules for `*.{tsx,jsx}`: `jsx-key`, `jsx-no-comment-textnodes`, `jsx-no-duplicate-props`,
  `jsx-no-undef`, `no-children-prop`, `no-danger-with-children`, `no-string-refs` and `no-unescaped-entities`; off in
  920 files (666 in root tests).
- 8 Next rules: `inline-script-id`, `no-assign-module-variable`, `no-document-import-in-page`, `no-duplicate-head`,
  `no-head-import-in-document`, `no-html-link-for-pages`, `no-script-component-in-head` and `no-sync-scripts`; off in
  the five app config files ESLint's parity paths exclude.

**What it hid** (typed lint over the whole tree with the narrowing lifted and the pending list applied): 62 findings
in 17 rule and workspace pairs. `react/jsx-key` 7, all in one root test. The other 55 are the 16 pairs the second
amendment under L5 lists, with the same counts. The other 23 of the 33 rules, the 8 Next rules among them, have no
finding.

**The ruling** (an independent arbiter, 11 December 2026): every parity rule a preset turns on keeps that preset's
scope, with ESLint's paths as a floor; `jsx-key` is repaired now; the 16 pairs are admitted once, owned by RS-react and
RS-tests, and deleted before LC-1 merges; the repairs follow 4.5.

**The change.** The config computes the 33 from the scoped presets and leaves them out of the block that turns parity
rules off, which now turns off only `react/require-render-return` and `typescript/no-require-imports`, the two parity
rules no preset turns on. The merged configs before and after, with the pending list left out of both and resolved
for a product `.ts` and `.tsx` file in a package, a root test, an app page, each of the five app config files, a
TypeScript and a JavaScript script, a JavaScript file in a package, a tooling file and the vendored grid, differ in
exactly the 33 rules: 15 in a package `.ts` file, 23 in a package `.tsx` file, 25 in a root test, the 8 Next rules in
each app config file, and nothing elsewhere. Measured after the change, before the new entries, typed lint with the
pending list applied reported 56 findings: the 55 of the 16 pairs, each at exactly the ruling's ceiling, and the
`no-void` finding of E96. With the entries added it ends with that one finding again.

**A finding about the seeds.** The PL-0 seed of `react/preserve-manual-memoization` stays silent through the root
config in a package and in a root test, as it does in both engines (PL-0 F2), although the rule reports 4 findings in
`packages/ui`. `react/exhaustive-deps` and `react/rules-of-hooks` are on ESLint's paths in every package, so their
package seeds lie on those paths. `nextjs/no-head-import-in-document` looks for a file named `_document`. The
builder gave it no config-file seed, on the belief that no config file can be one; the second review (E98) showed
that `apps/admin/pages/_document.config.mjs` is one, and the rule is now seeded there. Oxlint parses JSX in a `.mjs`
file, so the Next seeds fail in an app config file.

## E98. PS-1 on Ubuntu, its review and the third ruling [X]

On Ubuntu, 11 December 2026, on two trees. The first is this pull request's base, the plan update at `248e49d7b`
(on UP-1, `36d042ffa`), with the change applied. The second is the combined LC-0 heads of E95 (UP-1 `36d042ffa`,
packages `f4bcab34a`, React `43d8857e0`, and #3147's change at `89ca6550c` as a patch) with the same code applied as
a patch; that tree has no revision of its own. E96 and E97 were measured on Windows at a local merge. The lint,
pending, query, test and typecheck figures of the three paragraphs below and the final count of the audit of added
lines were measured again on the final code, after the repairs that answer the second review and the check of
those repairs (both below). The count record and the program inventory were regenerated after that, from the
committed code.

**On the pull request's base.**

- Typed lint over the whole repository with the pending list applied reported 122 findings before the change and
  the same 122 after it, row for row. They are the base's own: it lacks the LC-0 repairs.
- `node scripts/verify/lint-pending.mts --base origin/develop` verified 805 scopes: the base's 786 and the 19
  one-time entries.
- `bun run lint:query` fails on this base as it does without the change: four `no-rest-destructuring` findings in
  `packages/database/hooks/member-care.ts`, which #3144 repairs and this change does not touch.
- `eslint-parity.mts --check` and the toolchain verifier passed. The typecheck passed for all 16 tasks, uncached.
- The tests of the quality tooling, every unit test that names a changed file and the three repaired test files,
  54 files: 42 files and 1,688 tests passed. Twelve real-stack acceptance files are skipped where no database is
  running; 332 tests are skipped in all, 219 in those files and 113 inside files that passed.
- The program inventory and the count record are regenerated at this pull request's head, because the change adds
  a test file and turns rules on. With every rule on, the 19 pairs hold 303 findings the record did not count
  before, when the rules were off there: 185, 57, 6 and the 55 of the 16 React pairs.

**On the combined heads.** Typed lint with the pending list applied reported 0 findings. `bun run lint:query`
passed all six tasks, the pending list verified with 805 scopes, the comment ratchet found no new comment and the
parity record was current. The 17 test files of the quality tooling passed (918 tests, 1 skipped), and the
typecheck passed for all 16 tasks. The program inventory check failed there as E95 describes: it is regenerated
from the merged revision.

**On Windows**, at the local merge of E96 with the final code, the four changed test files of the quality tooling
passed: 408 tests, and 2 skipped by platform checks those files already had.

**New code against every rule.** An audit of the lines this change adds, with every rule on and the pending list
set aside, first reported 219 findings, 52 of them outside spacing, braces and test padding, which the mechanical
passes M1 and M2 clear. Fifty of the 52 were repaired without changing what a test asserts: messages on `expect`
became lists of offenders, conditional assertions became one computed list, runtime `typeof` checks became type
predicates; the last seven, five encoding names and two `it` or `test` names, were repaired after the second
review. The audit of the final code reports 191 findings: 189 of spacing, braces and test padding, and two
`typescript/strict-boolean-expressions` findings in one expression the change moves inside `oxlint.config.mts`.
Those two are the base's own, under the `(root)` entry that RS-root owns, and its count is unchanged; a repair of
that expression was withdrawn, because it would empty an entry this pull request does not own. One repair needed a
second: with `clock` a constant in `eve-notification-delivery-deadline.test.ts`,
`vitest/prefer-mock-return-shorthand` applies to the mock that returns it, so that mock now uses
`mockReturnValue`.

**The review.** Five reviewers read the builders' complete change, as it stood before the repairs listed below,
one lens each: the config's semantics, the pending mechanism, the launcher and the repairs, the tests, and the
documents. A second agent then tried to refute each reviewer's findings. The builders were Claude Opus 5.5; the
reviewers and verifiers were Claude Fable 5.2, a different model of the same family. No model of another family was
available that day, so this is weaker than the review by another family that the plan intends, and the pull request
says so.

The config's semantics held. Between the trees before and after, exactly 58 rules change state, all from off to
on; no rule turns off on any file, no rule outside the parity record changes, the vendored grid resolves the same
before and after, and no import tier's ban list changes. The five repairs change no assertion. The 19 pairs match
the rulings, the fixed list and the pending list. Every finding below was confirmed by its verifier:

- **A deleted one-time entry could be added again**, under any `RS-` task name, because the fixed list matched rule
  and workspace only and outlived its entries. Decided by the third ruling, below.
- **Nothing automatic refused an unlisted pending entry for a parity rule outside its parity paths**, since
  `verify:lint-pending` runs in no gate before LC-1. A unit test now requires the pending list's parity-rule
  entries to be exactly the fixed list's rows.
- **The vendored grid's floor was untested**, though it now depends on block order. A test resolves every parity
  rule in the nine files, and a seeded `var` in a grid path must fail through the launcher.
- **Four more gaps in the tests** are closed: the config's own refusal to load a bad pending entry; a `--format`
  with no value; the test's resolver, which ignored the preset's own overrides; and the reading of the parity record
  from the merge base, now run against a temporary repository. One check was empty for an entry with no workspace
  and now covers it.
- **The documents overstated two things.** Thirteen of the 25 rules check syntax only TypeScript has. In about 238
  JavaScript files outside ESLint's paths they stay off through the L2 JavaScript block, where they cannot report;
  the design and the block's reason now say so. And the seeds: of the 25, with the pending list set aside, 24 fail
  in a root test, a script and a product file and 8 in a JavaScript script; of the 33, 31 failed then and 32 fail
  now (task 5.2a gives the exceptions).
- **LC-1's added check, the spec delta and the proposal** contradicted the change. Decided by the third ruling.
- **Two findings are older than this change** and go to their tasks. The pinned Oxlint does not run three parity
  rules on JavaScript files (E96; task 5.5). On Windows the launcher accepts a path typed in another letter case,
  for which Oxlint's case-sensitive globs skip every path-scoped block (task 5.6).

**The third ruling** (an independent arbiter, 11 December 2026):

- Only the 16 React entries are due before LC-1. LC-1's added check is a test that no pending entry names any of
  the 33 rules of the second amendment. The three entries of the first amendment keep their owners and are bound
  by close-out. While any pending entry names a parity rule, the parity record, or a replacement proved identical,
  stays the config's input.
- The fixed list holds only entries that are still listed. Admission matches rule, workspace and owning task; a
  row whose entry is gone fails the check; a test pins the list to the 19 ruled rows; the pull request that
  deletes an entry deletes its row.
- The spec delta, the proposal and the L5 bullet now state the rule as it is: the paths where the policy is not
  enforced never grow, and an entry is added only to list, once, the findings of a rule that was already off
  there. The ruling gives one paragraph for the requirement "No Baseline Remains" and three new scenarios. The
  validator limits a requirement to 500 characters, so the paragraph is divided among that requirement and two
  new ones, with every sentence and scenario word for word.
- `react/preserve-manual-memoization` gets its proof in the RS-react pull request that deletes its entry: a seed
  reduced from the reported component, and a run of the incumbent rule on that seed. Nine hand-written seeds, three
  by the builder and six by the coordinator, reported other hook rules or nothing. On the Windows merge of E96 the
  rule reports four findings in `packages/ui/components/shadcn/data-grid/data-grid.tsx`, at lines 666 (twice), 741
  and 751, with the pending list set aside.

**The second review.** After publication four more reviewers read the published head, `2388173e4`: the code written
since the first review, the published code as a whole, the documents against the three rulings, and every figure
against the logs. A second agent again tried to refute each finding. All were Claude Fable 5.2. The config's
semantics held again. Of 19 findings, none of them in what the config enforces, 18 were confirmed and one was
refuted: it asked to reword L5's opening sentence, which the first ruling reads as scoped and the third left as it
is. What changed in answer:

- **The pin of the fixed list was a subset check**, as the third ruling worded it, so a change that put back a
  deleted row and its entry passed the check and every test without touching the pin, which is not what the ruling
  expected of it. The pin is now exact: the test keeps the 19 ruled rows, written literally and counted, beside a
  list of the rows later changes have deleted, and the script's list must equal the first less the second. So the
  pull request that deletes a row lists it there as deleted, and putting an entry back means restoring its row in
  the script and taking it off that list. The check still accepts a change that makes all three edits; a reviewer
  sees them. The spec's scenario holds for an entry added back without them.
- **The test of the merge base's parity record** ran with the merge base, HEAD and the base ref at one commit. Its
  temporary repository now has a base branch that moves on after the change branches off, so the record at the
  merge base differs from the one at HEAD, in the working tree and at the base branch's tip.
- **`nextjs/no-head-import-in-document` can be seeded**, in a config file named `_document`. It is, and 32 of the
  33 seeds now fail through the root config.
- **The vendored grid was described too broadly.** In the nine files every parity rule ESLint enforces there stays
  an error, except `react/exhaustive-deps`; every other policy rule is off there, as L2 says, the preset parity
  rules ESLint does not enforce there among them (`typescript/no-explicit-any`, for one). The test now asserts both
  halves, and task 5.2a, L5 and the section 6 row say so.
- **Figures and wording corrected** in this entry and in the pull request's description: the Member Care findings
  are repaired by #3144, not #3143; the 332 skipped tests are not all in the 12 skipped files; the seeds of the 25
  fail with the pending list set aside; the first review read the builders' change, before these repairs; seven
  findings on added lines were not of spacing, braces or test padding. Two of the three repaired test files had no
  run on this tree and now have one, and the combined-heads run was repeated with the final code.
- **Three clauses of the third ruling were missing** from L5 and task 7.1 and are restored: the RS-react pull
  request shows the seed reporting on its own branch; if the incumbent reports it, the old seed's "both engines
  silent" pin stays; if it does not, the seed still proves the removal.

**The conditions the test titles cite.** The three rulings number their conditions C1 to C28, and titles in
`quality-parity-scope.test.ts` and `quality-lint-pending.test.ts` cite fourteen of them:

- C1: an entry for a parity rule is refused where its files overlap that rule's parity paths, and every parity rule
  is an error on a sample of each of its parity paths with the pending list applied.
- C2: the adaptation block no longer turns the 25 rules off outside their parity paths; a test or script profile
  may turn one off only as a named adaptation.
- C3: a seeded violation of each of the 25 rules fails through the root config in a root test, a script and a
  product file.
- C4: root tests and scripts stay outside the import tiers, and no tier's ban list changes.
- C5: no pending entry turns `no-explicit-any` or `no-unused-vars` off in a product file.
- C6: an entry for a parity rule never covers that rule's parity paths.
- C7: the check accepts an entry missing from the merge base only from a fixed list, within its measured count, and
  only if the merge base's parity record lists the rule.
- C9: each of the 33 rules keeps its preset's scope; a parity rule no preset turns on keeps ESLint's paths alone.
- C10: a seeded violation of each of the 33 rules fails through the root config in a package file and a root test
  or, for the Next rules, in an app config file.
- C12: the 16 React pairs are admitted by the mechanism of C7.
- C15: the rules with no findings are on at once.
- C20: admission matches rule, workspace and owning task, and a row with no entry is reported.
- C21: unit tests show a re-added entry, another owner, a row with no entry and the ceiling.
- C22: a test pins the fixed list to the ruled rows.

**The check of the follow-up.** Before the repairs above were committed, two more reviewers read them, one the
tests and one the documents and figures, with a second agent on each finding; all were Claude Fable 5.2. Of four
findings, all minor, three were confirmed and one was refuted: it asked only that the description be posted after
the push log is read, which is the order followed. In answer:

- The first form of the exact pin let the test's literal list shrink with each deletion, and so dropped the
  published test's count of 19 rows; a row the rulings never admitted could then be added with one edit fewer. The
  pin keeps the 19 rows and their count, in the form given above.
- A control test named a row that a later pull request deletes, and the merge-base test named a rule whose rows
  later pull requests delete. The control now reads only the test's own 19 rows, and the merge-base test takes its
  rule from the first row still listed.
- The sentence at the head of this entry said every figure was measured again. It now names the figures that were.

**Not checked.** No model of another family read the change. The seeds were not run on macOS.

## E99. The review threads left open on #3139 [X]

On 11 December 2026 seven threads that the review bot wrote on #3139 on 10 December were still open and
unanswered. Each was read against the documents and the source at the head of every layer: TK-1 `4d8f2ead4`,
#3141 `72e8ed85b`, UP-1 `36d042ffa`, the plan update `248e49d7b` and PS-1 `02ba9187f`. The probes below ran at
PS-1's head. Six were true of TK-1's head as written. The seventh is true of one of ESLint's two configurations.
This entry belongs to the pull request that follows PS-1 (#3181).

The plan update (#3153) had already answered three. Each is true at the first three heads and answered at the
last two:

- decision 6.7 was missing from the open decisions in section 6 of `pause-handoff.md`, and is now listed there;
- `proposal.md` named the Landmines preset a non-goal, against decision 6.13, and now says each of its rules is
  judged on its own;
- task 7.2 took a typed lint run with no finding as proof that the casts of untyped rows were repaired, and now
  requires an inventory that is checked against source.

This pull request answers the other four.

**The lock before a push** (`implementation-guide.md`, section 2, rule 2). The rule's loop,
`until flock -n 9; do sleep 30; done`, treats every failure of `flock` as a busy lock. With descriptor 9 not open
the loop was still retrying when it was stopped after five seconds. The rule now takes the lock with
`flock 9 || exit 1`. With the descriptor not open, that prints `Bad file descriptor` and exits 1. Behind a holder
that kept the lock for three seconds, it waited 2.5 seconds and then took the lock. A shell that kept descriptor 9
open held the lock against a second shell until it ran `exec 9>&-`, so the rule now says to close the descriptor.

**The checks before a push** (`implementation-guide.md`, section 3, step 4). The step left out the browser spec
that drives a changed screen and the pins, which `AGENTS.md` and `docs/ai/rules/general.md` both require. It now
names them and points to the two files.

**Fixture commits and signing** (`quality-lint-pending.test.ts`). The file's fixture commits, two at the first
four heads and three at PS-1's, did not turn signing off. With `commit.gpgsign` set and a `gpg.program` that does
not exist in the global git configuration, 8 of the file's 58 tests failed with `gpg failed to sign the data`.
The configuration came from a file under `XDG_CONFIG_HOME`. Given through `GIT_CONFIG_COUNT` it did not reach the
fixtures, because the unit setup clears git's checkout-local variables. The commits now pass
`-c commit.gpgsign=false`, as other fixture repositories under `tests/unit/scripts` do. All 58 tests pass with
that configuration and without it. No other file that the open pull requests of this change edit makes a git
commit.

**A helper in a workspace's `tests` directory** (`oxlint.config.mts`, the `fulfilSitePublish` ban). The thread
says ESLint lets such a file import the module, through `tests/**` in `tooling/eslint-config/base.mjs`, while
Oxlint's exemption reaches unit tests only. A file `packages/api/tests/unit/helpers/al2728-probe.ts` that imports
`@asym/api/cms/publish/fulfil` was written, linted three ways and removed:

- `eslint` run in `packages/api`, as that workspace's `lint` script runs it, reported nothing. ESLint takes the
  workspace's own configuration, where `tests/**` is read from the workspace's directory.
- `node tooling/eslint-config/lint.mjs` on the file from the repository root, the commit hook's command, reported
  one `no-restricted-imports` error. It passes the root configuration, where `tests/**` means the root `tests`
  directory.
- Oxlint through the launcher reported one `no-restricted-imports` error.

So ESLint's two configurations disagree on such a file, and the thread is true of the workspace one.
`eslint --print-config` gives the same split for `packages/auth/tests/helpers/session.ts` and
`apps/factory-console/tests/helpers/publish.ts`. A third check allows the import as well: the source scan in
`tests/unit/cms/r5-publish-boundaries.test.ts` skips every path under a `tests` directory. So of the three checks
that came before Oxlint, only the commit hook's ESLint run bans it. Oxlint has one configuration. It bans the
import there, as ESLint's root configuration does and as design 4.3 says, which allows the import in unit tests.
The case "a helper in a package's tests directory" of `quality-lint-scopes.test.ts` holds the ban, and no code
changes. Three workspaces have a `tests` directory at their top level: `apps/factory-console`, `packages/api` and
`packages/auth`. They hold 29 tracked source files that are not named `*.test.ts` or `*.test.tsx`. None imports
the module, so the ban reports nothing in the tree.

**Checks**, on Ubuntu, with this change on PS-1's head:

- `quality-lint-pending.test.ts` and `quality-lint-scopes.test.ts`: 103 of 103 tests pass.
- `node scripts/verify/tests-naming-changes.mjs --run` exits 0. It takes every file changed since develop: 308
  test files name 115 of the 165. Its Vitest run passed 252 files and skipped 42 acceptance files that need a
  running database, and its oracle run for `packages/api` passed 4 files. It left eleven browser specs and two
  integration tests to their own runners. None of those thirteen names a file this pull request edits. That run
  came before the last wording of this change's documents. The test files that name the files this pull request
  edits were run again on the final text and pass.
- Typed lint of the changed test file, with the pending list applied, reports no finding. ESLint reports the same
  five import-order warnings on it as on its base copy, and no error. The file belongs to `tests/tsconfig.json`,
  a lint context that no gate compiles until #2732, so no typecheck reads it.
- Whole-repository typed lint with the pending list applied reports the same 122 findings as on PS-1's head, row
  for row. `lint-pending.mts --base origin/develop` verifies 805 scopes. `eslint-parity.mts --check` and
  `typescript-programs.mts --check` pass.
- `openspec:validate` (109 items), the strict validation of this change, `verify:openspec-deltas`, the comment
  ratchet (none new) and the 331 docs tests pass.

The count record is regenerated after this entry, from the committed code.

**Not checked.** No model of another family read this change.

## E100. TK-1 on develop `e26640683` [X]

On 11 December 2026 #3139 was 373 commits behind develop and conflicted with it, because develop
had deleted `packages/graphql` (`19f9f836d`). The branch took develop `e26640683` in the merge `691cdbc52`, and its head is
now `fbb889d29`. This entry sits in #3183, the top of the stack, because the layers between have not yet taken
that head.

**The two conflicts.** Both were in lint records.

- `tooling/quality/pending.json`. TK-1 had deleted every entry of
  `anti-slop/require-safety-comment-for-type-assertion` (decision 6.1), and develop had deleted the
  `packages/graphql` entry among them. All of them stay deleted. The merged list has 786 entries. Against develop's
  814 it only loses entries, the 28 that TK-1 deleted. Against the old head's 803 it only loses the 17 of the
  deleted package.
- `tooling/quality/eslint-parity.json`. Develop's side was taken and the record was regenerated. Against git's own
  merge of the two parents it loses the deleted package and gains
  `packages/api/tests/oracles/eve-operator-only.oracle.ts`, the oracle that E95 names. The program inventory was
  regenerated from the merged tree.

**What the merged tree then needed.**

- The pending check reported `Delete clean pending entry: typescript/unbound-method (apps/donor)`. Develop's
  changes had removed that rule's last findings there: the count record at the old head holds three, and the entry
  allowed four. The entry is deleted (`333194671`), and the check verifies 785 scopes.
- `quality-tk1-scopes.test.ts` failed. It seeded a `unicorn/switch-case-braces` violation at
  `packages/graphql/operation.ts`, a scope whose pending entry TK-1 had removed. With that package's entries gone,
  the seed's clean variant reports `anti-slop/require-readable-spacing`, and the package has no tracked file left.
  The case is removed (`fbb889d29`). The other seeded cases are unchanged.

**Figures at the new head**, on Ubuntu.

- All rules on: 196,217 findings in 1,474 rows, measured at `691cdbc52`. The record before held 192,916 in 1,492
  rows at `b91c165e6`.
- With the pending list applied: 203 findings, against 213 at the old head. Seventeen left with
  the deleted `packages/graphql/handler.ts`. Develop's test code adds seven. Four are those of E95. Three are newer:
  `promise/no-callback-in-promise` at line 298 of `wp8b-3-inbound-dispatch.realstack.acceptance.test.ts` and at
  line 388 of `wp8b-3-inbound-lifecycle.realstack.acceptance.test.ts`, both under
  `tests/unit/acceptance/issue-2681`, and `vitest/valid-expect` at line 496 of
  `packages/api/tests/unit/with-operation.test.ts`. #3141 repairs all seven when it takes this head.
- The `--check` of the count record, the program inventory and the parity record passes.

**Checks.** The 13 quality and TypeScript tooling test files pass (373 tests, 1 skipped). So do the four test
files that name the changed files (98 tests), `openspec:validate` (110 items), `verify:openspec-deltas`, the
comment ratchet (none new) and the 355 docs tests. The fast pre-push profile passed. On GitHub the eight required
checks passed on `fbb889d29`.

**Review.** Claude Fable 5.2 made the merge, and Claude Opus 5.5 read the resolution independently. The review
found the resolution, the deleted entry and the removed case correct, and one wrong number in a commit message,
which was corrected before the push.

**After the push.** #3141 conflicts with its base, because #3139's branch moved. The layers above #3141 still
merge cleanly into their own bases. Each takes the new head in order after #3139 merges (section 0.3 of
`pause-handoff.md`).

**Not checked.** No model of another family read the merge. Nothing here was run on Windows.

## E101. #3147 on develop `7f94f3a91`, and what it changes [X]

Run on 12 December 2026 (UTC), on Ubuntu.

**What the request function does.** #3147's description said it fixed a failure staff could see: a sign-out
request that fails would reject, and the Sign out button would then do nothing. `signOutOnServer`
(`packages/auth/client-signout.ts`) cannot produce that. Its whole body is inside one `try`, and its `catch`
returns `{ ok: false }` with a message. A temporary test called the real function with the request rejecting, with
the request throwing, and with a 500 answer whose body is not JSON. It resolved `{ ok: false }` each time. The
file is the same at #3147's old base (`5ad471c58`) and on develop, and the dialog already shows an unconfirmed
sign-out with a retry. So no failed request reaches the rejection handler unless that function changes. The
handler also receives a throw from the code that runs after the request. None is known; on develop it would be an
unhandled rejection. What LC-0 needs from #3147 is its other part, the `eslint/no-void` repair.

Decision 6.17 is unchanged: a pull request of its own. On 12 December the coordinator put the alternative to the
owner, to fold the lint repair into #3143 and close #3147, and had no answer when this was written. The row of
6.17 in `pause-handoff.md`, the list in `design.md` and the proposal now say what the pull request holds, and so
do #3147's title and description.

**The merge.** #3147 conflicted with develop in `packages/ui/components/staff-idle-limit.tsx`, because #3178 had
changed the same handler. Develop's handling of the result is kept, inside the inner function #3147 added. Its
failure branch now calls the helper that the rejection handler shares, and does what it did. The rejection
handler writes nothing once the page is gone or the session has ended, as develop's result path does. The new
head is `c692ffa11`, with develop `7f94f3a91` merged in.

**Checks at that head.**

- The unit case fails on develop's component (1 failed, 58 passed, with an unhandled rejection). That run was
  taken during the merge, before the case was renamed; its body did not change. With the change the file passes
  (59 of 59). A mutant whose rejection handler does nothing fails the case.
- The six unit test files that mention `staff-idle-limit` pass (160 tests). `tests-naming-changes.mjs --run` ran
  five files (158 tests).
- `bun run test:e2e:staff-idle-limit:production`, the command of the spec's CI step, passes 7 of 7.
- ESLint under the workspace configuration and under the root one, the `@asym/ui` typecheck and Prettier are
  clean.
- The new policy on the two files, against develop's two: with the pending list applied 1 finding becomes 0 (the
  `no-void`), and with every rule on 289 become 288. No other row changes.
- The fast pre-push profile passed.
- On GitHub the eight required checks passed on `c692ffa11`, and the `instant-nav` job's run of the browser spec
  passed 7 of 7.

**Review.** The class is High, because the component signs staff out on idle. Two Claude Opus 5.5 agents read the
resolution before the push, one independently and one to break it. Neither found a regression. A third confirmed
a form without the guard in the rejection handler and named one moment where the guard matters: a rejection while
the dialog closes after the session ended. The guard was put back. Its final wording, the same condition written with
braces, was not read again by an agent; the checks above were run on it. On GitHub the repository's automatic
Codex review ran on `c692ffa11` and reported no findings, and the review bot opened no thread.

**Not checked.** No delegate of another family was briefed on it: the Codex review above is the automatic one.
Nothing here was run on Windows.

## E102. LC-0 after integration and the TypeScript coverage check [X/I]

In a local Linux run on 12 December 2026, `git merge-base --is-ancestor` confirmed that `a3fd593cf2` contains #3139
(`28e2751f86`) and #3202 (`da515a51e1`). The latter integrated #3141, #3143, #3144, #3147, #3145,
#3153, #3158, #3181 and #3183. The records in `96766528bf` measure `a3fd593cf2`.

- `node tooling/quality/lint.mts --typed --format json` checked 5,925 files under 724 rules at each code revision.
  It exited 1 at `3c51e1e908` with 58 findings and 0 at `a3fd593cf2` with no diagnostics. The eight changed
  source and test paths went from 1,519 to 1,459 findings with `CORE_LINT_AUDIT_PENDING=1`. No count rose
  for any file and rule. The operator tests rejected a short-circuiting flag union and a missing paragraph
  separator. Both SQL tests lost their expected finding when a code point walk replaced UTF-16 indexes.
- `node scripts/verify/lint-pending.mts --write` recorded 198,225 findings in 1,397 rows with all rules on.
  `--check` matched. `--base origin/develop` verified 787 scopes against `3c51e1e908`. The list was unchanged.
  `node scripts/verify/eslint-parity.mts --check` passed. `bun run lint:query` passed all six tasks uncached.
- `node scripts/verify/typescript-programs.mts --write` and `--check` passed. The inventory grew from 5,748
  files at `9668918df0` to 5,752 across 29 programs. Of these, 2,737 compile under `typecheck`, 31 compile
  separately, 2,870 have only a lint context, four are negative fixtures, three are evidence and 107 have a
  named reason for belonging to no program. The 19 additions and 15 removals account for the change.
  No retained file changed class.
- `bun run verify:typescript-toolchain` confirmed 14 product workspaces on 7.1.0-beta, classic 6.0.3 and TSRS
  7.1.0-beta.tsrs7. `bunx vitest run tests/unit/scripts/typescript-{programs,root-programs}.test.ts` passed
  18 cases. The earlier tests accepted an index with four unowned paths. The new test rejected each extension
  (`.ts`, `.tsx`, `.mts`, `.cts`) and accepted the actual index, including two import-only declarations.
  The `test-unit` matrix runs this check without comparing snapshots. It also compiles all three root programs
  on same-repository pull requests regardless of which workspaces the affected filter selects.
- `bunx vitest run tests/unit/scripts/quality-{parity-scope,lint-pending,lint-launcher,antislop-patch,tsrs-backend,query-bridge}.test.ts tests/unit/scripts/{typescript-toolchain,format-source,formatter-policy,formatter-generators}.test.ts`
  passed 506 cases, including 413 in the first three suites. This run covers one platform. Task 2.6 records the
  separate Windows run at `da6acec45`.
- `git diff --exit-code 6521e616af HEAD -- tooling/shadcn/upstream-review-baseline.json` exited 0 at
  `a3fd593cf2`. The integrated baseline includes the alert-dialog update relative to #3158. The live check
  on the immediate parent of FC-2 remains required.

## E103. Reproducible Admin image types and compiler review [X/I]

On Ubuntu on 12 December 2026 the independent review of #2731's active compiler work at `3c51e1e908` found
no blocker in the compiler pins or root programs (decision 6.9). It identified stale inventory counts, the
lack of a per-file gate and an overstatement of affected-workspace coverage. E102 records the ownership check.
The five cache experiments in VR-6 and the separate root, script and tooling controls in VR-7 still need proof.

A fresh frozen install at `27d40fc3cb` reproduced the 198,225 findings of E102. After Admin ran `next typegen`,
four disappeared from the sign-in layout. The two WebP imports had lacked Next's image declarations. Importing
`next/image-types/global` from a tracked Admin declaration makes those types available before generation.
The native compiler fixture excludes generated declarations. It failed with TS2307 before the change and now
accepts the string URL and rejects only the numeric consumer with TS2322. All 31 toolchain tests passed in
both environments.

At `a902e48739`, `node scripts/verify/lint-pending.mts --write` and `node scripts/verify/typescript-programs.mts --write`
produced the records in `33f69a236c`. Both passed `--check`. The lint counts also matched in an independent
checkout without generated Next declarations. The only count changes were two fewer unsafe assignments and
two fewer unsafe member accesses in Admin. This leaves 198,221 findings in 1,397 rows with every rule enabled.
The only new program member was the declaration itself, for 5,753 tracked TypeScript files, 2,738 compiled
by the main typecheck. `node scripts/verify/eslint-parity.mts --check` passed. With pending scopes applied,
`node tooling/quality/lint.mts --typed --format json` checked 5,926 files under 724 rules with no diagnostics.

At `33f69a236c` the coordinator reran `bun run verify:typescript-toolchain` and the ten Vitest suites in E102.
All 507 cases passed, including the added image control. `node scripts/verify/lint-pending.mts --base origin/develop`
verified 787 scopes against `3c51e1e908`. `bunx turbo run lint typecheck --filter=@asym/admin` and
`bun run lint:query -- --force` passed all 13 and six tasks respectively, with no cache hits.

## E104. Compiler invalidation and the root unit gate [X]

The review of #3211 identified an overstatement in task 3.4. The earlier TS-3 probes used a direct Turbo task.
Today's same-repository pull requests rely on `test-unit` when no workspace is selected. The compiler version
freeze in decision 6.16 leaves verification in scope.

On Ubuntu at `980894306a` with Bun 1.4.3, Node 24.22.3 and Turbo 2.11.10, a disposable checkout ran
`bun run typecheck --cache=local:rw --cache-dir=<private-cache> --concurrency=3 --summarize`.
The first run executed all 15 tasks and the second hit all 15. Each probe changed one input or the compiler
cohort and restored it before the next probe. Filtered controls hit all 11 tasks for `@asym/missionary-app`
and all 10 for `@asym/donor`. No run forced a cache miss.

<!-- prettier-ignore -->
| Input changed | Observation |
|---|---|
| Optional string member on `Task` in `packages/lib/hooks/use-tasks.ts` | Missionary, which imports that type, reran and passed. All 11 tasks missed. |
| Enable `noErrorTruncation` in `tooling/typescript-config/base.json` | The root and Donor tasks reran. All 10 missed and passed. |
| Optional boolean member on `DocumentCutoverAssessment` in `packages/api/src/document-cutover/types.ts` | `scripts/document-cutover/assess-document-cutover.ts` imports this type. The root task reran, and all 10 tasks in the Donor run missed and passed. |
| Replace Donor's `/api/auth/activity` exports with a `GET` returning a number | The Donor task ran `next typegen`. The generated validator rejected the handler with TS2344 and the public command exited 2. Restoring the route gave 10 hits. |
| Roll back the native alias, 14 product pins, lockfile and verifier expectation to 7.0.2 | The frozen install and version verifier passed. All 15 tasks missed and passed. Restoring 7.1.0-beta and reinstalling frozen gave 15 hits. The classic API stayed on 6.0.3 and TSRS stayed on 7.1.0-beta.tsrs7. |

For VR-7 append `export const coreProgramControl: string = 42;` to one file at a time and restore it after
each run. At `oxfmt.config.mts:14`, `scripts/verify/typescript-programs.mts:672` and `tooling/quality/lint.mts:445`,
the public typecheck missed its cached root task and exited 2. In each case
`bun run test:unit tests/unit/scripts/typescript-root-programs.test.ts` exited 1 with the same TS2322
at the seeded line. Only the matching program failed. After restoration all four tests passed and the
public typecheck hit all 15 tasks.

A second compiler trial isolated the pin from the verifier edit. After checking the 7.0.2 installation,
restore the verifier before running the Donor filter. The only differences then were the 15 manifests and
`bun.lock`. All 10 tasks missed and passed. Reinstalling the original frozen tree returned 15 of 15 hits.

A focused replay of the CI matrix used `CI=true bun run test:unit --shard=1/3 tests/unit/scripts/typescript-*.test.ts`.
The filter offered four files to Vitest, which selected two including the root compiler suite. Each independent
seed failed exactly one of 15 tests with the same diagnostic, and restoring the files passed 15 of 15.
A single-file run with three shards is invalid and was excluded. These negative runs were local. The hosted
workflow runs its full matrix on the clean change. Confirm that run on the final head before checking task 3.4.
The public lint gate still uses the incumbent cache policy until LC-1.

## E105. Three hosted compiler controls on #3211 [X]

The [first unit shard of run 49006146367](https://github.com/Asymmetric-al/core/actions/runs/49006146367/job/150734092877)
checked the test merge of `9d4df88a2a` into `3c51e1e908`. A temporary step in that job repeated the three
VR-7 controls of E104 separately before the ordinary unit run. For each file, `bun run typecheck` with a
private local cache exited 2 and `bun run test:unit tests/unit/scripts/typescript-root-programs.test.ts`
exited 1. Both commands had to report TS2322 at the injected assignment. The job confirmed the exact positions
`oxfmt.config.mts(14,14)`, `scripts/verify/typescript-programs.mts(672,14)` and `tooling/quality/lint.mts(445,14)`.

The step restored each file and checked its bytes with `cmp` before the next case. The normal
`bun run test:unit --shard=1/3` then passed 11,062 tests with 57 skipped. The temporary step was removed.
The workflow once again matches `3c51e1e908` byte for byte. Task 3.4 awaits all three hosted unit shards
on the head without the probe.

## E106. The sixteen temporary React scopes [X]

On the integration branch the launcher checked all sixteen PS-1 pairs under the applied policy. Each control pairs
a known violation with a clean example in the same workspace. Before deleting the last database entry
and matching admission, exactly two tests failed. One found the leftover admission and one found the
silent violation. Both suites then passed all 361 tests. The verifier accepted 771 scopes against
`5dab24b101`. Only the three earlier, non-React admissions remain. The public lint and formatter commands remain unchanged.

The reduced memoization case in `tests/unit/scripts/quality-parity-scope.test.ts` comes from
`packages/ui/components/shadcn/data-grid/data-grid.tsx` at `3c51e1e908`. The scroll ref, row model,
virtualization hook, conditional row mapping and selection callback reproduce the dependency error.
On the original seed the package-path launcher reported `react/preserve-manual-memoization` by rule URL.
From `packages/ui`, the same input through
`bunx eslint --stdin --stdin-filename components/shadcn/data-grid/data-grid.tsx --rule react-hooks/preserve-manual-memoization:error --format json`
reported one error at line 20. Both commands exited 1. Adding the selection setter to the dependency list
cleared both. The grid test also checks that changing the callback keeps the editor mounted and invokes
the new callback on the next keyboard activation. Adding that callback to the column dependencies
remounted the editor and failed the test. This closes PL-0 F2. The earlier silent control stays in place. The setter is stable and including it leaves the callback behavior unchanged.

The repairs keep query keys, sort order, keyboard behavior, request cancellation, form validation and
the existing storage owners. The following controls changed the initial implementation.

- TanStack DB binds a collection ID before the render commits. Both grids failed a suspended sort and
  retry when the new allocation reused a derived ID. The grid reuses the stage by fingerprint,
  but new allocations receive their own TanStack IDs. The two interrupted sorts now finish. The test
  programs target ES2022, so their deferred operations use the typed Promise constructor.
- A task response queued just before midnight could be processed the next day. The new control failed
  with the time captured at enqueue. The hook samples the shared local calendar for the changed task
  list. A filter-only render still leaves the counts unchanged. The clock and task batch passed 142 tests.
- Both analyzers treated the stable context view as a new component. The view slot now renders a
  module-level component. Replacing the home address on the mounted notice keeps the same focused
  Reload button and does not request another reload. No rule was disabled.
- The component baseline in `3bbe8ff671` reconciles eight local hashes for the responsive hook, map,
  numeric form and two proof files. The three changed upstream diffs cover carousel subscription cleanup,
  visible tooltip indexes and Select trigger naming. No preview changed. The live
  `node scripts/verify/shadcn-diff.mjs` check passed for 53 installed components, 54 explicit file diffs
  and 34 local adapters. It must run again immediately before FC-2.

### Document authority

The initial checkout decision precedes child effects. Moving all checks into a passive or layout effect
let a stale checkout read a saved payment. The committed implementation carries the enclosing session
through context for initialization, including a browser wrapper with no cookie. A stale render withholds
both the tab payment and the shared gift snapshot. The previous screen read the shared gift snapshot during
stale initialization. The new guard prevents that read. Retirement still clears the outgoing owner's data only.

**Decision under L5 and §4.5.** A discarded render cannot retire the current document solely
because it carried a conflicting server signal. This applies to a proposed scoped replacement and
an unscoped page. It assumes no actual browser identity change or server refusal. The first scoped
render still fixes the tenant and segment. A confirmed change of person, a refusal or a committed
conflict still retires the document permanently, including across remounts.

WP2 §5.2 in `docs/audits/core-crm-cms-database-target-architecture.md` fixes one scope per document.
ADR 0174 clause 7 requires a deliberate switch before a new scope is shown. An abandoned render
has shown no new scope. The previous implementation could reload the live page even when the
browser session had not changed. Keeping that behavior through a lint override would preserve an
unnecessary reload and the render-time write that caused it. The unscoped suspension test failed
on the old implementation. While authority is withheld, checkout hides the guest and hand-off
options and reads neither saved payment snapshot. This prevents an old page from offering an
action based on another person's state.

The first insertion marker was enough for incoming effects. It missed outgoing layout cleanup when
the child, the entire keyed provider or a nested provider changed. Two keyed controls reproduced a 200
instead of the required 401. Delaying scope lookup until after commit then failed three more controls.
The address and mutable inputs could change before dispatch, and an incoming nested conflict could still
allow a send.

The OpenSpec review of the integration branch identified a gap in the deferred check. In
`unscoped-session-document.test.tsx`, retiring the document between capturing a request and sending it
let three queued requests reach the test transport. The correction checks retirement and dispatches in
the same continuation. All three requests now return 401 and the transport receives zero calls.

A separate jsdom probe mounted a matching `DocumentScopeProvider` under `SessionDocument`.
It repeated the queued-request check, then separately rendered a conflicting scoped provider and
a suspending sibling under one Suspense boundary. With the live cookie unchanged, discarding the
suspended tree preserved the original scope. Changing the cookie and firing focus during suspension
retired the document and requested one reload. All three cases failed on the tree of `b2c20613d6`
and passed on `100ef1b81a`. This was a temporary verification fixture.

The wrappers decide scope once and construct the request with its headers and body at call time.
For a session-bound document, transport waits until the commit can cancel a conflicting send.
The final check reads only the two retirement flags. Neither a later page address nor a second cookie read supplies
authority. Invalid paths still throw synchronously, and a malformed Request still rejects its promise.
The same-session controls require one send for each of Core's own API, Web Studio REST and a Payload
server action, with unchanged request body, tenant, assignment and generation even after the address
and inputs change. Conflicting replacements reach none of the three transports.

### Compiler verification carried forward

[Run 49007291172](https://github.com/Asymmetric-al/core/actions/runs/49007291172) passed all three
ordinary unit shards on the clean #3211 head `1855929b06`. E105 exercised each failure through a focused
Vitest command in a hosted job. The separate local shard trial used a file filter. Neither demonstrated
each negative case under the full hosted shard selection. TS-3 stays open for that part of VR-7.

### Integrated measurements

The source revision was `100ef1b81a` on Ubuntu after merging #3215 at `b2c20613d6`.
`node tooling/quality/lint.mts --typed --format json` checked 5,927 files under 724 rules with zero
diagnostics after the pending policy was applied. `node scripts/verify/lint-pending.mts --base b2c20613d6`
accepted 771 entries, down from 787. The fixed admission list has three rows left. The two parity and
pending test files passed all 361 cases in the integrated run.

The sixteen removed pairs covered 55 findings. Twelve pairs belonged to five packages and four to tests.
With `CORE_LINT_AUDIT_PENDING=1`, the typed JSON comparison used 55 existing source paths on the base
and 56 on the branch, including the new grid staging hook. The totals fell from 2,571 to 2,421 with no
increase for any file and rule. On changed lines the cookie fixture, numeric field check, declaration
order and pixel match warnings also occurred on the corresponding original lines. The remaining
changed-line findings were spacing and braces. No disable or rule override was added.

`node scripts/verify/lint-pending.mts --write` recorded 198,048 findings in 1,381 rows across the tree
with all rules enabled. `node scripts/verify/typescript-programs.mts --write` classified 5,754 tracked
files across 29 programs. Both commands passed with `--check`, as did
`node scripts/verify/eslint-parity.mts --check`. The all-rules totals still include migration work.

### Verification and review

The integration run covered 251 Vitest files with 4,290 passes and two opt-in skips. Running
`CORE_ESLINT_PARITY=live bunx vitest run tests/unit/scripts/quality-eslint-parity.test.ts`
passed all 141 cases, including both skips. The D17 and D19 donor form probes passed all five
cases with their own Vitest configs. All 22 uncached lint and typecheck tasks and six serial
Query bridge tasks passed. The changed controls passed `bun run lint:ui` and the live shadcn check.

On the corrected request code, 441 database-package tests and 113 focused request and boundary
tests passed in overlapping runs. The 85 files naming the four changed paths also passed
all 1,604 tests on the delivery tree. `bunx vitest list` across the 25 changed test files returned
208 names on the base and 237 on the repaired tree. The only removed name described four test
exceptions. Its replacement requires all four violations to fire under the normal policy.

The local Chromium runs used the hermetic demo fixture. On the delivery tree, 19 Admin cases
passed against a migrated and seeded disposable PostgreSQL instance. Two Missionary cases and
six donor login, request and checkout cases passed. The earlier integration run also passed
43 standalone component cases and 14 Missionary workspace cases. Both Settings viewports in
`ui-sdk-real-apps-portals.spec.ts` expected a whole profile after a surname edit. Both also
failed on the unchanged merge tree of #3215. The approved partial updates in `bc85c93afd`
send only the edited field. Applying the test-only patch `bab6e6013d` from #3214 to a temporary
copy passed both viewports without retries. That correction stays with #3214. The synthetic
checkout run skips the mutually exclusive verified-session case.

GPT 6.3 Astra and Claude Opus 5.5 reviewed the integration independently at xhigh effort.
The OpenSpec review found the queued-send gap. Opus confirmed the fix on the four-file patch.
The delivery commits group each hash with its protected source or test. The resulting Git tree
`4002e90ba7263b9d62236ee365436476365ba1a7` matches the corrected integration tree.

## E107. React parity fixtures and grid identity on #3216 [X]

At `2663d87fc3`, the grid test renders `useGridStaging` directly. A repeated fingerprint keeps the
collection and its row. Changing from A to B and back to A yields two empty replacements and three
distinct IDs in total. Three temporary variants failed the new test independently. They recreated
the collection on an unchanged fingerprint, kept it after a change or used the fingerprint as the ID.

The E106 seed and React controls moved to `tests/fixtures/quality/react-parity.ts`. Comparing the
evaluated catalog with `5c3209d2b3` found identical strings and workspace lists for all nine rules
and sixteen pairs. `quality-parity-scope.test.ts` still launches the violations and clean controls
together with the other scoped seeds. ESLint still reported the reduced case at line 20 and
accepted the corrected dependency list.

The seven focused Vitest files passed 480 tests. The four changed TypeScript files passed the
native compiler with a temporary configuration extending `tests/tsconfig.json`. Typed lint with
the pending policy applied checked 5,928 files with zero diagnostics. The inventory gained one
central test fixture, bringing it to 5,755 files in 29 programs. All 1,381 rows in the all-rules
report matched E106, with 198,048 findings in total.

After #3214 landed at `2e9d512a57`, the integration at `f5d2276745` matched the predicted merge
tree. The three shared task files each lost only the retired field. Both comment reductions survived.
The 27 focused Vitest files passed 642 tests. The Kanban pickup case emitted two React insertion
effect warnings. An isolated run with the board and test from `2e9d512a57` reproduced both.

All 22 Chromium cases in `tests/e2e/ui-sdk-real-apps-portals.spec.ts` passed without retries.
They included the donor Settings and Missionary composer checks at 375 and 1280 pixels.
The Settings correction now comes from develop, with no local patch.

Repeating the E106 checks on Ubuntu with Bun 1.4.3 and Node 24.22.3 gave zero applied diagnostics
in 5,929 files. The pending verifier accepted 771 scopes against `2e9d512a57`. ESLint parity and
both generated records passed `--check`. The inventory covers 5,756 TypeScript files in 29 programs.
With every rule enabled, the 57 changed source paths had 2,421 findings, unchanged by file and rule
from E106 with zero in the new fixture. The repository total after integrating #3214 was 198,157
findings in 1,382 rows. The remaining repairs are still open.

## E108. Formatter wiring on Linux (FC-1 and the formatter half of WF-2) [X]

At `71fe246146` on base `3c51e1e908`, `bun install --frozen-lockfile` checked 2,008 installs across 2,304 packages.
With the two stale root links from the previous install removed, a repeat frozen install left no root Prettier
resolution. `bun why prettier` lists three consumers (`@react-email/render`, `@tanstack/create` and
`json-schema-to-typescript`) and Ultracite's optional peer. The only direct call left in tracked source is
historical evidence in `docs/qa/admin-workspaces-hillclimb`. No caller loads it in the active toolchain.

The following command passed 305 tests in 15 files, including 74 edit-hook tests and six real Git hook tests.

```bash
bunx vitest run \
  tests/unit/format-gate.contract.test.ts \
  tests/unit/scripts/{pre-commit,ci-preflight.contract,agent-hooks,delete-comments}.test.ts \
  tests/unit/scripts/{format-source,formatter-generators,formatter-policy,managed-skill-compatibility}.test.ts \
  tests/unit/scripts/{skill-refresh-transaction,taste-charts-adapter,openspec-contracts}.test.ts \
  tests/unit/cms/payload-import-map.test.ts \
  tests/unit/scripts/{shadcn-diff-inputs,verify-skills-sync-drift}.test.ts
```

The old hook accepted a partially staged addition whose working copy was formatted and a save during lint.
The new hook refused both by name and preserved the index and working bytes. A rename ran tasks, empty and
deletion-only stages ran none, and formatting and lint failures stopped the commit. Oxfmt 0.81.0 rejects
`--write --list-different` together (exit 1). The edit hook compares bytes around one write and keeps the
ESLint report. Codex users review and trust the updated project hook in `/hooks`.

Before the record update, `bunx --no-install oxfmt --no-error-on-unmatched-pattern --disable-nested-config --list-different`
listed 295 paths (exit 1). FC-2 must be produced again on the integrated parent. Its replay, the final checks
on that revision and Windows qualification are separate from these results.

## E109. Integrated formatter checks before the mechanical pass [X]

The formatter branch integrated develop `cdd69030b1` after #3218. At `65bef3f3d6` on Ubuntu and
Windows, Node 24.22.3 and Bun 1.4.3 used the frozen lockfile, Oxfmt 0.81.0 and classic TypeScript
6.0.3. The root no longer resolved Prettier. The fifteen-file command in E108 passed 312 tests
on Ubuntu. Windows passed 138 tests in the format gate, pre-commit, fast preflight and agent hook
suites plus 22 in the comment removal, formatter policy, source and generator suites.

The staged hook checks the full cached diff, including files taken unchanged from the other parent
of a merge. A temporary repository with an unrelated `package.json` on the module search path
accepted an unformatted file with `--config package.json`. Passing the absolute repository path
made the case fail as required and kept the original index and working copy. The suite also covers
an untracked nested configuration, a partial addition, a rename, a deletion, an empty index,
a tool failure and a save during lint. The normal commit printed the factory's task receipt.
When a file disappears before or after Oxfmt, the edit hook still reports the other changes and
lints the surviving files. A change to the formatter adapter now selects the dependent render checks.

On Ubuntu, `node tooling/quality/lint.mts --typed --format json` reported no findings across
5,933 files with the pending list applied. `node scripts/verify/lint-pending.mts --base cdd69030b1`
accepted 771 scopes. With every rule enabled, findings on the nine changed scripts and tests
fell from 568 to 520, with no increase per file and rule. The repository count was 198,144
across 1,382 rows. The inventory classified 5,759 TypeScript files in 29 programs.

A separate Windows editor probe at `e52b0de99b` confirmed the workspace settings but opened in
Restricted Mode. That run cannot establish active Oxc feedback, format on command or the selected
TypeScript server. Live editor and harness verification remains with WF-7.

## E110. Mechanical formatting pass, independent replay and final verification (FC-2) [X]

Before running the mechanical pass, the live shadcn upstream review passed on parent `ff88642247`
(tree `7a55e5a392`, base `cdd69030b1`): 53 installed components, 54 explicit file diffs, 34 local
adapters reviewed and 4 owned toolkit directories outside the stock registry (exit 0). Both Linux
checkouts and the Windows standalone checkout independently selected the same 292 files for
formatting, with no root Prettier resolution on clean frozen installs.

Within the coordinated develop window, `7f1439f1e9` applied the repository Oxfmt pass and derived
record refreshes (337 files: 292 formatted directly, 42 skill mirror copies via `bun run skills:sync`,
13 skill audit `treeHash` updates, one local shadcn hash refresh for
`packages/ui/components/primitives/map.tsx` and the line 26 to 27 update for
`scripts/verify-money-units.ts` in `docs/security/service-role-client-allowlist.json`), followed by
`.git-blame-ignore-revs` at `d460beec18`.

An independent different-family review (`claude-opus-5-5`) replayed the commit commands on a clean
detached checkout of `ff88642247` and reproduced `7f1439f1e9`'s tree byte for byte
(`4080635af2cae017d92d460a4de4a3f7ae07b401`), with an empty second write and no blocking concerns.
All 196 changed TypeScript and JavaScript files matched parent AST leaf tokens except for leading
`|` tokens on multiline unions, package `exports` order held, protected paths and verbatim skill
assets stayed untouched, and all 13 canonical skill hashes matched their mirrors.

At `d460beec18`:

- Linux and Windows `bun run format:check` and a second `bun run format` pass exited 0 on 9,420
  files with zero edits.
- All-rules typed diagnostics on the 205 changed source files matched the parent exactly (14,069
  before and after, zero increases and zero drops); Vitest, Playwright and N2 test listings were
  identical before and after (633, 473 and 6).
- Repository verifiers exited 0: `verify:comments -- --base cdd69030b14f3e2242d4b858612f74015eb5e5ff`
  (2,330 files, 18,650 comments, none new), applied typed lint (`0` diagnostics across 724 rules),
  uncached `turbo run typecheck --force` (15/15 tasks), `eslint-parity.mts --check`,
  `lint-pending.mts --base cdd69030b14f3e2242d4b858612f74015eb5e5ff` (771 scopes),
  `lint-pending.mts --check` (1,382 rows), `typescript-programs.mts --check`,
  `verify:program-roadmap`, `openspec:validate` (110/110), `verify:openspec-deltas`,
  `skills:verify`, `verify:workspace-contract`, `verify:bun-lock-drift` and `verify:bun-version`.
- Focused suites exited 0 on Linux: the 15 E108 wiring, hook, consumer and contract files (312
  tests), `tests/unit/docs` plus manifest, compiler-program and allowlist-pin guards including
  `tests/unit/acceptance/issue-2419/static.acceptance.test.ts` (32 files, 606 tests), the 27
  non-realstack directly formatted test files (23 Vitest `*.test.ts(x)` files, 3 `*.oracle.ts` files and 1 Playwright spec in `7f1439f1e9`; 838 Vitest tests run), and the two named oracle workspaces
  (`packages/api`: 5 files, 1,327 tests; `packages/auth`: 1 file, 295 tests). Whole unit,
  acceptance, migration and E2E suites run in required CI on GitHub.

## E111. Lint cutover qualification, parity extraction and residual bridge (C4) [X]

Before changing any public script or ESLint configuration, `node scripts/verify/eslint-parity.mts --check`
exited 0 on `b54be35a31` (post-#3220 `develop`, confirming `tooling/quality/eslint-parity.json` was current).
Prior C4 qualification commits (`c287c1fa39..c13aec64ac`) extracted the 60 native Oxlint parity mappings and paths
into `tooling/quality/parity-rules.json`, moved Core's four custom rules into Oxlint JS plugins, added
`tooling/quality/eslint-residual.config.mjs`, extended `scripts/lib/oxlint-directives.mjs` to require a named
rule, invariant and `AL-###` issue after `--`, and added the deadline assertion rejecting any of the 33 scoped
React/Next parity rules in `pending.json`.

- **Core rules in Oxlint.** All 84 tests in `quality-core-rules.test.ts` passed through the pinned JS plugin
  loader, covering all three API prefixes, both organization-ID forms, named exceptions, tenant-keyed API reads,
  one-comment allowances and import boundaries.
- **Residual ESLint bridge.** Oxlint's JS plugin loader lacks `sourceCode.getInlineConfigNodes`, so
  `oracle/no-oracle-disable` cannot run natively in Oxlint. `tooling/quality/eslint-residual.config.mjs` retains
  all six `oracle/*` rules on `**/tests/oracles/**/*.oracle.ts` with `--no-inline-config`, retains
  `@typescript-eslint/{ban-ts-comment,no-this-alias,triple-slash-reference}` across all authored `.{js,jsx,mjs,cjs}`
  files (closing the pinned Oxlint JavaScript gap from E96), and retains `react-hooks/{config,gating}` plus
  `react/no-deprecated` in app scopes (`quality-residual.test.ts`, 27 tests).
- **Landmines 0.1.1 evaluation (decision 6.13).** An isolated trial over 5,925 files (excluding L2's vendored
  grid) measured 50 `colocated-tests`, 3,214 `test-file-names`, 15,862 `no-comments`, 86 `no-fixed-sleep`,
  337 `no-flake-masking`, 10,741 `no-test-doubles`, 57 `no-unsignaled-poll` and 7,685
  `no-explicit-return-types`; the two zero-finding rules passed seeded positive/negative controls without adding a
  dependency, and `reasons.landmines` in `oxlint.config.mts` records each of the ten decisions.

## E112. Offline TSRS vs oxlint-tsgolint comparison at LC-1 cutover (BC-1) [X]

Run offline on Ubuntu 24.04 (Node `v24.22.3`, `oxlint@1.96.0`, `tsrs@7.1.0-beta.tsrs7` built on
`microsoft/TypeScript@3e9236361fa9`, `oxlint-tsgolint@7.0.2008`) inside a private `bwrap --unshare-net`
disposable export of integrated cutover revision `1df037f24421a10ad36bc10b18213bdeb8f0dbf1` with frozen
`bun ci --backend=copyfile` dependencies, Next route typegen across all four apps, and
`CORE_LINT_AUDIT_PENDING=1` (all 728 rules across all 5,924 files). All 15 matrix cells completed with zero
crashes, zero stderr output, zero `tsconfig-error` diagnostics and verified `/proc/<pid>/exe` backend witnesses.

| Cell                          | Elapsed (s) | Peak RSS (MiB) | Backend RSS (MiB) | Findings | TS frames | Lint frames | Keys SHA (8) | Full SHA (8) |
| ----------------------------- | ----------: | -------------: | ----------------: | -------: | --------: | ----------: | ------------ | ------------ |
| `ref-2-forward-check0-fix0`   |       40.27 |        1,668.7 |           1,668.7 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `stock-2-forward-check0-fix0` |       94.41 |        6,197.7 |           6,197.7 |  197,957 |         0 |      26,395 | `c47ceccf`   | `0606ce63`   |
| `fast-2-forward-check0-fix0`  |       34.82 |        1,701.0 |           1,436.1 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `ref-2-reverse-check0-fix0`   |       34.65 |        1,714.3 |           1,671.0 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `stock-2-reverse-check0-fix0` |       89.19 |        8,540.0 |           8,540.0 |  197,957 |         0 |      26,395 | `c47ceccf`   | `f8f77747`   |
| `fast-2-reverse-check0-fix0`  |       43.48 |        1,634.0 |           1,434.1 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `ref-1-forward-check0-fix0`   |      113.47 |        1,564.9 |           1,564.9 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `stock-1-forward-check0-fix0` |      243.38 |        8,810.6 |           8,810.6 |  197,957 |         0 |      26,395 | `c47ceccf`   | `71384478`   |
| `fast-1-forward-check0-fix0`  |       71.56 |        1,527.9 |           1,359.2 |  197,957 |         0 |      26,395 | `c47ceccf`   | `be85f591`   |
| `ref-2-forward-check1-fix0`   |       42.26 |        1,961.9 |           1,699.8 |  201,816 |     3,856 |      26,398 | `a3e13e31`   | `c5367bf7`   |
| `stock-2-forward-check1-fix0` |      168.40 |        9,945.6 |           9,945.6 |  201,878 |     3,918 |      26,398 | `e2039007`   | `a1522548`   |
| `fast-2-forward-check1-fix0`  |       80.24 |        1,853.8 |           1,464.6 |  201,816 |     3,856 |      26,398 | `a3e13e31`   | `c5367bf7`   |
| `ref-2-forward-check0-fix1`   |       58.83 |        1,684.1 |           1,684.1 |   74,640 |         0 |      29,555 | `6d3d33c6`   | `89712e9f`   |
| `stock-2-forward-check0-fix1` |      150.97 |        8,661.5 |           8,661.5 |   74,640 |         0 |      29,555 | `6d3d33c6`   | `49200683`   |
| `fast-2-forward-check0-fix1`  |       43.85 |        1,590.8 |           1,444.2 |   74,640 |         0 |      29,555 | `6d3d33c6`   | `89712e9f`   |

**Comparison findings** (`meta.json` records `full: false` for the 15-cell matrix; `complete.json`, `meta.json`
and `runs.jsonl` are retained in the coordinator's `out/bc1-1df037f244/` record, while field-level diff
breakdowns, zero-stderr/witness checks, `bwrap --unshare-net` execution and Next typegen prep come from the
`bc1.py` run log before the scratch export was deleted):

- **Exact finding-set and safe-fix parity:** Across all 9 non-`--type-check`, non-`--fix` runs, `ref`
  (`TSRS_FAST=0`), `fast` (`TSRS_FAST=1`) and `stock` (`oxlint-tsgolint@7.0.2008`) matched on every finding key
  (197,957 findings, `0` differences in either direction; 26,395 lint frames). Across all 3 `--fix` runs,
  all three engines produced byte-identical `safe.patch` diffs across all 4,821 edited files and matched on all
  74,640 remaining finding keys (29,555 lint frames).
- **Determinism and resource savings:** TSRS `ref` and `fast` were byte-identical (`full=be85f591`) across
  forward/reverse file ordering and 1/2 threads. On the non-`--type-check` runs, TSRS ran 2.05x–3.44x faster
  (up to 3.98x on `--type-check`: 42.26 s vs 168.40 s) and used 3.64x–5.77x less peak RSS than `stock`
  (1.49–1.67 GiB vs 6.05–8.60 GiB, converting KiB by 1,048,576).
- **Expected `complete.json` difference entries (7 cells):** Four `stock` non-`--type-check` cells differed on
  `full` only (391 keys in run-log inspection: long-type ellipsis formatting `...` vs `{ ...; }` between TS
  7.1-beta and TS 7.0 plus Go map-iteration order across runs `0606ce63`, `f8f77747`, `71384478`, with identical
  `keys` and `safe.patch`). All three `--type-check` (`check1`) cells differed on `lint-vs-check0` (+3 lint
  frames, 26,398 vs 26,395, in uncompiled central test `tests/unit/scripts/archon-storage.test.ts:78-80`), while
  TSRS `ref` and `fast` matched each other byte for byte (`3,856` compiler frames). `stock-2-forward-check1-fix0`
  additionally differed on `keys`, `full` and `compilerFrames` (+62 `typescript(TS2353)` errors on untyped JS
  option literals such as `oxlint.config.mts:915` because `oxlint-tsgolint@7.0.2008` bundles TypeScript 7.0
  rather than Core's `@typescript/native@7.1.0-beta`). Core does not pass `--type-check` and keeps independent
  whole-project `tsc --noEmit` as the compiler gate. TSRS remains qualified as the pinned backend.

## E113. Linter cutover, standalone UI bridge, edit hook lint half and test port (LC-1 / WF-2) [X]

Integrated on `chore/AL-2728-lint-cutover` (rebased on post-#3220 `develop` `b54be35a31` and merged with
`origin/develop` `843cb09e30` / #3219):

- **Standalone shadcn UI bridge (`b785706618`):** Reduced `tooling/quality/eslint-ui.config.mjs` to
  `@typescript-eslint/parser`, `designSystemConfig()`, an inline stub for the nine vendored ReUI grid files and
  `reportUnusedDisableDirectives: "error"`. Verified exact raw parity before and after: 1,098 `shadcn/*`
  findings across 84 files (870 `no-restyle`, 142 `no-raw-colors`, 64 `no-arbitrary-values`, 17
  `require-static-classes`, 3 `no-unknown-classes`, 2 `no-inline-styles`, 0 non-shadcn diagnostics, 0 gated
  findings).
- **Directives (`59de1b608e` and review cleanup):** Converted 8 active authored non-bridge `eslint-disable`
  lines across 6 files to validated `oxlint-disable` directives (0 invalid under `invalidOxlintDirectives`) and
  pruned 255 dead test directives (252 `no-restricted-imports` across 131 files plus 3 dead
  `nextjs/no-img-element` lines in root `tests/unit/` files outside the `apps/*` Next preset) while preserving
  the two `shadcn/no-inline-styles` directives and nine vendored ReUI files.
- **Edit hook lint half (`972fcd886c`, WF-2):** Switched `scripts/agent-hooks/after-edit.mjs` (0 comments, down
  from 48) and `.codex/hooks.json` to the untyped Oxlint launcher (`tooling/quality/lint.mts --format json`);
  `tests/unit/scripts/agent-hooks.test.ts` passed 78/78 tests including live scratch-checkout verification without
  any `eslint.config.mjs`.
- **Public switchover (`7dd74de8a1`):** Updated root `package.json` (`lint`, `lint:fast`, `lint:residual`,
  `fix`, `verify:lint-pending`, `lint-staged`), all 14 workspace `lint` scripts, `turbo.json` (`lint.cache: false`),
  `tooling/eslint-config/turbo.json`, `.github/workflows/ci.yml` (`LINT_PENDING_BASE` + `bun run lint` +
  `bun run verify:lint-pending`), `scripts/verify/ci-preflight.mjs`, `.husky/pre-commit`, and
  `scripts/verify-eslint-config.mjs` (evaluating `oxlint.config.mts` directly). Retired root and all 14 workspace
  `eslint.config.mjs` files, `tooling/eslint-config/{base,nextjs,library,restricted-imports,workspace}.mjs`,
  `scripts/verify/eslint-parity.mts`, `tooling/quality/eslint-parity.json`, `eslint-plugin-import-x`, and
  `eslint-plugin-unused-imports`. Deleting `eslint-parity.mts` retired two clean `scripts` pending entries
  (`typescript/no-unsafe-argument`, `typescript/no-unsafe-assignment`; 771 -> 769 verified scopes).
- **Ported tests & verification (`1df037f244`):** Ported all ESLint-bound suites (38 files, plus new
  `tests/unit/scripts/quality-fix.test.ts` and unsupported-file staging test in `pre-commit.test.ts`) and
  `packages/api/tests/verify-cms-public-boundary.mjs`. Verified on Ubuntu:
  - `CORE_LINT_PARALLEL=1 bun run lint`: 0 warnings, 0 errors (typed Oxlint 5,924 files / 728 rules in 20.2s +
    `lint:residual` + 6/6 `lint:query` + `lint:ui`).
  - `bun run verify:eslint`: passed.
  - `CORE_LINT_PARALLEL=1 bun run verify:lint-pending -- --base origin/develop`: 769 pending scopes verified.
  - `bun run format:check`: 9,412 files clean in 1.4s.
  - `bun run verify:comments -- --base origin/develop`: 2,309 files, 18,467 comments, none new.
  - Uncached `bunx turbo run typecheck --force`: 15/15 tasks passed in 20.0s.
  - Focused suites passed 100%: 10 Sub-batch 5A suites (537 tests), 12 `design-system-*.test.ts` suites (170
    tests), 10 Sub-batch 5C Oxlint/residual suites (627 tests), `packages/api/tests/verify-cms-public-boundary.mjs`,
    and all 18 `quality-*` / `typescript-*` / `agent-hooks` / `motion-contract` / `ci-build-policy` suites (945
    tests).

## E114. Direct exports and class instance assignments (task 7.3, RS-up1-rules) [X]

Integrated on `chore/AL-2728-up1-rules` from post-#3225 `develop` (`c3c0126123`, code tip `2a2926175e`):

- **Adaptation removed (`753e21fe55`):** Removed the temporary decision 6.15 adaptation block in
  `oxlint.config.mts` so `unicorn/prefer-export-from` and `typescript/no-unsafe-class-instance-assignment`
  are enforced repository-wide. Preserved all 34 import-boundary fixtures and added failing seeds + clean twins
  for both rules in `tests/unit/scripts/quality-lint-scopes.test.ts` (47/47 passing, including the typed
  plain-object vs class-instance check).
- **Direct re-exports (`526d4ffa8f`–`1faea07a8a`):** Converted re-exported bindings across shared UI/icons
  (retaining all 347 runtime icon exports and both types, with `packages/ui/components/shadcn/icons/index.tsx`
  matching its refreshed `proofSources` SHA-256 in `tooling/shadcn/upstream-review-baseline.json`), auth,
  database, motion, API contracts, app contracts/donor fallback routes, scripts, and test helpers while
  keeping local imports and original module evaluation order.
- **Native class instances in tests (`07236e8bf6`, `85be9d6e42`–`bdcc245b08`, `2a2926175e`):** Replaced plain-object
  stand-ins with real `NextRequest`, HTTP/stream, child-process, extension, and Supabase client/transport
  instances across the affected route, transport, permission, and query tests (including transport-level
  assertions for all three post-reaction query paths in `tests/unit/packages/api/posts/queries.test.ts`).
- **Verification on Ubuntu at `2a2926175e`:**
  - `CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed`: 0 warnings, 0 errors across 5,924 files
    and 728 rules.
  - `CORE_LINT_PARALLEL=1 CORE_LINT_AUDIT_PENDING=1 node tooling/quality/lint.mts --typed --format json`:
    **0 findings** for either `unicorn/prefer-export-from` or `typescript/no-unsafe-class-instance-assignment`
    across the entire repository.
  - `CORE_LINT_PARALLEL=1 bun run verify:lint-pending -- --base origin/develop`: 769 pending scopes verified
    (unchanged, none added or widened).
  - `bun run lint:ui`, `bun run verify:eslint`, `bun run verify:comments -- --base origin/develop`
    (2,306 files, 18,435 comments, none new), and `bun run format:check` (9,413 files): all passed.
  - Uncached `bunx turbo run typecheck`: 15/15 tasks passed in 17.8s.
  - Focused suites: all 31 changed non-realstack unit test files (509 tests) plus quality/policy/scope/contract
    suites (8 files, 485 tests) passed.

## E115. M1 readable-spacing and formatting fixed-point pass (task 6.1) [X]

Applied on `chore/AL-2728-m1-spacing` from post-#3228 `develop` (`69202a4f23`):

- **Mechanical commit (`2cd47c36fd7be85d1e30658471a0cc3353c6b42f`):** Removed all 20
  `anti-slop/require-readable-spacing` entries from `tooling/quality/pending.json` (769 -> 749), ran
  `CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --fix && bun run format` to fixed point (converged in
  1 pass; second pass changed 0 bytes, hash `dadd40e8d42d5fe1a7d8eba56fb4beb99e8719dea74d110932a1413bc5470453`),
  and refreshed `tooling/shadcn/upstream-review-baseline.json` in the same commit (`--refresh-local` on 67
  paths + `--refresh-diffs` on 11 upstream paths; `node scripts/verify/shadcn-diff.mjs` passed).
- **Mechanical purity and parity:** 4,594 formatted source files (+96,149 / -0 lines; +96,260 / -231 across
  the full mechanical commit including `tooling/quality/pending.json` and `tooling/shadcn/upstream-review-baseline.json`),
  0 bytes non-whitespace diff across all 4,594 source files, 0 vendored ReUI grid touches, exact Vitest test-name
  parity (`21,066 == 21,066`). The `--refresh-local` baseline update also re-attested two benign pre-existing proof
  hashes that had drifted on `develop` before M1 (`tests/unit/packages/ui/base-ui-select-nullability.test.tsx` from
  `59de1b608e` and `tests/unit/scripts/design-system-health.test.ts` from `1df037f244`).
- **Follow-up metadata commit:** Added `2cd47c36fd7be85d1e30658471a0cc3353c6b42f` to `.git-blame-ignore-revs`,
  updated `packages/api/src/storage/media-store.ts` allowlist line `270 -> 294` in
  `docs/security/service-role-client-allowlist.json`, pruned the 6 bonus clean `import/newline-after-import`
  pending scopes (`apps/admin`, `packages/api`, `packages/auth`, `packages/missionary`, `packages/ui`,
  `scripts`; 749 -> 743), added 7 failing/clean seed pairs in `tests/unit/scripts/quality-lint-scopes.test.ts`,
  refreshed `records/supabase-client-inventory.json`, and updated `tasks.md` (marking 7.3 merged via #3227 at
  `87f1feb3b4` and noting #3228 at `69202a4f23` under 7.2).

- **Independent replay and review follow-up (`c41219b0c3` and review polish commit):** Independent Opus 5.5 xhigh
  replay reproduced Commit 1 (`2cd47c36fd`) byte-for-byte across all 25,851 tree entries (differing only in the
  refreshed shadcn baseline) and confirmed 0 non-whitespace differences and fixed-point convergence on pass 2.
  Follow-up fixes refreshed `tests/unit/acceptance/issue-2225/performance.acceptance.test.ts` (`HEAD` digest
  `8b030b53e4...`, pure blank lines only; thresholds and 3 s window unchanged), refreshed
  `scripts/refresh-overlays/taste-preview-safety.json` and the canonical/mirrored `design-taste-frontend` scripts
  via `bun run skills:sync`, spaced three single-line clean fixtures in `quality-core-rules.test.ts` and
  `quality-tk1-scopes.test.ts`, added two-pass convergence in `tooling/quality/fix.mts` with dedicated convergence
  and single-report tests in `quality-fix.test.ts`, and shortened the new M1 test labels in
  `quality-lint-scopes.test.ts` so none collide under Vitest truncation, refreshed `design-taste-frontend`
  `treeHash` (`166cabd8da...`) and `adaptedFileHashes` in `docs/ai/skill-source-audit.json` plus
  `docs/ai/skills-maintenance-log.md`, added a missing-path pass-1 exit-2 test in `quality-fix.test.ts`, and filtered `pg_trigger` by
  `tgname = 'authz_memberships_lifecycle'` in `tests/unit/acceptance/issue-2675/membership-core.realstack.acceptance.test.ts`
  (fixing a pre-existing unordered `rows[0]` trigger read exposed when `20270174010000_al2676_revoke_admin_invitations.sql`
  added a second non-internal trigger on `authz.memberships`).

### E116. MK-1 module-mock inventory, evasion enforcement, and unit-env hardening (`chore/AL-2728-mk1`, PR #3231, rebased/merged with `develop` `1769417e14`)

- **Inventory & classification:** Added `scripts/verify/module-mock-inventory.mts` (tracked-only `git ls-files -c -z`, covering all test suites and test helpers matching Oxlint's test scope, and resolving Vitest's typed `vi.mock(import("..."))` specifier form) and committed `openspec/changes/adopt-ultracite-quality-toolchain/records/module-mock-inventory.json` (`--check` passes: **2,634** entries, 2,634 module mocks, 0 namespace spies; `core-internal=1,991`, `external-boundary=642`, `dynamic=1` (also classifying relative `node_modules/` paths as `external-boundary`); matching `anti-slop/no-module-mocking`'s 2,634 findings across tests/helpers 1:1).
- **Evasion enforcement:** Added `tooling/quality/no-mock-evasion.mjs` (`core-testing/no-mock-evasion`) and enabled `vitest/no-restricted-vi-methods` (`mockObject`, `importMock`, `unmock`, `unstable_mockModule`) in `oxlint.config.mts` across both test suites and imported test helper modules. Covers aliased/destructured `vi`/`jest` bindings, `import { vi as ... }`, computed `vi["mock"]`, comma-wrapped `(0, vi.doMock)(...)` / `(0, vi).doMock(...)`, `.call`/`.apply`/`.bind` on extracted mock/spyOn methods, `import * as ... from "vitest"`, `await import("vitest")`, and `vi.spyOn` on static/dynamic module namespaces, `await vi.importActual(...)`, and `import(...).then((m) => ...)`, destructuring assignments (`({ doMock: m } = vi)`), and forward-referenced lexical aliases in hoisted functions, while clearing reassigned non-namespace bindings. Verified positive and negative fixtures (including helper-module evasion) in `tests/unit/scripts/quality-mock-evasion.test.ts`, and added `tooling/quality/no-mock-evasion.mjs` to `tests/unit/scripts/agent-hooks.test.ts`'s fixture copy list.
- **Namespace-spy elimination (30 sites -> 0 across 13 files):** Replaced all 30 pre-existing `vi.spyOn(moduleNamespace, ...)` calls with constructor/function DI or real boundary doubles across `scripts/ops/check-domain-cutover.mjs`, `packages/lib/hooks/use-locale-format.ts`, `packages/api/src/missionary-portal/{service,tasks}.ts`, `packages/api/src/admin/crm/reports/export.ts`, `packages/api/src/identity/auth-mail-store.ts`, `packages/api/src/workflows/functions/inbound-email-processing.ts`, `packages/api/src/email/inbound-recovery.ts`, `packages/api/src/workflows/recovery.ts`, `packages/api/tests/oracles/workflow-dispatch-ledger.oracle.ts` (preserving wording-independent envelope rejection recognition via `expectedEnvelopeDiagnostic` + companion `.md`), and the corresponding unit/acceptance tests (including seeding a real connected `public.tenant_email_settings` row in `wp8b-3-p8a-snapshot-retirement.realstack.acceptance.test.ts` so the `globalThis.fetch` boundary spy remains reachable). Also replaced the dynamic `const { vi } = await import("vitest")` destructuring caught by the hardened rule in `tests/unit/acceptance/issue-2676/sites.postgrest.acceptance.test.ts` with a direct `vi` import from `vitest` (raising `anti-slop/no-module-mocking` in `tests` from 2,554 to 2,555 as the previously hidden `vi.doMock` became visible).
- **Unit setup secret scrubbing:** Added unconditional `delete process.env.STRIPE_SECRET_KEY` in `tests/setup/unit-env.ts` (verified in `tests/unit/unit-test-harness.test.ts` and `tests/unit/scripts/quality-mock-evasion.test.ts` asserting `Tests 1 passed`) and moved the opt-in live Stripe test (`packages/api/tests/unit/stripe-connect.stripe-live.test.ts` + `.env.example`) to explicit `STRIPE_LIVE_TEST_SECRET_KEY` so routine unit runs can never inherit `.env.local`'s `STRIPE_SECRET_KEY` while keeping the opt-in live lane runnable.
- **Bookkeeping & verification (Ubuntu):** `tasks.md` 7.0 stays unchecked (`- [ ]`) until merge and integrated verification per `tasks.md:3-5`; the two `-1` drops in `apps/admin` product rows in `lint-counts.json` reflect catching up `lint-counts.json` from `d56867cfde` (M1 commit 2) across M1's follow-up commits rather than edits to `apps/admin`. Verified `node scripts/verify/module-mock-inventory.mts --check` (2,634 mocks, 0 namespace spies), `CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed` (0 warnings, 0 errors across 5,951 files), `bun run typecheck` (15/15), `bun run format:check`, `bun run verify:comments -- --base origin/develop`, `CORE_LINT_PARALLEL=1 bun run verify:lint-pending -- --base origin/develop` (743 scopes), `bun run verify:oracles` / `test:oracles` / `oracles:gaps -- packages/api` (0 unlisted gaps), `agent-hooks.test.ts` (78/78), all policy/evasion/inventory tests, and all 3 `issue-2681` realstack acceptance tests against disposable Docker Postgres.

## E117. Audit-gap hardening after M1 [X]

Applied on `chore/AL-2728-audit-hardening` from post-#3229 `develop` (`5aad98a9ff`), one commit per gap, each
behavior change test-first (the new cases failed before the change and pass after):

- **ESLint directives (`1a22e6fbea`):** `core/no-comments` treated every `eslint-disable`/`eslint-enable` comment
  as machine-read, although Oxlint ignores them (`respectEslintDisableDirectives: false`) and only the UI bridge
  reads them. A directive now counts as machine-read only in one of the six UI workspaces when every rule it names
  is a `shadcn/*` rule, or in the vendored ReUI grid files; `verify:eslint` applies the same rule to every
  directive in the tree and rejects `eslint.config.*`, `.prettierrc*`, `prettier.config.*`, `biome.json` and
  `biome.jsonc` anywhere. The UI workspace list moved to `tooling/eslint-config/ui-workspaces.mjs` so the Oxlint
  plugin does not load `@shadcn/lint`. The three dead `eslint-disable` lines in
  `tests/unit/apps/admin/app/contribution-gift-holds.test.tsx` and the dead `oxlint-disable` line in
  `packages/ui/components/shadcn/data-table/types.ts` were deleted (typed lint with every rule on reports nothing
  new without them; `types.ts` is not a proof source in `tooling/shadcn/upstream-review-baseline.json`). The string
  at `scripts/dev/postprocess-payload-importmap.mjs:17` is a literal the postprocessor strips, pinned by
  `formatter-generators.test.ts`, not a comment, and stays. The `verify-eslint-config` cases (17 failed before)
  and `no-comments-lint-rule.test.ts` (78 cases) pass.
- **Root configuration files (`ab3f54cc15`):** no `tsconfig.json` covers them, so TSRS checked them against a
  non-strict inferred program. A scoped override (`excludeFiles: ["*/**"]`, reason as data) turns the typed rules
  off there; `tsconfig.root.json` still typechecks them. The six `(root)` pending entries go (743 -> 737). The new
  scope case failed before the override.
- **`bun run fix` (`05ab1b64f1`):** `tooling/quality/fix.mts` passes the root `.gitignore` and `.prettierignore` to
  Oxfmt, so a run from a workspace directory no longer formats generated files such as `payload-types.ts`, and a
  spawn that fails to start writes its error to stderr. `quality-fix.test.ts`: 10 cases pass.
- **Supabase client inventory (`1c83177a0e`):** `verify:supabase-client-inventory` runs in the required `integrity`
  job and as a full-profile preflight stage; the fast profile leaves it out (65 s alone on a loaded Windows host).
  The `verify-lint-pending` stage inputs now cover everything typed lint reads. `check` and `validate:full` are
  unchanged (`local-gates.contract.test.ts` pins `check`; `validate:full` already runs `format:check`).
- **ESLint config package (`73c30b3bf6`):** the turbo inputs name `tsconfig.root.json` and the Ultracite patch instead
  of a root `tsconfig.json` that does not exist; the per-workspace `eslint` dependency of the six UI workspaces, the
  unused `@asym/eslint-config` dependency of `apps/factory-console`, the `eslint-config-next` dependency and
  `typescript` peer of `@asym/eslint-config`, and its unused `noCommentsConfig` export are gone.
- **Records:** `lint-counts.json` regenerated with `node scripts/verify/lint-pending.mts --write` at `73c30b3bf6`
  (104,608 -> 104,592 findings; scripts 4,770 -> 4,754; 1,348 -> 1,342 rows). Every changed row went down: the six
  `(root)` typed rows to 0 and `eslint/curly` in scripts 2,663 -> 2,662. `program-inventory.json` refreshed: the
  tests program gains `ui-workspaces.mjs` (3,646 -> 3,647 members).
- **Verification on Windows at `73c30b3bf6`:** `CORE_LINT_PARALLEL=1 bun run lint` (typed Oxlint 0 warnings and 0
  errors on 5,948 files with 728 rules, then the residual, query and UI bridges); `CORE_LINT_PARALLEL=1 bun run
  verify:lint-pending -- --base origin/develop` (737 scopes, none added or widened) and `-- --check`;
  `bun run verify:comments -- --base origin/develop` (2,306 files, 18,434 comments, none new);
  `bun run format:check` (9,448 files); `bun run typecheck` (15/15); `bun run verify:eslint`;
  `bun run verify:supabase-client-inventory`; `bun run verify:workspace-contract`; `bun run verify:bun-lock-drift`;
  `bun run openspec:validate` (110 items). The seven changed test files pass 356 cases. Of the 119 test files that
  name a changed file, 114 passed; two timeouts under load pass alone, and the four other failures are
  Windows-only and also fail without this change (`.github/CODEOWNERS` checked out with CRLF, `chmod` a no-op in
  `review-class.test.ts`, and a `/new.tsx` suffix match against ESLint's backslash paths in
  `design-system-suppressions.test.ts`).

## E118. M2 safe autofix pass [X]

Executed on `chore/AL-2728-m2-autofix` directly on top of post-#3232 `develop`
(`16ac0650790666a397c2693f8ada84ce79929b78`), strictly one rule per commit, each
gated by `tooling/quality/lint.mts [--typed]`, `oxfmt`, `bun run typecheck`, and
the real pre-commit hook (`lint-staged`), followed by a full unit-suite and
static-acceptance runtime sweep (34,450+ unit tests and 3,302 static acceptance
tests) and Vitest test-name parity verification:

- **59 mechanical rule commits:** `eslint/curly` (a105670b99, 2522 files), `unicorn/text-encoding-identifier-case` (d4bcf0cf21, 957 files), `import/consistent-type-specifier-style` (4d84c77057, 905 files), `vitest/prefer-expect-resolves` (235e1518dc, 695 files), `typescript/array-type` (5cb1adef3f, 615 files), `unicorn/numeric-separators-style` (f63cd8375e, 432 files), `unicorn/prefer-string-replace-all` (e6c126cc12, 341 files), `vitest/padding-around-test-blocks` (c5094f9932, 291 files), `vitest/prefer-called-once` (8d2f73b918, 290 files), `eslint/prefer-template` (2fd0c69280, 278 files), `vitest/padding-around-after-all-blocks` (62afae163c, 194 files), `unicorn/catch-error-name` (cb68193f2e, 151 files), `unicorn/switch-case-braces` (5d2676833c, 146 files), `unicorn/prefer-import-meta-properties` (b2608844d7, 102 files), `unicorn/consistent-existence-index-check` (546c26b2c6, 88 files), `eslint/one-var` (6a814f8e07, 77 files), `unicorn/escape-case` (32dc601c84, 60 files), `vitest/prefer-expect-type-of` (1bb82ae2d3, 56 files), `vitest/prefer-to-have-length` (d7d5a89a01, 57 files), `typescript/prefer-includes` (e08d7d3888, 42 files), `eslint/arrow-body-style` (54e91051df, 34 files), `unicorn/throw-new-error` (91a1f55eed, 28 files), `typescript/no-unnecessary-type-arguments` (e775910a78, 19 files), `typescript/dot-notation` (e8c142e047, 16 files), `typescript/prefer-readonly` (6991fbef2d, 16 files), `unicorn/no-hex-escape` (5c5201ed61, 16 files), `eslint/prefer-object-has-own` (2eb0ea111b, 12 files), `unicorn/require-array-join-separator` (758f754113, 12 files), `unicorn/no-zero-fractions` (9ae198b0cd, 11 files), `vitest/no-alias-methods` (4f782ae359, 6 files), `eslint/object-shorthand` (29e8842983, 6 files), `unicorn/prefer-node-protocol` (86e234ff8f, 5 files), `vitest/prefer-to-have-been-called-times` (b9049448c3, 14 files), `typescript/no-duplicate-type-constituents` (7f42aa9df1, 2 files), `unicorn/prefer-optional-catch-binding` (6c76fbf1ce, 4 files), `import/no-empty-named-blocks` (e49a207396, 3 files), `react/jsx-curly-brace-presence` (ceb84b77f6, 3 files), `typescript/consistent-type-exports` (d9a1f2f038, 3 files), `unicorn/consistent-assert` (1ff4d46650, 3 files), `unicorn/explicit-timer-delay` (80cfa7fdfc, 3 files), `unicorn/no-typeof-undefined` (7099434107, 2 files), `unicorn/no-useless-promise-resolve-reject` (118a53111e, 2 files), `eslint/no-else-return` (170aca9f9e, 1 files), `eslint/unicode-bom` (ce371a92a8, 1 files), `import/newline-after-import` (7af08916bb, 1 files), `typescript/prefer-function-type` (36bdfceaf0, 1 files), `typescript/prefer-reduce-type-parameter` (e524d289ab, 1 files), `unicorn/consistent-date-clone` (def3affbcd, 1 files), `unicorn/prefer-date-now` (2e52de46f7, 1 files), `vitest/prefer-mock-promise-shorthand` (dab0288141, 1 files), `vitest/prefer-todo` (2761d38f74, 1 files), `typescript/return-await` (48a958d6d8, 508 files), `unicorn/no-negated-condition` (d509a9059b, 177 files), `typescript/prefer-string-starts-ends-with` (9f18f9cf7d, 25 files), `unicorn/prefer-single-call` (07c32f799d, 25 files), `unicorn/no-useless-fallback-in-spread` (81d28bde11, 19 files), `unicorn/prefer-string-starts-ends-with` (0db61ccaac, 2 files), `unicorn/relative-url-style` (554001e975, 8 files), `vitest/prefer-mock-return-shorthand` (4788ffb7ef, 66 files).
- **Pending reduction:** `tooling/quality/pending.json` dropped from `737` to
  `565` entries (`-172` net entries, including 2 bonus clean entries cleared
  automatically: `eslint/no-case-declarations` in `packages/eve-runtime` and
  `typescript/no-import-type-side-effects` across all workspaces). **47 rules**
  were removed completely from `pending.json` (`import/newline-after-import`
  already seeded in M1, plus **46 new VR-4 failing/clean seed pairs** including
  `eslint/no-case-declarations` added in
  `tests/unit/scripts/quality-lint-scopes.test.ts`, all 56/56 cases passing).
- **Unsafe / compile- or test-breaking autofix rules documented in `docs/ai/rules/code-quality.md`:**
  - Excluded completely from M2 after full compile + 34,450-test qualification:
    `vitest/consistent-test-it` (missing `test` import across 346 files),
    `typescript/no-unnecessary-boolean-literal-compare` (rewrote `=== false` /
    `!== false` to `!x` / `x` on optional/untyped booleans, flipping fail-closed
    anonymity and report completeness checks to fail-open),
    `eslint/prefer-arrow-callback` (broke `vi.fn(function () { ... })`
    constructor mocks in 3 map tests), `unicorn/prefer-dom-node-append`
    (`.append()` returns `undefined` instead of the appended element in
    `donor-task-completion-focus.test.tsx`), and `vitest/prefer-comparison-matcher`
    (`toBeGreaterThan` rejects string comparisons across 7 migration/release tests).
  - Kept in M2 with conservative per-file reverts and pending scope retained:
    `eslint/curly` (`capability-grants.oracle.ts`),
    `vitest/prefer-expect-resolves` (`payload-configuration-contract.test.ts`,
    `wallet.test.ts`), `vitest/prefer-called-once` (`workflow-ledger.test.ts`),
    `unicorn/prefer-import-meta-properties` (6 files with `TS6133` unused
    `fileURLToPath`), `vitest/prefer-expect-type-of`
    (`server-html-outputs.test.ts`), `typescript/prefer-includes`
    (`mirror-ci-images.test.ts`), `typescript/no-duplicate-type-constituents`
    (`doorway-invitation.ts`, `inbound-routing.ts`),
    `typescript/prefer-string-starts-ends-with`
    (`tests/unit/docs/builder-pr-checks.test.ts:57`),
    and `unicorn/no-useless-fallback-in-spread` (3
    `apps/factory-console/tests/` files with `TS2698`, plus
    `packages/api/tests/unit/stripe-connect-onboarding.test.ts:115`).
  - **Cross-rule `--fix` overlap disclosure (L7):** Commits 18
    (`1bb82ae2d3`, 1 hunk in
    `tests/unit/acceptance/issue-2678/worker-record.postgrest.acceptance.test.ts:393`)
    and 19 (`d7d5a89a01`, 5 hunks in
    `tests/unit/acceptance/issue-2681/wp8a-p2r1a-machine-guards.realstack.acceptance.test.ts`
    and
    `tests/unit/acceptance/issue-2681/wp8c2-refund-dispute-followups.realstack.acceptance.test.ts`)
    also received `vitest/prefer-expect-resolves` rewrites during their
    `--fix` pass when those lines matched; each is a single-await async
    assertion with unchanged behavior.
  - **Post-CI & independent Opus 5.5 review follow-ups (`ae6ad5f831` and
    review-polish commit):** Restored PostgreSQL `pg_encoding_to_char` exact
    `UTF8` checks (`identity.realstack.acceptance.test.ts:155` via
    `toMatch(/^UTF8$/)` and `static.acceptance.test.ts:321` via `/\bUTF8\b/`);
    rewrote all 23 stateful/realstack `.resolves.<matcher>(await ...)` sites
    across 14 test files as sequential `await` statements to eliminate
    concurrent PostgreSQL client interleaving; reconciled all 97 `packages/api`
    and 2 `packages/auth` oracle gap-ledger keys 1-to-1 after `eslint/curly`,
    `typescript/return-await`, `unicorn/catch-error-name`,
    `eslint/prefer-template`, and one Oxfmt/Prettier line wrap; added the
    `vitest/prefer-expect-resolves` concurrency caveat and
    `unicorn/text-encoding-identifier-case` non-Node `UTF8` caveat to
    `docs/ai/rules/code-quality.md`; and added the `eslint/no-case-declarations`
    VR-4 seed pair.
- **Vitest test-name parity:** `node node_modules/vitest/vitest.mjs list --json`
  (excluding `tests/unit/acceptance/**` and the two ESLint `RuleTester` files)
  confirmed all `19,521` pre-M2 unit test names are preserved verbatim (`0`
  missing; `+1` PR #3232 symlink test and `+1` M2 VR-4 46-rule seed test).
- **Baselines, blame-ignore, and inventories refreshed:** Added all 59
  mechanical commit SHAs to `.git-blame-ignore-revs`; refreshed
  `tooling/shadcn/upstream-review-baseline.json` (`17` registry diffs and `54`
  local hashes via `shadcn-diff.mjs`), `docs/security/service-role-client-allowlist.json`
  (`media-store.ts` line `294 -> 305`), `scripts/refresh-overlays/taste-preview-safety.json`
  with `design-taste-frontend` mirrors (`skills:sync`),
  `docs/ai/skill-source-audit.json`, and `docs/ai/skills-maintenance-log.md`,
  `performance.acceptance.test.ts` (`HEAD` digest `36852bd489...`, thresholds
  and 3 s window unchanged), 14 contract-test source-text/line-number pins,
  oracle gap ledgers (`packages/api` 97 keys, `packages/auth` 2 keys),
  `records/module-mock-inventory.json`, `records/supabase-client-inventory.json`,
  and `lint-counts.json` (`program-inventory.json` verified unchanged).

## E119. Wave 3 Batch 1 — small workspaces (RS-*) [X]

Executed on `chore/AL-2728-rs-small-workspaces` on top of `origin/develop`
(`7d34e78b3ddef3276e6c31a93cede69fc14a8587`, merged PR #3233, parents
`16ac065079` and `805212a55f`). Includes integrated M2 bookkeeping (`tasks.md`
`6.2` marked `[x]` after verifying `CORE_LINT_PARALLEL=1 node
scripts/verify/lint-pending.mts --base origin/develop` on `7d34e78b3d`: `565
pending scopes verified against typed lint`; 3 P3 prose errata corrected in
`E118`).

- **7 workspaces repaired to `0` findings under `CORE_LINT_AUDIT_PENDING=1` typed
  lint (`373 -> 0` total findings, 729 rules, 0 new directives, 0 new source
  comments):**
  - `tooling/quality` (`5 -> 0`, 9 files): renamed shadowed `cpuCount`, explicit
    `null` return, `Object.fromEntries` env filtering, strict `Buffer` checks in
    `lint.mts`.
  - `tooling/eslint-config` (`16 -> 0`, 10 files): reordered declarations above
    callers, avoided param reassignment and nested ternaries, and replaced
    conditional empty-object spreads (`suppressions.json` left unchanged;
    `alerts-section.tsx` and `task-table.tsx` keep their raw-color classes
    inline in `cn(...)` so `shadcn/no-raw-colors` visibility stays intact).
  - `(root)` (`46 -> 0`, 18 root JS/TS files): Zod parsing for Vitest alias/pin
    configs, named Playwright env/binding contracts, removed nested ternaries
    and conditional empty-object spreads, added `playwright.root-dir.cjs` for
    the 5 Babel-loaded Playwright configs imported across working directories,
    and kept `playwright.n2-on.config.ts` standalone (`process.cwd()`) for
    isolated temp-dir tests (`ci-test-summary.test.ts`). All 6 Playwright
    configs list tests cleanly via `@playwright/test/cli.js test --list`.
  - `packages/env` (`36 -> 0`, 9 files): Zod v4 `z.email()`/`z.url()`/`"custom"`
    upgrades, `Map`-backed target environment normalization, `codePointAt`/
    `fromCodePoint`, reordered `database-url.mjs` helpers.
  - `packages/config` (`47 -> 0`, 12 files): `parseHostname` helper without
    empty `catch`, `Number.parseInt`/`Number.isNaN`, `.flatMap()`, typed
    `NAV_SECTIONS`, narrowed `pdf-studio-native.ts` helpers (also removing 1
    pre-existing `oxlint-disable-next-line unicorn/prefer-math-trunc`).
  - `packages/missionary` (`104 -> 0`, 45 files): Zod API response schemas,
    explicit error classes (`AddPartnerRefusedError`, `TaskRouteRefusedError`
    with backwards-compatible exported aliases), ASCII-control stripper without
    control regex, strict boolean/null checks, explicit `<button type="button">`,
    a11y cell text cleanup, `BarProps` + renamed rounded-bar renderers for
    `anti-slop/no-shape-in-symbol-names` (with matching private-helper string
    update in
    `tests/unit/packages/react-doctor-complexity-missionary-contracts.test.ts`),
    and recursive `NotificationDataValue`.
  - `packages/email` (`119 -> 0`, 20 files): recursive `EmailJsonPrimitive`/
    `EmailJsonValue`/`EmailJsonObject` and `EmailStudioDesignDocument` (exported
    through `index.ts`), property-signature `EmailStudioEditorHandle`,
    `Map`-backed lookups, typed Resend JSON/error/inbound/send/validate/webhook
    helpers, Unicode `/\p{Cc}/u` header check, and ES2022-compatible sorting
    under `isolatedDeclarations: true`.
- **Pending list reduction (`565 -> 516`):** Deleted all `49` workspace-scoped
  entries for the 7 workspaces from `tooling/quality/pending.json` (`(root)` 5,
  `tooling/eslint-config` 4, `tooling/quality` 2, `packages/env` 3,
  `packages/config` 5, `packages/email` 14, `packages/missionary` 16). `0`
  rules reached `0` findings repo-wide, so `0` new VR-4 seeds were required.
  Regenerated `lint-counts.json` via `node scripts/verify/lint-pending.mts
  --write` and verified with `--check` and `--base origin/develop`.
- **Verification:**
  - `CORE_LINT_AUDIT_PENDING=1 CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed <each of 7 paths>`: `0 warnings, 0 errors` across all 7 paths (`123` files, `729` rules).
  - `CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed`: `0 warnings, 0 errors` across `5956` files.
  - `CORE_LINT_PARALLEL=1 node scripts/verify/lint-pending.mts --base origin/develop`: `516 pending scopes verified against typed lint`.
  - `bun run typecheck`: `15/15` Turbo tasks passed across all 16 packages + `tsconfig.root.json`, `scripts/tsconfig.json`, `tooling/tsconfig.json`.
  - `bun run format:check` (`9457` files), `bun run verify:comments` (`2306` files, `18434` comments, none new), `bun run verify:eslint`, `bun run verify:workspace-contract`, `bun run lint:ui -- packages/missionary`, `bun run lint:residual`, `bun run openspec:validate` (`110/110`), `bun run verify:openspec-deltas` (`114/114`), `node scripts/verify/supabase-client-inventory.mts --check` (`1549` entries), `node scripts/verify/module-mock-inventory.mts --check` (`2634` entries): all passed.
  - Independent Opus 5.5 `xhigh` review fixes: accepted nullable `email` in `TaskDonorSchema` (normalizing `null` to `undefined` to preserve `Task["donor"]` and `TaskPartner` compatibility across `packages/missionary`, `packages/lib`, and `apps/missionary`), threw on invalid partners pages in `listMissionaryTaskPartners` instead of truncating, added regression tests in `tests/unit/packages/missionary/task-api.test.ts`, kept raw-color classes inline in `cn(...)` (`suppressions.json` unchanged), rejected arrays in `isJsonRecord`/`isRowsRecord`, and enforced compile-time exhaustiveness on `NAV_SECTIONS`.
  - Focused Vitest suites: package/dashboard/studio suites (`52/52` files, `396/396` tests, including solo rerun of `react-email-upstream.test.tsx`), quality script suites (`10/10` files, `674 passed, 2 skipped`), Batch B consumer suites (`31/31` files, `460/460` tests after updating `react-doctor-complexity-missionary-contracts.test.ts`), `ci-test-summary.test.ts` Playwright optional-reporter cases (`3/3`), and remaining non-Windows-only suites naming changed files passed (only pre-existing Windows-only path-separator/`chmod`/`bash`/`LC_ALL` failures observed locally on Windows).

## E120. Wave 3 Batch 1 — `apps/donor`, `apps/missionary`, `packages/lib` (RS-*) [X]

Merged into `develop` via PR #3236 at `923d50e1ed62398ee07f31595fb56283ad2185a9` (head `691a17fde5`, 8/8 required CI checks green, independent Opus 5.5 `xhigh` review + delta re-check APPROVED).

- **Scope repaired (`0` new disable directives, `0` new source comments):**
  - `apps/donor`: `340 -> 0` findings under `CORE_LINT_AUDIT_PENDING=1` typed lint (`22` pending entries deleted).
  - `apps/missionary`: `258 -> 0` findings under `CORE_LINT_AUDIT_PENDING=1` typed lint (`24` pending entries deleted).
  - `packages/lib`: `236 -> 10` findings (`18` pending entries deleted; `2` entries narrowed to `10` cross-workspace public-boundary sites — `anti-slop/no-unknown-parameters` `7` and `typescript/no-unsafe-type-assertion` `3` — deferred until callers in `packages/ui`, `packages/api`, and `apps/admin` clear in Batch 2).
- **Pending list & VR-4 seeds:** `tooling/quality/pending.json` reduced `516 -> 452` (`lint-counts.json` `825` rows); `2` rules reached `0` repo-wide and received VR-4 failing/clean seed pairs in `tests/unit/scripts/quality-lint-scopes.test.ts` (`jsx-a11y/media-has-caption`, `unicorn/prefer-default-parameters`).
- **Independent Opus 5.5 `xhigh` review fixes (`e83a4ef17d`):** Restored tolerant `donation_type`/`status`/`currency` parsing in `packages/lib/hooks/use-donation-metrics.ts` (`pledge`, `in_kind`, mixed-case, and `null` rows continue counting in totals); removed lossy `toDonor` coercion in `apps/missionary/app/donors/use-donors-page-view.tsx` so non-standard recurring pledge statuses (`past_due`, `"Active"`) and activity types pass through verbatim; restored strict `Object.is(..., true)` env-boolean checks under `SKIP_ENV_VALIDATION=1` across donor/missionary auth screens and `packages/lib/view-transitions/flags.ts`; reported clipboard rejections via `globalThis.reportError`; replaced placeholder `<track kind="captions" />` with `muted` in `new-post-dialog.tsx`; added `Number.isFinite` guard in `checkout-targets.ts`; pinned all fixes with regression tests.

## E121. Wave 3 Batch 1 — `apps/factory-console` (RS-apps-factory-console) [X]

Implemented on `chore/AL-2728-rs-factory-console` (PR #3238), independently reviewed and APPROVED by Gemini 4 Neon `xhigh` (`4dbb39462f` review + `ec7ab52762` delta re-check, including live Chromium verification).

- **Scope repaired (`691 -> 0` findings across `88` files under `CORE_LINT_AUDIT_PENDING=1`, `0` new disable directives, `0` new source comments):**
  - Replaced unchecked BFF JSON casts across all 13 Console routes with shape-validating Zod schemas (`apps/factory-console/src/components/responses.ts`, `data.ts`, `chat.tsx`, `console.tsx`), verified compile-time type-for-type and runtime `toStrictEqual` against real dispatcher and 2,000-issue scale payloads (`tests/responses.test.ts`, 14 tests).
  - Replaced `src/server/process.ts` unsafe env cast with `toChildProcessEnv` omitting host `NODE_ENV` unless caller-supplied (verified by real `node` subprocess spawn test in `tests/adapters.test.ts`). **Coordinator decision (design §4.5 / P2):** explicitly accepted `toChildProcessEnv` over adding a disable directive because `tasks.md:66` forbids clearing RS-* findings with disable directives and Next.js's `node_modules/next/types/global.d.ts` marks `NodeJS.ProcessEnv.NODE_ENV` non-optional while the subprocess test proves exact runtime honesty.
  - Added 6 preservation/regression test suites (`274/274` Console tests passing; all `248` original Vitest and Playwright titles preserved verbatim).
- **Independent Gemini 4 Neon `xhigh` review fixes (`ec7ab52762`):** Added `ResizeObserver` (observing the scroll element and its direct children, re-synced on direct `childList` mutations, guarded by `"ResizeObserver" in globalThis`) to `useScrollFocus` (`src/components/scroll-focus.ts`) so `keepMounted` tabs (`Runs`, `Health`, `Chat`) immediately become keyboard-focusable (`tabIndex={0}`) on `hidden -> visible` transitions (verified in jsdom `tests/scroll-focus.test.ts` and headless Chromium); switched `run-detail.tsx` timing lookup to `Object.hasOwn`.
- **Pending list & VR-4 seeds:** Deleted all `30` `apps/factory-console` entries plus the repo-wide `react/memo-dependencies` entry (`452 -> 421` in `tooling/quality/pending.json`); added VR-4 failing/clean seeds for both newly cleared rules (`playwright/prefer-to-have-length`, `react/memo-dependencies`) in `tests/unit/scripts/quality-lint-scopes.test.ts`.

## E122. Vitest assertion messages and asynchronous assertions

Vitest 5.0.5 declares `expect(actual, message?: string)`. Oxlint 1.96.0 accepts
a literal message under the preset but reports the same string passed by a
variable. Core sets `maxArgs: 2` in the Vitest override. A computed reason for
a failing assertion is useful to a developer diagnosing a test failure.

At `eff4ee350f`, the typed audit of `tests` and an isolated run of the three
assertion rules matched by file, offset and multiplicity. Of the 3,698
`valid-expect` reports, 3,697 involved a second argument. The classic compiler
classified 3,644 messages as assignable to the Vitest parameter, 50 as
`any`, two as nullable and one as a buffer. The output check now reads text
and matches complete lines so that process listings cannot supply a false
match. The option checks arity. It permits incorrectly typed second arguments
such as a number or object even under typed lint. They failed a separate
compiler control with TS2769. The central tests have lint contexts only (L9).
Message typing still needs attention during the test repairs.

The remaining report was an asynchronous refund timeout assertion stored
before advancing the fake clock. The test now awaits both the rejection and
the clock advance in one `Promise.all`. It still checks the unsettled state
at 199 ms, the timeout at 200 ms and both request counts. An early timeout
and a malformed page failed before and after the edit. A separate release
test caught its own fallback throw when the database target validator returned
normally. A returning variant passed the old test and failed the repaired
one, which checks for an actual error and preserves both redaction checks.

The launcher controls in `quality-tk1-scopes.test.ts` reject a third argument,
a missing matcher and an unawaited async matcher, with clean controls for
each. The computed-message control failed under the preset. The four focused
files passed 102 tests after the repair. The 19 related files passed 871
tests on the source branch. The pending entries for `no-standalone-expect`
and `no-conditional-expect` remain. A broad list of custom registrars also
allowed assertions in callbacks that were never registered as tests.

After merging the receipt changes, `node scripts/verify/lint-pending.mts --counts`
on clean `d3be3588e9` reported 57,104 diagnostics, including 3,715 for
`vitest/valid-expect`. At `a2a93e8ee1` the same measurement reported 53,364
and zero respectively, with no increase in any workspace, scope and rule
combination. The only pending entry removed here is the one for
`vitest/valid-expect` in `tests`. All measurements in this section ran on
Ubuntu 24.04.

## E123. Integrated repair history through the Vitest assertions [I, X]

These are snapshots of the records on `develop`. The third column counts the
entries of `tooling/quality/pending.json` at each merge. The fourth sums
`counts[].count` from `lint-counts.json`. The last column gives that file's
`revision`. Counts on adjacent lines can include work from other changes.
For a regression check, compare the two actual source trees with the same
typed command and group by workspace, scope and rule.

| Pull request | Merge        | Pending entries | Recorded findings | Measured revision |
| ------------ | ------------ | --------------: | ----------------: | ----------------- |
| #3238        | `1a96826290` |             421 |            63,246 | `c329a1ddcc`      |
| #3239        | `05edd020f4` |             395 |            62,439 | `5ba6a113df`      |
| #3242        | `fe23666244` |             366 |            61,776 | `f23ab44ca6`      |
| #3243        | `46219d3ac3` |             364 |            59,946 | `15078a56f9`      |
| #3240        | `032fe8f4d8` |             363 |            60,345 | `6e760b85b5`      |
| #3245        | `5eec16a643` |             346 |            60,211 | `33f3d798b4`      |
| #3248        | `5e2818ccf4` |             336 |            60,048 | `7f4a6b786c`      |
| #3247        | `a26828ce6c` |             319 |            58,367 | `013514dc86`      |
| #3253        | `91e2a4d207` |             314 |            57,756 | `ad98d9d374`      |
| #3254        | `9c56b1ed75` |             292 |            57,428 | `d3c5bdff24`      |
| #3251        | `eff4ee350f` |             266 |            56,811 | `6fdde580e3`      |
| #3265        | `690fb2f80f` |             246 |            54,926 | `6847cc8ee2`      |
| #3261        | `79c39422cf` |             238 |            54,005 | `dd37be6a6f`      |
| #3249        | `dbca54c6fa` |             231 |            49,411 | `38db0eab09`      |

For each row, `git rev-parse <merge>^{tree}` equalled
`git rev-parse <merge>^2^{tree}`. The combined Admin and API changes in #3265
include #3255, #3256, #3258 and #3257. Five contribution pages and the
automation evaluator were kept at their integrated versions to preserve
concurrent work. The merge kept the independent CRM changes in #3259 and #3262.
Both #3265 and #3261 passed all eight required checks, the full browser job
and the integration gate on the submitted head.

#3240 introduced the generated database contract into the production clients.
At `79c39422cf` the source inventory recorded 351 production calls, 58 wrappers
and 21 factories with generated typing, plus 25 structural assertions.
The latter still need a typed projection or validated boundary and a
discriminating control for each read. The source check is
`node scripts/verify/supabase-client-inventory.mts --check`.

The [oracle gap job](https://github.com/Asymmetric-al/core/actions/runs/49489626026/job/152352802397)
on #3261 accepted the restored distinction between an omitted optional error
and a malformed result. The three allowed alternatives for a silent successful
result already existed in the ledger. Its contents did not change. The strict
trace decoder still rejects a non-string error and extra result fields. The
merged tree passed the 78 focused tests and all 1,329 API oracle cases on
Ubuntu 24.04. The module inventory on that tree records 2,585 mocks and
zero namespace spies. The removal of eleven mocks leaves the remaining
internal mock repairs and external boundary reviews open.

The [CI gate for #3249](https://github.com/Asymmetric-al/core/actions/runs/49497480623/job/152386383715)
and the [full browser job](https://github.com/Asymmetric-al/core/actions/runs/49497480630/job/152382455863)
passed for `a51401a27e`. The integrated Vitest change retained all 15
overlapping giving tests byte for byte. It removed seven pending entries
and narrowed `prefer-called-with` to the central tests. The typed comparison
with `79c39422cf` found no growth in any workspace, scope and rule combination.
The merge `dbca54c6fa` has tree `9da7e9c7acded083d0f226fd5ee7fdb564c8a143`.
On that tree the named test run passed 7,650 tests with 1,160 gated skips
and the isolated local API contract passed all 11 tenant isolation cases.
After the merge `bunx vitest run tests/unit/scripts/quality-tk1-scopes.test.ts tests/unit/scripts/quality-lint-launcher.test.ts tests/unit/packages/api/donate/provider-operations-refund.test.ts tests/unit/scripts/release/database-target.test.ts`
passed 155 tests. The public launcher rejects malformed diagnostic text and
accepts the exact Oxlint skipped-line marker inside a source frame.

## E124. Contributor tooling and editor observations [X]

At `f7a176d674`, the canonical Ultracite skill follows the Core rulebook and
routes contributors to the repository commands. Its upstream reference is
[the Ultracite 8.3.2 skill](https://github.com/haydenbleasel/ultracite/tree/c90eb9794b55e03ed3c37b17748bbf5abb203fdf/skills/ultracite).
The six upstream files matched the locked npm distribution. The raw entrypoint
SHA-256 was `0a89fadb555389710ee0a756591b93e9c657f8fa8aa12a6506a13a9e936516f3`
and the raw tree SHA-256 was `81d797c091a0b8b73b8950326fda98fd9b85c9d1d70c623ee43d83d8855fd5bf`.
The adapted skill retains the MIT notice. The inventory test rejected the
unregistered skill. After `bun run skills:sync` and
`node scripts/update-skill-audit-hashes.mjs --skill ultracite` the inventory
contained 203 canonical skills and 282 skills per runtime. The source branch
passed `bun run skills:verify` and the 364 documentation tests.

A native Windows frozen install of `690fb2f80f` used Bun 1.4.3 and Node
24.22.3. The two VS Code 1.140.0 extension tests used separate temporary
user-data and extension directories, a disposable checkout and the
`--disable-workspace-trust` flag scoped to those test launches. No personal
workspace trust or settings were changed. The first run offered TypeScript
through the older `typescript.tsdk` key. Selecting the workspace version added
`js/ts.tsdk.path` to the working tree. The installed VS Code and Cursor
extensions both declare the latter key. VS Code marks the older key deprecated.

The second profile used the exact settings blob `831f2cbb3e` from
`0a2c048c7a`. Selecting the workspace SDK left the file unchanged. The
TypeScript server log named `node_modules/typescript/lib/tsserver.js` under
the checkout and reported version 6.0.3. Oxc 1.64.2 used the local Oxlint
1.96.0 and Oxfmt 0.81.0 binaries. The probe reported eight diagnostics
including the Core spacing rule. One save preserved the edited bytes.
Format Document changed the file, and `bun run format:check` accepted the
saved result. Both extension test processes reported success. The outer
window launcher reached its shutdown deadline on each run. The second
launcher also reported a Windows error while attempting to close its process.
The test evidence comes from the extension results, saved bytes and server
logs.

The T3 probes ran in a detached Windows worktree at `eff4ee350f` using the
same project hook files as `690fb2f80f`. Claude Code 2.1.347, Agent SDK
0.3.321, read `.claude/settings.json` under the project profile. A Write
returned one formatter report and three lint diagnostics to the model.
The clean follow-up Edit returned no diagnostic. Under the T3 Codex profile,
two actual patch edits produced neither a byte change by the formatter nor
a model report. The untyped CLI found three violations in the same probe.
Cursor's T3 profile stopped at its usage limit before an edit. These
observations leave WF-7 open. A scripted hook invocation alone cannot show
what a model received.

The integrated documentation and editor changes at `0a2c048c7a` passed
`node scripts/verify/tests-naming-changes.mjs --run --base a51401a27e`
on Ubuntu 24.04 with 1,733 passing tests and six skips in 59 files.

## E125. Hosted proof of all three compiler programs [X]

On 15 December 2026 [draft #3268](https://github.com/Asymmetric-al/core/pull/3268)
ran at head `fb65ea991d1d4165e96419f06ab06a7138ae4ae8`. Actions checked out
`48ffde53ce0410a31552d2b94d2a5e29c99817b9`. The proof supersedes the filtered
negative run in E105 for VR-7.

The temporary step in `1273f72e8e` required this branch and checked that
`typescript-root-programs.test.ts` belonged to the first shard. Each job
appended one number assigned to a string in its own runner checkout. It ran
`bun run typecheck --cache=local:rw --cache-dir="$work/cache" --concurrency=3`
with an empty cache and `bun run test:unit --shard=1/3` with the ordinary
unfiltered selection. Each job checked the source against its saved bytes
after restoration.

| Job                                                                                  | TypeScript diagnostic in both commands                  | Only failing program case |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------- |
| [1](https://github.com/Asymmetric-al/core/actions/runs/49517556714/job/152448120401) | `oxfmt.config.mts(14,14)` TS2322                        | `tsconfig.root.json`      |
| [2](https://github.com/Asymmetric-al/core/actions/runs/49517556714/job/152448120743) | `scripts/verify/typescript-programs.mts(796,14)` TS2322 | `scripts/tsconfig.json`   |
| [3](https://github.com/Asymmetric-al/core/actions/runs/49517556714/job/152448120499) | `tooling/quality/lint.mts(642,14)` TS2322               | `tooling/tsconfig.json`   |

Each log recorded typecheck exit 2 and unit exit 1. Each run had 727
passing files, one skipped and one failed. Of 11,552 tests, 11,421 passed,
130 were skipped and only the named case failed. Each verified notice gave
the same merge revision and `restored=yes`. The proof propagated exit 1.
A failed control check would have exited 3. The ordinary unit step did not
run in these jobs. The three jobs all exercised shard 1, so the coverage
artifacts from this run cannot establish coverage of the other shards.

Locally, each program failed its matching case among 24 relevant files. The
restored control passed 1,520 cases with 28 skips. The 54 files naming the
draft changes passed 2,458 cases with 28 skips. Commit `a399c4726e` removed
the temporary step. The restored workflow matched both `712f389f07` and
`dbca54c6fa` byte for byte (SHA-256
`ce3c147efaf49906f08828afe24730fdcb756f1512b78a2fd80eb7db1f00ac30`).
The clean revision needs the ordinary three-shard run before landing.

## E126. Restored compiler checks and current sign-in origins [X, I]

On 15 December 2026 the [normal run](https://github.com/Asymmetric-al/core/actions/runs/49525684394)
on `198087494ab7473bf3f4d268c2f9664af6062482` passed all three ordinary
unit shards after E125's temporary step was removed. All eight required
checks, the end-to-end suite and the integration gate passed. [Pull request
#3268](https://github.com/Asymmetric-al/core/pull/3268) merged as
`998dba7b72c6ddeae4ddee44721dbab2af9e98e3` on `0c859e163f`.
The head and merge have tree `9e2a0491dbaa7a81a357651027870df8bd474190`.
The workflow has the SHA-256 recorded in E125. This completes TS-3.
Compiling the central tests remains separate in #2732.

The platform and CMS verification exposed a limitation of the legacy
switched-build check. At `450cb5398e`, all three builds succeeded after
the generated Payload types were checked. The local `bun run test:e2e:n2-on`
run had **four passes and 19 failures**. The reserved-address and operations
cases passed. The remaining cases assume session routes on
`give-hope-demo.localhost`, which the donor proxy treats as an organization
name. [Item 61](../adopt-tenant-owned-domains/proposal.md) and the
[protected-link amendment](../../../packages/auth/docs/adr/0020-protected-links-on-the-organization-name.md)
reserve those routes for Core. The old cases remain visible. The decision
about removing dormant routing belongs to the tenant domains change.

At `585771b260`, the donor project in
`tests/e2e/auth-signup-confirmation.spec.ts` passed both Chromium journeys
locally on 394 migrations. The change-of-address case creates an enrolled
donor. The adjacent case proves registration. Both confirmation links open
on the donor origin. A signed-out attempt leaves the link usable, one
confirmation leaves the stored address unchanged, and the second changes
it. The old inbox receives a link-free notice. The new address signs in
and the old address is refused. That version of the test allowed a profile
read on the Supabase origin. It did not establish whether one occurred.

At `dba4d00f28`, the same test has no profile exception. Each browser
context observes all requests, including redirect destinations, and
blocks direct requests away from the donor origin. After the contexts
close, the test requires one submission for both links and no requests
to a different origin. Recovery in all three apps starts at the account
limit and checks that saving the new password clears just the active
window. Existing invitees start signed out. New invitees must reach their
organization signed in, and a fresh browser must refuse a replay.

On an isolated local stack with 395 migrations, the following run passed
all eight applicable Chromium cases with ten project exclusions and no
retries. The ordinary auth-mail workflow selects these files.

```sh
node scripts/e2e/run-auth-mail.mjs tests/e2e/auth-password-recovery.spec.ts tests/e2e/auth-members-invitations.spec.ts tests/e2e/auth-signup-confirmation.spec.ts --workers=1 --retries=0 --reporter=line
```

The run covers local Core origins. It does not establish parity for every
older journey or cover the hosted domain check in N8.

## E127. Native Windows Codex edit hook [X]

The standalone Windows checkout `al2728-wf7-native-clean-1612` used commit
`87ba76a565`. Its Git tree matches the merge at `8214f98732`. A clean
`bun install --frozen-lockfile --backend=copyfile` installed 1,953 packages.
The probe used Codex CLI 0.178.0 in native app-server mode, Oxfmt 0.81.0
and Oxlint 1.96.0. The isolated `al2728-wf7-codex-profile-1612` settings
trusted this checkout and the reviewed command in `.codex/hooks.json`.
The normal Codex configuration had the same hash before and after.

The hook list showed one enabled, trusted `PostToolUse` command for
`apply_patch`. Each of two separate turns completed one patch and one
hook invocation. Oxfmt rewrote the disposable script in both turns.
After the first edit, both the hook result and the assistant's message
identified `no-debugger` at 2:3, `no-eq-null` at 3:10 and
`require-readable-spacing` at 3:3. The second edit removed the offending
code. The hook and assistant reported formatting only. Direct untyped
lint and formatting checks passed. Removing the probe left Git clean.

The linked Windows worktrees `t3-608efe9f-142eb8d05eee6516` and
`al2728-giving-publish-e846f0813` returned empty hook lists in the
discovery check. E124 records the T3 edits. Native success here does
not establish hook delivery in T3. The Cursor provider stopped before
the edit again, so there is no Cursor observation to count.

## E128. The performance record after the cutover (PF-1, task 8.3) [X]

Measured on 17 December 2026 at `d0aa4b3eaf`, the head of #3289 (the final cutover), whose tree is the tree of
develop `96fbb474dd`, the merge of that pull request (26,329 tracked files). The fresh worktree had only a
frozen-lockfile install (1,970 packages, 112.6 s). Machine: the one of E94, Intel Core i9-13900H, 20 logical CPUs,
31.3 GiB, Ubuntu 24.04.5 LTS under WSL 3.0.5.0, kernel 6.18.58.1-microsoft-standard-WSL2. Tools: Node 24.22.3,
Bun 1.4.3, Turbo 2.11.10, Oxlint 1.96.0, Oxfmt 0.81.0, ESLint 10.13.0 (the three bridges only) and TypeScript
7.1.0-beta.

The method is E94's: three consecutive runs of each public root script, in E94's order, with Turbo cache reads and
telemetry disabled (`TURBO_FORCE=true`, `TURBO_TELEMETRY_DISABLED=1`). Elapsed time is wall-clock time, CPU is user
plus system time from `wait4`, and peak memory is the largest sum of PSS across the command's process tree, sampled
at 4 Hz. All nine runs exited 0, between 09:24Z and 10:04Z. The raw rows are kept outside the repository. As in
E94, each run waited for one-minute load below 4 and five-minute load below 6 and then took the coordinator's lock.
The one-minute load the sampler read when the run started was 3.2, 3.1 and 6.4 for the format runs (the third waited
about 70 s for the lock after passing the gate) and 1.6 to 2.7 for the typecheck and lint runs. One thing differs
from E94, in how the harness waited and not in what it measured: between the format runs and the typecheck runs it
waited 25 minutes, because another session's release run held the shared pre-push gate.

<!-- prettier-ignore -->
| Root script | What ran | Wall time (s) | Median (s) | Peak tree PSS (MiB) | Median (MiB) | CPU (s) | Peak processes |
|---|---|---|---|---|---|---|---|
| `format:check` | `oxfmt --check` | 0.78, 1.05, 1.03 | 1.03 | 339, 306, 383 | 339 | 11.6, 12.4, 11.2 | 2 |
| `typecheck` | `turbo run typecheck` | 25.1, 7.3, 6.8 | cold / warm below | 3,865, 1,098, 1,076 | cold / warm below | 194, 58, 57 | 11, 13, 13 |
| `lint` | Typed Oxlint over the repository, then `lint:residual`, `lint:query` and `lint:ui` | 134.7, 127.8, 127.3 | 127.8 | 5,244, 5,314, 5,286 | 5,286 | 406, 394, 388 | 7 |

Against E94 (develop `bad6bc1e9`, 10 December 2026, before FC-1), with typecheck compared cold to cold and warm to
warm, and lint as the median of each column:

<!-- prettier-ignore -->
| Root script | Before (E94) | After | Change |
|---|---|---|---|
| `format:check`, median | 420.7 s, 951 MiB | 1.03 s, 339 MiB | About 400 times faster; memory down 64% |
| `typecheck`, cold (run 1) | 40.2 s, 2,825 MiB | 25.1 s, 3,865 MiB | Time down 38%; memory up 37% |
| `typecheck`, warm (runs 2 and 3) | 22.8 and 21.3 s; 1,028 and 1,175 MiB | 7.3 and 6.8 s; 1,098 and 1,076 MiB | About three times faster; memory about the same |
| `lint`, median | 122.1 s, 7,766 MiB, 708 s CPU | 127.8 s, 5,286 MiB, 394 s CPU | Wall time up 5%; memory down 32%; CPU down 44% |

- **Formatting went from about seven minutes to about one second.**
- **Lint wall time did not drop, because the three ESLint bridges remain.** In the median run (run 2), typed Oxlint
  reported finishing in 24.9 s on 6,249 files with 729 rules. Most of the other 103 s went to the bridges:
  `lint:query` alone, under Turbo at concurrency 1, took 48.8 s (52.7 s and 49.7 s in runs 1 and 3). The script
  checks more than it did, including the type-aware rules and the 35 rules the pending list held off in `tests`
  until `f5b88a6007`, with 32% less memory and 44% less CPU. Retiring the bridges is what would shorten it.
- **Typecheck is faster cold and warm, with higher cold memory.** Both records use TypeScript 7.1.0-beta, so the
  gain comes from changes to the type programs between the two revisions; this record does not attribute it
  further. Cold peak memory rose by about 1 GiB.
- The comparison covers everything between the two revisions together (TK-1, LC-0, UP-1, FC-1, LC-1 and the
  repairs) and attributes no change to any one of them.

Caches:

- Oxfmt keeps no cache. The list of ignored files after each format run is identical to the list after install.
- Oxlint and the ESLint bridges keep none either. The list after each lint run is identical to the list after the
  last typecheck run.
- Typecheck leaves 13 `tsconfig.tsbuildinfo` files, `.turbo/` directories, `.next/` and `next-env.d.ts` in the four
  apps, and map assets under `public/maplibre/` in admin and donor. The build-info files are why run 1 is cold and
  runs 2 and 3 are warm, as in E94.
